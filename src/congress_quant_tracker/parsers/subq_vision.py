"""Optional SubQ multimodal vision extractor for handwritten/scanned PTR pages.

Uses the OpenAI-compatible endpoint at ``https://api.subq.ai/v1/chat/completions``
when ``SUBQ_API_KEY`` is configured. Every page response is cached under
``data/vision_cache/`` so re-parsing never pays twice for the same image.

Design notes:
  * ``subq-savant-latest`` requires omitting ``temperature`` (or sending 1).
  * When ``amount_cells`` geometry is known (from ``ptr_form``), light column
    ruler labels (A..J) are stamped above the amount boxes on the image copy sent
    to the model, eliminating 1-column shifts on smudged headers.
  * Prompt strictly separates the handwritten ``DATE NOTIFIED`` column from the
    Clerk's ``HAND DELIVERED`` / received stamp.
"""

from __future__ import annotations

import base64
import json
import logging
import re
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from typing import Any

import httpx

from congress_quant_tracker.config import settings

logger = logging.getLogger(__name__)

_CACHE_VERSION = "v1"
_CODE_FENCE = re.compile(r"^\s*```(?:json)?\s*|\s*```\s*$", re.I)

_PROMPT = """Extract EVERY real transaction row from this US House Periodic Transaction Report (PTR) page image.

CRITICAL RULES:
1. IGNORE the printed example row ("Example Mega Corp Common Stock", dated 02/05/20, 02/05/015, 02/05/24, or 8/14/12).
2. Checkmarks in TYPE OF TRANSACTION may be X, XX, ✓, or a CIRCLED word (like circled "Sale"). Possible sides: "Purchase", "Sale", "Partial Sale", "Exchange". Never guess a side if blank.
3. For "filing_date", read ONLY the "DATE NOTIFIED OF TRANSACTION" column inside the table row — DO NOT use the "HAND DELIVERED" / Office of the Clerk received stamp in the top-right corner. If the row has no notification date, return null.
4. Preserve spaces inside company/asset names and option descriptions (e.g., "AMERICAN EXPRESS CO CMN", "CALL/META FLEX EURO PM 690 EXP 10/02/2026").
5. Carefully distinguish digit 0 from letter O in option strikes and dates (e.g., 690 not 69O).
6. For "amount_column", return the exact letter A..J (or K if marked) where the X/✓ sits. If an overlay ruler shows red letters A..K above the boxes, use those exact labels. Return null if NO box is marked in that row.
   - A = $1,001 - $15,000
   - B = $15,001 - $50,000
   - C = $50,001 - $100,000
   - D = $100,001 - $250,000
   - E = $250,001 - $500,000
   - F = $500,001 - $1,000,000
   - G = $1,000,001 - $5,000,000
   - H = $5,000,001 - $25,000,000
   - I = $25,000,001 - $50,000,000
   - J = Over $50,000,000
7. If the page only says "Please see the attached" with no real transaction rows, set "is_cover_only": true and "trades": [].

Return STRICT JSON only (no markdown explanation):
{
  "member": string or null,
  "state": string or null,
  "district": string or null,
  "report_type": "initial" | "amendment" | null,
  "is_cover_only": boolean,
  "trades": [
    {
      "owner": "SP" | "DC" | "JT" | "" ,
      "asset_name": string,
      "ticker": string or null,
      "side": "Purchase" | "Sale" | "Partial Sale" | "Exchange" | null,
      "trade_date": "YYYY-MM-DD" or null,
      "filing_date": "YYYY-MM-DD" or null,
      "amount_column": "A"|"B"|"C"|"D"|"E"|"F"|"G"|"H"|"I"|"J"|"K"|null,
      "handwritten": boolean
    }
  ]
}"""


def cache_dir() -> Path:
    path = settings.DATA_DIR / "vision_cache"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _cache_path(doc_id: str, page_number: int) -> Path:
    safe_id = re.sub(r"[^A-Za-z0-9_.\-]", "_", str(doc_id or "unknown"))
    return cache_dir() / f"{safe_id}_p{page_number}_{_CACHE_VERSION}.json"


def load_cached_page(doc_id: str, page_number: int) -> dict[str, Any] | None:
    path = _cache_path(doc_id, page_number)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _save_cache(doc_id: str, page_number: int, data: dict[str, Any]) -> None:
    path = _cache_path(doc_id, page_number)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _log_usage(doc_id: str, page_number: int, model: str, usage: dict[str, Any]) -> None:
    try:
        ledger = cache_dir() / "_usage.jsonl"
        entry = {
            "ts": datetime.now(timezone.utc).replace(tzinfo=None).isoformat(),
            "doc_id": str(doc_id),
            "page": page_number,
            "model": model,
            "usage": usage,
        }
        with ledger.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry) + "\n")
    except Exception:
        pass


def vision_enabled() -> bool:
    return bool(settings.SUBQ_VISION_ENABLED and (settings.SUBQ_API_KEY or "").strip())


def annotate_amount_ruler(
    image,
    amount_cells: dict[str, tuple[float, float]] | None,
    header_bottom: float | None,
):
    """Stamp light red A..J labels above known amount boxes on an image copy."""
    if not amount_cells or header_bottom is None:
        return image
    try:
        from PIL import ImageDraw

        copy = image.convert("RGB").copy()
        draw = ImageDraw.Draw(copy)
        y = max(4, int(header_bottom) - 22)
        for letter, (x0, x1) in amount_cells.items():
            cx = int((x0 + x1) / 2)
            draw.rectangle([cx - 10, y - 2, cx + 10, y + 14], fill=(255, 255, 255), outline=(220, 38, 38))
            draw.text((cx - 4, y), letter, fill=(220, 38, 38))
            draw.line([(int(x0), y + 14), (int(x0), copy.height - 8)], fill=(220, 38, 38), width=1)
        return copy
    except Exception:
        return image


