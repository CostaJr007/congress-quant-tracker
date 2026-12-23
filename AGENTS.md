# CongressQuantTracker — Workspace Agent Rules

These rules apply to all agents working in `congress-quant-tracker`. Follow them strictly whenever modifying pipelines, fetchers, parsers, API routes, or frontend views.

## Architecture Overview

- **Domain package**: `src/congress_quant_tracker/`
  - `fetchers/` — House Clerk FD (`house_official.py`), Senate eFD HTTP/Playwright (`senate_efd_http.py`, `senate_official.py`), CongressInvests fallback (`congress_invests.py`)
  - `parsers/` — Born-digital + scanned OCR PTR extraction (`house_ptr_parser.py`, `pdf_text.py`, `ptr_form.py`, `ptr_rows.py`)
  - `services/` — Unified ingestion (`ingest.py`), incremental checkpoints (`screener.py`), pipelines (`official_pipeline.py`, `senate_pipeline.py`, `data_updater.py`)
  - `enrichers/` — Sectors, companies, market quotes (`yfinance` + Yahoo Chart v8 / Stooq fallback), Tavily
  - `scoring/` — 0–100 suspicion score and tags (`routine`, `noteworthy`, `suspicious`, `high_alert`)
  - `database/models.py` — SQLAlchemy ORM (`Politician`, `Company`, `Trade`, `OptionsTrade`, `UpdateLog`, `PipelineState`)
- **API**: `server/api_server.py` + `server/routers/*` (FastAPI, SQLite, port `8000`)
- **Web UI**: `web_fused/` (Next.js 14 App Router, TypeScript, CSS design tokens in `app/globals.css`, port `3000`)
- **Terminal Desk**: `ci_terminal/` (static monospace ASCII desk served at `/terminal/`)
- **Scripts**: `scripts/` (CLI wrappers for pipelines and dry-run-by-default repair tools)
- **Tests**: `tests/` (`pytest`, isolated temp SQLite, zero network calls)

## Non-Negotiable Data Guarantees

1. **Single ingestion path**: Every disclosure record from every source MUST enter SQLite through `src/congress_quant_tracker/services/ingest.py` (`normalize_record` + `store_trade`). Never bypass it with direct ORM `Trade(...)` inserts in fetchers or scripts.
2. **Never silently drop disclosures**:
   - Same-day/same-side duplicates are **merged** (widened value ranges, backfilled fields).
   - Unlisted assets without a market ticker stay visible under stable `XX....` pseudo-symbols (`notes` carries `;unlisted`).
   - Unknown dollar amounts are stored as `NULL`, never `0` (so `$0` never pollutes volume aggregates or sorting).
3. **Reject demo/sample contamination**: Preserve `looks_like_sample()` guards (including the House PTR printed example row `"Example Mega Corp"` / `"EXMPL"`). Never seed production DBs.
4. **Provenance on every row**: `Trade.notes` must keep source tags (`house_official`, `senate`, etc.).
5. **Incremental checkpoints & window bounds**: Use `services/screener.py` (`resolve_since_days`, `save_checkpoint`). Never advance the watermark past failed filings. Never fetch or keep filings older than `DATA_WINDOW_DAYS`.
6. **Dry-run by default for repairs**: Maintenance scripts (`merge_duplicate_politicians.py`, `purge_sample_data.py`, `repair_data_quality.py`, `prune_old_trades.py`, `reparse_ptr_pdfs.py`) must only report unless `--apply` is explicitly passed.
7. **Security & repository hygiene**: Never commit `.env`, API keys, `*.db`, `data/`, or proxy credentials. Do not add Bloomberg trademarks or logos anywhere.

## Pipeline & Coding Conventions

- Keep pipeline stages isolated: a Senate eFD/Akamai outage or yfinance rate-limit error must never abort House ingestion or API startup.
- Use `datetime.now(timezone.utc).replace(tzinfo=None)` for new naive UTC timestamps where touching ORM/helper code.
- Keep `server/api_server.py` routes and `/api/dashboard` changes backwards-compatible with existing tests in `tests/test_api.py`.
- Python tooling: `ruff` (line-length 100, target py312), `black`, `pytest` (`python -m pytest`).
- Frontend tooling: run `npm run build` in `web_fused/` after TypeScript/Next.js changes.

## Specialized Workspace Skills

Activate the matching skill under `.agents/skills/` before multi-step work:

- `data-acquisition` — Fetching House/Senate filings, proxies, Akamai blocks, fallbacks, checkpoints.
- `data-quality-treatment` — PDF/OCR parsing, ticker & asset normalization, dedup/merge, politician identity, repair scripts.
- `pipeline-orchestration` — Coordinating `official_pipeline.py`, `senate_pipeline.py`, `daily_update.py`, scoring, enrichment, offline tests.
- `ui-disclosure-design` — Objective, scannable disclosure alerts and visual consistency in `web_fused/` and `ci_terminal/`.

## Project Agent Blueprints

Reusable specialist persona specs are versioned under `.agents/agents/`:

- `data-acquisition-agent.md` — Owns fetchers, fallback resilience, rate limits, and incremental indexing.
- `data-quality-agent.md` — Owns parsers, OCR, `ingest.py`, deduplication, identity resolution, and repair audits.
- `pipeline-architect-agent.md` — Owns orchestration, checkpoints, observability, stage isolation, and offline tests.
