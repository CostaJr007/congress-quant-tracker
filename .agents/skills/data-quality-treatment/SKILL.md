---
name: data-quality-treatment
description: >-
  Use this skill when improving data treatment, cleaning, PDF/OCR parsing,
  ticker resolution, transaction/date sanitization, deduplication/merging,
  politician identity resolution, or running data-quality repair scripts in
  CongressQuantTracker.
---

# Data Quality & Treatment Runbook

Use this workflow when changing parsers, normalization, deduplication, or repair tooling.

## Key Files

- Single ingestion gate: `src/congress_quant_tracker/services/ingest.py`
- Shared canonical helpers: `src/congress_quant_tracker/common.py`
- PDF & OCR pipeline: `src/congress_quant_tracker/parsers/pdf_text.py`, `ptr_form.py`, `ptr_rows.py`, `house_ptr_parser.py`
- Maintenance/repair CLIs:
  - `scripts/repair_data_quality.py` (absurd dates, `0 -> NULL` values, misclassified options)
  - `scripts/merge_duplicate_politicians.py` (name spelling duplicates)
  - `scripts/purge_sample_data.py` (legacy seeded demo rows)
  - `scripts/reparse_ptr_pdfs.py` (re-read cached PDFs after parser/OCR improvements)
  - `scripts/prune_old_trades.py` (rows older than `DATA_WINDOW_DAYS`)

## Guarantees to Enforce

1. **All writes flow through `services/ingest.py`**:
   - Call `normalize_record(raw, session=session)` and check `(rec, reason)`.
   - Track every skip reason in `stats["skip_reasons"]` instead of silent drops.
   - Store via `store_trade(session, rec, pol)` and count `"added"` vs `"merged"`.
2. **Ticker & unlisted asset rules**:
   - Reject junk tickers via `BAD_TICKERS` / `sanitize_ticker()`.
   - When an asset has no market ticker, resolve from `Company` directory first; otherwise emit a stable `XX` + 4-char hash pseudo-symbol (`synthetic_ticker()`) with `;unlisted` in `notes`.
3. **Dates, amounts & asset classification**:
   - Sanitize trade vs option-expiration dates via `sanitize_trade_dates()`.
   - Clamp absurd years (`< 2000` or `> current_year + 1`).
   - Store unknown dollar amounts as `NULL`, never `0`.
   - Use House PTR bracketed codes (`PTR_ASSET_CODES` in `common.py`) before guessing from text.
4. **Scanned PDF / OCR handling**:
   - `pdf_text.py` walks `pdfplumber -> pypdf -> pypdfium2 -> OCR` per page.
   - `ptr_form.py` parses scanned grid checkboxes (`X` in side and lettered amount columns).
   - If no OCR engine is installed (`[ocr]` extra), report `method=empty` explicitly — never fake zero trades.
   - Keep `looks_like_sample()` rejecting the printed PTR example row (`"Example Mega Corp"`, `"EXMPL"`).
5. **Politician deduplication**:
   - Match via `find_politician(session, name, chamber=...)` (exact -> suffix-stripped -> chamber-scoped substring).
   - Then check `bioguide_id`, and for House also `(chamber="house", state, district)`.

## Dry-Run Repair Workflow

Always inspect before mutating SQLite:

1. `python scripts/reparse_ptr_pdfs.py --dry-run`
2. `python scripts/repair_data_quality.py` (add `--apply` only after reviewing output)
3. `python scripts/merge_duplicate_politicians.py` (add `--apply` only after reviewing output)
4. `python scripts/purge_sample_data.py` (add `--apply` only after reviewing output)

## Verification

Run the full quality/parser test slice:
`python -m pytest tests/test_ingest.py tests/test_data_quality.py tests/test_dedup_merge.py tests/test_classify_and_sectors.py tests/test_merge_duplicate_politicians.py tests/test_pdf_text.py tests/test_ptr_form.py tests/test_ptr_parser.py tests/test_ptr_rows.py`