def _encode_image_b64(image, max_width: int = 1400) -> tuple[str, str]:
    """Compress scanned page as grayscale JPEG (5-10x smaller than RGB PNG)."""
    work = image.convert("L")
    if work.width > max_width:
        ratio = max_width / float(work.width)
        work = work.resize((max_width, max(1, int(work.height * ratio))))
    buf = BytesIO()
    work.save(buf, format="JPEG", quality=85, optimize=True)
    return base64.b64encode(buf.getvalue()).decode("ascii"), "image/jpeg"


def _parse_json_payload(content: str) -> dict[str, Any] | None:
    cleaned = _CODE_FENCE.sub("", (content or "").strip())
    if not cleaned:
        return None
    try:
        data = json.loads(cleaned)
        return data if isinstance(data, dict) else None
    except json.JSONDecodeError:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start >= 0 and end > start:
            try:
                data = json.loads(cleaned[start : end + 1])
                return data if isinstance(data, dict) else None
            except json.JSONDecodeError:
                return None
    return None


def _map_side(raw_side: str | None) -> str | None:
    if not raw_side:
        return None
    s = str(raw_side).strip().lower()
    if "exchange" in s or s == "e":
        return "exchange"
    if "sale" in s or "sell" in s or s == "s":
        return "sell"
    if "purchase" in s or "buy" in s or s == "p":
        return "buy"
    return None


def normalize_vision_trades(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Convert raw SubQ JSON trades into normalized PTR trade dicts."""
    from congress_quant_tracker.common import sanitize_ticker
    from congress_quant_tracker.fetchers.congress_invests import classify_asset
    from congress_quant_tracker.parsers.ptr_form import band_for_letter
    from congress_quant_tracker.parsers.ptr_rows import extract_flex_option_ticker

    out: list[dict[str, Any]] = []
    for item in payload.get("trades") or []:
        if not isinstance(item, dict):
            continue
        asset_name = str(item.get("asset_name") or "").strip()
        if not asset_name:
            continue
        side = _map_side(item.get("side"))
        if not side:
            continue
        raw_side_l = str(item.get("side") or "").lower()
        sale_scope = None
        if side == "sell":
            if "partial" in raw_side_l:
                sale_scope = "partial"
            elif "full" in raw_side_l:
                sale_scope = "full"
        trade_date = str(item.get("trade_date") or "").strip()
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", trade_date):
            continue
        filing_date = str(item.get("filing_date") or "").strip()
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", filing_date):
            filing_date = None

        amount_col = str(item.get("amount_column") or "").strip().upper()
        value_min = value_max = 0
        value_range = ""
        if amount_col:
            band = band_for_letter(amount_col)
            if band:
                value_min, value_max, value_range = band

        ticker = sanitize_ticker(item.get("ticker")) or ""
        if not ticker:
            ticker = extract_flex_option_ticker(asset_name)
        asset_type = classify_asset(asset_name, ticker)

        out.append(
            {
                "ticker": ticker,
                "asset_name": asset_name[:255],
                "asset_type": asset_type,
                "transaction_type": side,
                "sale_scope": sale_scope,
                "trade_date": trade_date,
                "filing_date": filing_date,
                "value_min": value_min,
                "value_max": value_max,
                "value_range": value_range,
                "owner": str(item.get("owner") or "").strip().upper()[:10],
                "amount_column": amount_col if value_min else "",
                "handwritten": bool(item.get("handwritten")),
                "source": "house_subq_vision",
            }
        )
    return out


def extract_page_vision(
    image,
    *,
    doc_id: str,
    page_number: int,
    amount_cells: dict[str, tuple[float, float]] | None = None,
    header_bottom: float | None = None,
    force: bool = False,
    timeout: float = 120.0,
) -> dict[str, Any] | None:
    """Call SubQ vision on one PTR page image (cached on disk)."""
    if not force:
        cached = load_cached_page(doc_id, page_number)
        if cached is not None:
            return cached

    api_key = (settings.SUBQ_API_KEY or "").strip()
    if not api_key or not settings.SUBQ_VISION_ENABLED:
        return None

    prepared = annotate_amount_ruler(image, amount_cells, header_bottom)
    b64, mime = _encode_image_b64(prepared)
    model = settings.SUBQ_MODEL or "subq-savant-1.4"
    base_url = (settings.SUBQ_BASE_URL or "https://api.subq.ai/v1").rstrip("/")

    body: dict[str, Any] = {
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": _PROMPT},
                    {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}},
                ],
            }
        ],
    }
    if settings.SUBQ_REASONING_EFFORT:
        body["reasoning_effort"] = settings.SUBQ_REASONING_EFFORT

    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(
                f"{base_url}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json=body,
            )
            resp.raise_for_status()
            raw = resp.json()
    except Exception as exc:
        logger.warning("SubQ vision failed on %s p%s: %s", doc_id, page_number, exc)
        return None

    usage = raw.get("usage") or {}
    _log_usage(doc_id, page_number, model, usage)
    content = (raw.get("choices") or [{}])[0].get("message", {}).get("content") or ""
    parsed = _parse_json_payload(content)
    if parsed is None:
        logger.warning("SubQ vision returned non-JSON on %s p%s", doc_id, page_number)
        return None

    parsed["_model"] = model
    parsed["_usage"] = usage
    parsed["_doc_id"] = str(doc_id)
    parsed["_page"] = page_number
    _save_cache(doc_id, page_number, parsed)
    return parsed


__all__ = [
    "annotate_amount_ruler",
    "extract_page_vision",
    "load_cached_page",
    "normalize_vision_trades",
    "vision_enabled",
]
