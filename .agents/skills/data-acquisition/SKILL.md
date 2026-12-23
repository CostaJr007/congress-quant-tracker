---
name: data-acquisition
description: >-
  Use this skill when working on CongressQuantTracker data acquisition: House
  Clerk FD index/ZIP/PDF fetching, Senate eFD HTTP/Playwright scraping, Akamai
  403/proxy handling, CongressInvests fallback, rate limiting, or incremental
  screener checkpoints.
---

# Data Acquisition Runbook

Use this workflow when debugging, extending, or hardening disclosure fetchers in `src/congress_quant_tracker/fetchers/`.

## Key Files

- House Clerk: `src/congress_quant_tracker/fetchers/house_official.py`
- Senate eFD HTTP (proxy-friendly): `src/congress_quant_tracker/fetchers/senate_efd_http.py`
- Senate eFD Playwright + probe + fallback: `src/congress_quant_tracker/fetchers/senate_official.py`
- CongressInvests fallback & member DB: `src/congress_quant_tracker/fetchers/congress_invests.py`
- Market quote fallbacks: `src/congress_quant_tracker/enrichers/market_providers.py`, `market_data.py`
- Incremental checkpoint windowing: `src/congress_quant_tracker/services/screener.py`
- Config flags: `src/congress_quant_tracker/config.py`

## Procedure

1. **Check connectivity and source mode first**:
   - Senate eFD reachability: call `GET /api/pipeline/senate-probe` or `probe_efd_access()`.
   - Remember Akamai/403 behavior: when blocked and no `HTTP_PROXY` is set, fail fast to `congressinvests` fallback instead of stalling on a 60s Playwright launch.
   - House Clerk: keep the HTTP client open across both `fetch_ptr_index()` and `download_pdf()` calls so downloads reuse the session.
2. **Respect incremental windows & overlaps**:
   - Always resolve lookback via `resolve_since_days(session, requested, run_key, filing_key)`.
   - Never fetch beyond `DATA_WINDOW_DAYS` (default `730`).
   - Keep `SCREENER_OVERLAP_DAYS` (default `7`) so late/amended filings are re-checked idempotently.
3. **Register all filers before PDF/HTML caps**:
   - Index the full filer roster (`fetch_all_filers()` / `max_rows=max(max_efd_reports, 200)`) and ensure politicians exist in DB before capping detail downloads.
4. **Never drop failed filings silently**:
   - Record every failed filing date in `failed_dates` so the checkpoint watermark is held back (`min(failed_dates) - 1 day`) and the next run retries it.
   - Capture structured stats (`filings_indexed`, `filings_selected`, `pdfs_downloaded`, `errors`, `strategy_used`, `fallback_error`).
5. **Respect secrets & timeouts**:
   - Read proxies, keys, and timeouts from `settings` (`FETCH_TIMEOUT_SECONDS`, `HTTP_PROXY`, `TAVILY_API_KEY`). Never log proxy credentials or commit `.env`.

## Verification

- Run offline pipeline tests (no network):
  `python -m pytest tests/test_pipelines_offline.py tests/test_pipeline_common.py tests/test_market_providers.py`
- For a targeted live House run (small cap):
  `python scripts/update_official.py --days 14 --max 10`
- For a targeted Senate probe/check:
  `python scripts/update_senate.py --strategy congressinvests --pages 2`
