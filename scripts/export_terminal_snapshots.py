"""Export static JSON snapshots for CI://TERMINAL (Vercel + GitHub Actions).

Modes:
  Full (local, uses SQLite DB):
      python scripts/export_terminal_snapshots.py

  Market-only (GitHub Actions, no SQLite DB required):
      python scripts/export_terminal_snapshots.py --market-only
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "src"))

SNAP_DIR = ROOT / "ci_terminal" / "snapshot"
CHARTS_DIR = SNAP_DIR / "charts"
SECTORS_DIR = SNAP_DIR / "sectors"
RETURNS_DIR = SNAP_DIR / "returns"


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", str(name or "").strip().lower()).strip("_")
    return s or "unknown"


def _clean_json(obj):
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _clean_json(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_clean_json(v) for v in obj]
    return obj


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(_clean_json(payload), separators=(",", ":"), ensure_ascii=False)
    path.write_text(text, encoding="utf-8")


def _is_real_ticker(tk: str | None) -> bool:
    if not tk:
        return False
    t = tk.strip().upper()
    if len(t) == 0 or len(t) > 6:
        return False
    if t.startswith("XX"):
        return False
    return bool(re.match(r"^[A-Z0-9.\-]+$", t))


def _pick_tickers_from_wire(wire_rows: list[dict], limit: int) -> list[str]:
    counts: Counter[str] = Counter()
    for r in wire_rows:
        tk = str(r.get("ticker") or "").strip().upper()
        if _is_real_ticker(tk):
            counts[tk] += 1
    # Always include featured alert tickers if dashboard.json exists
    dash_path = SNAP_DIR / "dashboard.json"
    priority: list[str] = []
    if dash_path.exists():
        try:
            dash = json.loads(dash_path.read_text(encoding="utf-8"))
            for item in dash.get("featured_alerts") or []:
                tk = str(item.get("ticker") or "").strip().upper()
                if _is_real_ticker(tk) and tk not in priority:
                    priority.append(tk)
        except Exception:
            pass
    ordered = priority + [tk for tk, _ in counts.most_common(limit * 2) if tk not in priority]
    return ordered[:limit]


def export_market_datasets() -> None:
    from congress_quant_tracker.enrichers.terminal_market import get_dataset

    mapping = {
        "tape": "tape.json",
        "stocks": "stocks.json",
        "aapl60": "aapl60.json",
        "metals": "metals.json",
        "sectors": "sectors_mkt.json",
        "news": "news.json",
    }
    for ds_name, fname in mapping.items():
        try:
            payload = get_dataset(ds_name)
            if payload and payload.get("data"):
                _write_json(SNAP_DIR / fname, payload)
                print(f"[market] {fname}: {len(payload['data'])} rows")
            else:
                print(f"[market] {fname}: skipped (empty)")
        except Exception as e:
            print(f"[market] {fname}: WARN {e}")


def export_daily_charts(tickers: list[str], sessions: int = 180) -> int:
    import yfinance as yf

    if not tickers:
        return 0
    CHARTS_DIR.mkdir(parents=True, exist_ok=True)
    end = date.today() + timedelta(days=1)
    start = date.today() - timedelta(days=max(int(sessions * 1.7), 270))

    # Map BRK.B -> BRK-B for Yahoo Finance
    yf_map = {tk: tk.replace(".", "-") for tk in tickers}
    yf_symbols = list(dict.fromkeys(yf_map.values()))

    ok = 0
    batch_size = 50
    asof = _now_iso()
    for i in range(0, len(yf_symbols), batch_size):
        batch = yf_symbols[i : i + batch_size]
        try:
            df = yf.download(
                batch,
                start=start.isoformat(),
                end=end.isoformat(),
                interval="1d",
                auto_adjust=True,
                group_by="ticker",
                threads=True,
                progress=False,
            )
        except Exception as e:
            print(f"[charts] batch {i}:{i+len(batch)} failed: {e}")
            continue

        if df is None or df.empty:
            continue

        for tk in tickers:
            ysym = yf_map[tk]
            if ysym not in batch:
                continue
            try:
                if len(batch) == 1:
                    sub = df
                else:
                    if ysym not in df.columns.get_level_values(0):
                        continue
                    sub = df[ysym]
                sub = sub.dropna(subset=["Close"])
                if sub.empty:
                    continue
                sub = sub.tail(sessions)
                series = []
                for idx, row in sub.iterrows():
                    d_str = str(idx)[:10]
                    c_val = round(float(row["Close"]), 2)
                    o_val = round(float(row["Open"]), 2) if row.get("Open") == row.get("Open") else c_val
                    h_val = round(float(row["High"]), 2) if row.get("High") == row.get("High") else c_val
                    l_val = round(float(row["Low"]), 2) if row.get("Low") == row.get("Low") else c_val
                    v_raw = row.get("Volume")
                    v_val = int(v_raw) if v_raw == v_raw and v_raw is not None else 0
                    series.append({"d": d_str, "o": o_val, "h": h_val, "l": l_val, "c": c_val, "v": v_val})
                if len(series) >= 2:
                    safe_name = re.sub(r"[^A-Z0-9.\-]", "_", tk)
                    _write_json(
                        CHARTS_DIR / f"{safe_name}.json",
                        {
                            "data": {"ticker": tk, "series": series},
                            "mode": "SNAPSHOT",
                            "source": "yfinance daily snapshot",
                            "asof": asof,
                        },
                    )
                    ok += 1
            except Exception as e:
                print(f"[charts] {tk}: skip ({e})")
    print(f"[charts] exported {ok}/{len(tickers)} tickers")
    return ok


def export_from_db(
    chart_limit: int,
    return_months: int,
    skip_charts: bool = False,
    skip_returns: bool = False,
) -> None:
    from server.deps import get_db
    from congress_quant_tracker.database.models import OptionsTrade, Trade
    from congress_quant_tracker.enrichers.terminal_congress import (
        build_months,
        build_returns_leaderboard,
        build_sector,
        build_summary,
        build_wire,
        list_sectors,
    )

    session = get_db()
    try:
        # 1. Full wire (paginate because build_wire caps limit per call at 300)
        wire_rows: list[dict] = []
        offset = 0
        page_size = 300
        wire_meta: dict = {}
        while True:
            page = build_wire(session, limit=page_size, offset=offset, enrich=False)
            rows = page.get("data") or []
            if not wire_meta:
                wire_meta = {k: v for k, v in page.items() if k != "data"}
            wire_rows.extend(rows)
            total = int(page.get("total") or 0)
            if not rows or (total and len(wire_rows) >= total) or len(rows) < page_size:
                break
            offset += len(rows)

        # Attach exact asset_class (from options_trades + XX*), sale_scope, and chronological position_hint
        opt_ids = {r[0] for r in session.query(OptionsTrade.trade_id).all()}
        notes_by_id = {rid: (n or "") for rid, n in session.query(Trade.id, Trade.notes).all()}
        for r in wire_rows:
            tk = str(r.get("ticker") or "").upper()
            if r.get("id") in opt_ids:
                r["asset_class"] = "option"
            elif tk.startswith("XX") and len(tk) >= 5:
                r["asset_class"] = "bond"
            else:
                r["asset_class"] = "stock"
            notes = notes_by_id.get(r.get("id"), "")
            if ";sale_partial" in notes:
                r["sale_scope"] = "partial"
            elif ";sale_full" in notes:
                r["sale_scope"] = "full"
            else:
                r["sale_scope"] = r.get("sale_scope")

        seen_buy: set[tuple[str, str]] = set()
        for r in sorted(
            wire_rows,
            key=lambda x: (str(x.get("trade_date") or x.get("filing_date") or ""), x.get("id") or 0),
        ):
            pol_k = str(r.get("politician") or "").strip().lower()
            tk_k = str(r.get("ticker") or "").strip().upper()
            side = str(r.get("side") or "").upper()
            tx = str(r.get("transaction_type") or "").lower()
            if "exch" in tx:
                r["position_hint"] = "exchange"
            elif side == "BUY":
                r["position_hint"] = "add" if (pol_k, tk_k) in seen_buy else "new_2y"
                if tk_k:
                    seen_buy.add((pol_k, tk_k))
            elif side == "SELL":
                sc = r.get("sale_scope")
                r["position_hint"] = "partial_exit" if sc == "partial" else ("full_exit" if sc == "full" else None)
            else:
                r["position_hint"] = None

        wire = {**wire_meta, "data": wire_rows, "total": len(wire_rows), "count": len(wire_rows)}
        _write_json(SNAP_DIR / "wire_all.json", wire)
        print(f"[db] wire_all.json: {len(wire_rows)} rows (enriched with asset_class/sale_scope/position_hint)")

        # 1b. Dashboard snapshot (powers alert-strip.js)
        try:
            from server.routers.core import api_dashboard

            dash = api_dashboard()
            _write_json(SNAP_DIR / "dashboard.json", dash)
            print(f"[db] dashboard.json: {len(dash.get('featured_alerts') or [])} featured alerts")
        except Exception as e:
            print(f"[db] dashboard.json: WARN {e}")

        # 2. Months & summary
        months = build_months(session, by="filing")
        _write_json(SNAP_DIR / "months.json", months)
        summary = build_summary(session)
        _write_json(SNAP_DIR / "summary.json", summary)
        print(f"[db] months.json ({len(months.get('data') or [])}), summary.json")

        # 3. All sectors
        sectors = list_sectors(session)
        _write_json(SNAP_DIR / "sectors.json", sectors)
        sec_rows = sectors.get("data") or []
        SECTORS_DIR.mkdir(parents=True, exist_ok=True)
        for idx, s in enumerate(sec_rows):
            sname = s.get("sector")
            if not sname:
                continue
            detail = build_sector(session, sector=sname)
            _write_json(SECTORS_DIR / f"{_slug(sname)}.json", detail)
            if idx == 0:
                _write_json(SNAP_DIR / "sector.json", detail)
        print(f"[db] sectors: {len(sec_rows)} sector detail files")

        # 4. Daily candles for top traded tickers + alerts
        if not skip_charts:
            tickers = _pick_tickers_from_wire(wire_rows, limit=chart_limit)
            export_daily_charts(tickers, sessions=180)

        # 5. Precomputed returns leaderboard (member mode) for recent months + ALL
        if not skip_returns:
            RETURNS_DIR.mkdir(parents=True, exist_ok=True)
            month_list = [m.get("month") for m in (months.get("data") or []) if m.get("month")][:return_months]
            for ym in month_list:
                try:
                    ret = build_returns_leaderboard(session, month=ym, date_field="filing", mode="member", limit=40)
                    _write_json(RETURNS_DIR / f"{ym}.json", ret)
                    n_rows = len((ret.get("data") or {}).get("rows") or [])
                    print(f"[returns] {ym}: {n_rows} members")
                except Exception as e:
                    print(f"[returns] {ym}: WARN {e}")
            try:
                ret_all = build_returns_leaderboard(session, month=None, date_field="filing", mode="member", limit=40)
                _write_json(SNAP_DIR / "returns_all.json", ret_all)
                print(f"[returns] all: {len((ret_all.get('data') or {}).get('rows') or [])} members")
            except Exception as e:
                print(f"[returns] all: WARN {e}")
    finally:
        session.close()


def main() -> int:
    ap = argparse.ArgumentParser(description="Export CI://TERMINAL static JSON snapshots")
    ap.add_argument("--market-only", action="store_true", help="Refresh market datasets and daily charts from existing wire_all.json (no SQLite needed)")
    ap.add_argument("--chart-limit", type=int, default=150, help="Max tickers for daily OHLCV charts")
    ap.add_argument("--return-months", type=int, default=6, help="Number of recent months to precompute returns for")
    ap.add_argument("--skip-market", action="store_true", help="Skip market datasets refresh")
    ap.add_argument("--skip-charts", action="store_true", help="Skip daily OHLCV chart export")
    ap.add_argument("--skip-returns", action="store_true", help="Skip returns leaderboard export")
    args = ap.parse_args()

    if not args.skip_market:
        export_market_datasets()

    if args.market_only:
        wire_path = SNAP_DIR / "wire_all.json"
        if not wire_path.exists():
            print(f"[error] {wire_path} not found for --market-only", file=sys.stderr)
            return 1
        wire = json.loads(wire_path.read_text(encoding="utf-8"))
        tickers = _pick_tickers_from_wire(wire.get("data") or [], limit=args.chart_limit)
        export_daily_charts(tickers, sessions=180)
    else:
        export_from_db(
            chart_limit=args.chart_limit,
            return_months=args.return_months,
            skip_charts=args.skip_charts,
            skip_returns=args.skip_returns,
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
