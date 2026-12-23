---
name: pipeline-orchestration
description: >-
  Use this skill when organizing, refactoring, scheduling, or debugging
  CongressQuantTracker pipelines (official_pipeline, senate_pipeline,
  data_updater, daily_update, enrich_all, API triggers, checkpoints, UpdateLog,
  scoring order, and stage isolation).
---

# Pipeline Orchestration Runbook

Use this workflow when restructuring pipeline stages, changing execution order, adding metrics/logs, or updating HTTP triggers.

## Pipeline Entry Points

- House: `src/congress_quant_tracker/services/official_pipeline.py` (`OfficialHousePipeline`)
- Senate: `src/congress_quant_tracker/services/senate_pipeline.py` (`SenatePipeline`)
- Full updater/rescore: `src/congress_quant_tracker/services/data_updater.py` (`DataUpdateService`)
- Daily CLI/scheduler: `scripts/daily_update.py`
- Enrichment chain: `scripts/enrich_all.py` (sectors + photos + options + rescore)
- HTTP triggers: `server/routers/pipeline.py` (`/api/pipeline/*`)

## Canonical Stage Order

Every end-to-end run must follow this order:

1. **Preflight & `UpdateLog(status="started")`** — record run type and start timestamp.
2. **Source discovery & filer registration** — index filings and register politicians inside nested savepoints (`session.begin_nested()`) so one bad name never poisons the batch.
3. **Incremental window resolution** — call `screener.resolve_since_days(...)`.
4. **Fetch -> Parse -> Optional Enrich -> `services/ingest.py`** — commit per filing (House) or nested savepoint per trade (Senate). Track `errors`, `trades_added`, `trades_merged`, `trades_skipped`, `skip_reasons`, `parse_methods`, `done_dates`, and `failed_dates`.
5. **Sector resolution** — run `apply_sectors_to_session(session)` before scoring so sector-aware signals have metadata.
6. **Scoring** — score newly added/untagged rows via `score_trades(...)` (keep `NO_YF` respected for scorer speed).
7. **Politician aggregate refresh** — `refresh_politician_stats(session, chamber=...)`.
8. **Checkpoint & `UpdateLog(status="completed")`** — only advance `pipeline_state` watermark across succeeded filings (`min(failed_dates) - 1 day` if failures occurred).
9. **Optional notification** — best-effort Discord webhook; never raise.

## Stage Isolation & Reliability Rules

- A failure in **Senate** (Akamai 403 / upstream outage) must NEVER abort **House** or **Company enrichment**.
- A failure in **yfinance** or **Tavily** must degrade gracefully (skip enrichment, never abort trade storage).
- Always roll back only the failing filing/savepoint (`session.rollback()` or `begin_nested()`), keeping earlier commits intact.
- Keep `stats` dictionaries ASCII-safe on error logging (`err.encode("ascii", "replace").decode("ascii")`) for Windows consoles.
- Always close HTTP clients and SQLAlchemy sessions in `finally:` blocks.

## Verification

1. Run offline pipeline & scorer tests:
   `python -m pytest tests/test_pipelines_offline.py tests/test_pipeline_common.py tests/test_scorer.py tests/test_api.py`
2. Confirm full suite passes:
   `python -m pytest`
3. Check `UpdateLog` and `pipeline_state` invariants if schema or checkpoint keys change.
