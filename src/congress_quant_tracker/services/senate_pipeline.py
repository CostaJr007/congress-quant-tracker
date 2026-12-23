"""Senate data pipeline with fallback strategies."""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from congress_quant_tracker.common import (
    find_politician,
    refresh_politician_stats,
    score_trades,
)
from congress_quant_tracker.config import settings
from congress_quant_tracker.database.models import (
    Politician,
    Trade,
    UpdateLog,
    get_engine,
    get_session,
    init_db,
)
from congress_quant_tracker.fetchers.congress_invests import (
    _load_members_db,
    _normalize_party,
)
from congress_quant_tracker.fetchers.senate_official import (
    SenateEfdPlaywrightFetcher,
    fetch_senate_via_congressinvests_sync,
    probe_efd_access,
)
from congress_quant_tracker.scoring.scorer import TradeScorer

logger = logging.getLogger(__name__)


class SenatePipeline:
    """
    Load Senate trades into SQLite.

    strategy:
      auto            — try eFD Playwright, else CongressInvests
      congressinvests — only free API
      efd             — only Playwright eFD (needs unblocked IP)
    """

    def __init__(self) -> None:
        settings.ensure_dirs()
        self.engine = get_engine(settings.DATABASE_URL)
        init_db(settings.DATABASE_URL)
        self.scorer = TradeScorer()
        self.members = _load_members_db()

    def run(
        self,
        strategy: str = "auto",
        max_pages: int = 25,
        max_efd_reports: int = 40,
        headless: bool = True,
        since_days: int | None = None,
    ) -> dict:
        session = get_session(self.engine)
        log = UpdateLog(
            update_type="senate_update",
            status="started",
            started_at=datetime.now(timezone.utc).replace(tzinfo=None),
        )
        session.add(log)
        session.commit()

        stats = {
            "strategy_requested": strategy,
            "strategy_used": None,
            "efd_probe": None,
            "reports_indexed": 0,
            "trades_fetched": 0,
            "trades_added": 0,
            "politicians_added": 0,
            "trades_scored": 0,
            "errors": 0,
        }

        try:
            log.status = "in_progress"
            session.commit()

            from datetime import timedelta as _td

            from congress_quant_tracker.services.screener import (
                resolve_since_days,
                save_checkpoint,
            )

            effective_days, mode = resolve_since_days(
                session, since_days, "senate_last_run"
            )
            stats["screener_mode"] = mode
            stats["since_days"] = effective_days
            since = datetime.now(timezone.utc).date() - _td(days=effective_days)

            trades: list[dict] = []
            probe = probe_efd_access()
            stats["efd_probe"] = probe
            print(f"[Senate] eFD probe: {probe}")

            use = strategy
            if strategy == "auto":
                use = "efd" if probe.get("reachable") else "congressinvests"
                print(f"[Senate] auto -> {use}")

            if use == "efd":
                # Fast-fail hint when Akamai blocks and no proxy can help — avoids
                # launching a browser that takes 60s+ to hit the same 403.
                if (
                    probe.get("blocked_by_akamai")
                    and not settings.HTTP_PROXY
                    and strategy == "efd"
                ):
                    logger.warning(
                        "eFD blocked by Akamai and no HTTP_PROXY set; "
                        "try --strategy congressinvests or set HTTP_PROXY to a residential exit IP"
                    )
                try:
                    # Prefer lightweight HTTP session (proxy-friendly)
                    from congress_quant_tracker.fetchers.senate_efd_http import SenateEfdHttpClient
                    from congress_quant_tracker.fetchers.senate_official import (
                        parse_senate_ptr_html,
                    )

                    with SenateEfdHttpClient(probe=probe) as efd:
                        agree = efd.accept_terms()
                        print(f"[Senate] eFD agree: {agree}")
                        # Larger index so every senator who filed is registered,
                        # even when report detail parsing is capped.
                        index_reports = efd.fetch_ptr_index(max_rows=max(max_efd_reports, 200))
                        stats["reports_indexed"] = len(index_reports)
                        print(f"[Senate] eFD reports: {len(index_reports)}")
                        for rep in index_reports:
                            rname = (rep.get("name") or "").strip()
                            if not rname:
                                continue
                            try:
                                with session.begin_nested():
                                    _, created = self._ensure_senator(session, rname)
                                    if created:
                                        stats["politicians_added"] = stats.get("politicians_added", 0) + 1
                            except Exception as e:
                                stats["errors"] = stats.get("errors", 0) + 1
                                logger.debug("Senator register fail %s: %s", rname, e)
                        session.commit()
                        for rep in index_reports[:max_efd_reports]:
                            try:
                                if not rep.get("url"):
                                    continue
                                html = efd.fetch_ptr_html(rep["url"])
                                parsed = parse_senate_ptr_html(html, rep)
                                trades.extend(parsed)
                            except Exception as e:
                                stats["errors"] = stats.get("errors", 0) + 1
                                logger.warning("PTR parse fail %s: %s", rep.get("url"), e)
                    stats["strategy_used"] = "efd_http"
                except Exception as e:
                    print(f"[Senate] eFD HTTP failed ({e}); trying Playwright...")
                    try:
                        fetcher = SenateEfdPlaywrightFetcher(headless=headless)
                        index_reports = fetcher.fetch_ptr_index(max_rows=max(max_efd_reports, 200))
                        stats["reports_indexed"] = len(index_reports)
                        print(f"[Senate] eFD Playwright reports: {len(index_reports)}")
                        for rep in index_reports:
                            rname = (rep.get("name") or "").strip()
                            if not rname:
                                continue
                            try:
                                with session.begin_nested():
                                    _, created = self._ensure_senator(session, rname)
                                    if created:
                                        stats["politicians_added"] = stats.get("politicians_added", 0) + 1
                            except Exception as e:
                                stats["errors"] = stats.get("errors", 0) + 1
                                logger.debug("Senator register fail %s: %s", rname, e)
                        session.commit()
                        for rep in index_reports[:max_efd_reports]:
                            try:
                                if not rep.get("url"):
                                    continue
                                html = fetcher.fetch_ptr_html(rep["url"])
                                parsed = parse_senate_ptr_html(html, rep)
                                trades.extend(parsed)
                            except Exception as e2:
                                stats["errors"] = stats.get("errors", 0) + 1
                                logger.warning("PTR parse fail %s: %s", rep.get("url"), e2)
                        stats["strategy_used"] = "efd_playwright"
                    except Exception as e2:
                        print(f"[Senate] eFD failed ({e2}); falling back to CongressInvests")
                        try:
                            trades = fetch_senate_via_congressinvests_sync(max_pages=max_pages, since=since)
                        except Exception as e3:
                            logger.warning("CongressInvests fallback also failed: %s", e3)
                            trades = []
                            stats["errors"] = stats.get("errors", 0) + 1
                            stats["fallback_error"] = str(e3)[:300]
                        stats["strategy_used"] = "congressinvests_fallback"
                        stats["errors"] = stats.get("errors", 0) + 1
                        stats["efd_error"] = str(e2)[:300]
            else:
                try:
                    trades = fetch_senate_via_congressinvests_sync(max_pages=max_pages, since=since)
                except Exception as e:
                    logger.warning("CongressInvests fetch failed: %s", e)
                    trades = []
                    stats["errors"] = stats.get("errors", 0) + 1
                    stats["fallback_error"] = str(e)[:300]
                stats["strategy_used"] = "congressinvests"

            stats["trades_fetched"] = len(trades)
            print(f"[Senate] fetched {len(trades)} trades via {stats['strategy_used']}")

            for t in trades:
                try:
                    with session.begin_nested():
                        if self._store(session, t, stats):
                            stats["trades_added"] += 1
                except Exception as e:
                    stats["errors"] += 1
                    logger.debug("store fail: %s", e)
            session.commit()

            print("[Senate] Scoring...")
            try:
                from congress_quant_tracker.enrichers.sectors import apply_sectors_to_session

                apply_sectors_to_session(session)
            except Exception:
                pass
            self._score(session, stats)
            self._update_pols(session)

            log.status = "completed"
            log.records_processed = stats["trades_added"]
            log.completed_at = datetime.now(timezone.utc).replace(tzinfo=None)
            log.details = str(stats)
            session.commit()
            try:
                if not stats.get("fallback_error") and not (
                    stats.get("errors", 0) > 0 and stats.get("trades_fetched", 0) == 0
                ):
                    save_checkpoint(session, "senate_last_run")
            except Exception:
                logger.debug("senate checkpoint save failed", exc_info=True)
            print("[OK] Senate done: trades_added=%s fetched=%s strategy=%s" % (
                stats.get("trades_added"),
                stats.get("trades_fetched"),
                stats.get("strategy_used"),
            ))
            try:
                from congress_quant_tracker.notifiers.discord_notifier import notify_pipeline_result

                notify_pipeline_result("senate_update", stats)
            except Exception:
                pass
            return stats

        except Exception as e:
            err = str(e).encode("ascii", "replace").decode("ascii")
            try:
                session.rollback()
                log.status = "failed"
                log.error_message = err[:500]
                log.completed_at = datetime.now(timezone.utc).replace(tzinfo=None)
                log.details = str(stats)
                session.commit()
            except Exception:
                pass
            raise
        finally:
            session.close()

    def _ensure_senator(self, session, name: str) -> tuple[Politician, bool]:
        """Find or create a Senate politician. Returns (politician, created)."""
        pol = find_politician(session, name, chamber="senate")
        if pol:
            return pol, False
        key = name.lower()
        info = self.members.get(key, {})
        if not info and " " in key:
            info = self.members.get(f"{key.split()[0]} {key.split()[-1]}", {}) or {}
        party = info.get("party") or "I"
        if party not in ("D", "R", "I"):
            party = _normalize_party(str(party))
        bio_id = info.get("bioguide_id")
        if bio_id:
            by_bio = session.query(Politician).filter(Politician.bioguide_id == bio_id).first()
            if by_bio:
                return by_bio, False
        pol = Politician(
            name=name,
            chamber="senate",
            party=party,
            state=(info.get("state") or "")[:2],
            bioguide_id=bio_id,
        )
        session.add(pol)
        session.flush()
        return pol, True

    def _store(self, session, trade: dict, stats: dict) -> bool:
        """Store one Senate trade via the shared ingestion path.

        Returns True only when a NEW row was inserted; duplicates are merged
        (never silently dropped) by the ingest layer.
        """
        from congress_quant_tracker.services.ingest import normalize_record, store_trade

        raw = {**trade, "source": trade.get("source") or "senate"}
        rec, reason = normalize_record(raw, session=session)
        if not rec:
            if reason == "sample_data_rejected":
                stats["samples_rejected"] = stats.get("samples_rejected", 0) + 1
            else:
                stats["trades_skipped"] = stats.get("trades_skipped", 0) + 1
            return False

        name = rec["politician_name"]
        pol, created = self._ensure_senator(session, name)
        if created:
            stats["politicians_added"] = stats.get("politicians_added", 0) + 1

        status = store_trade(session, rec, pol)
        if status == "merged":
            stats["trades_merged"] = stats.get("trades_merged", 0) + 1
        return status == "added"

    def _score(self, session, stats: dict) -> None:
        trades = session.query(Trade).filter(Trade.tag.is_(None)).all()
        score_trades(session, trades, stats)

    def _update_pols(self, session) -> None:
        refresh_politician_stats(session, chamber="senate")
