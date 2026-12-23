import Link from "next/link";
import type { Trade } from "@/lib/types";
import {
  assetTypeLabel,
  formatDate,
  formatRange,
  formatScore,
  isBuy,
  isExchange,
  politicianHref,
  sideLabel,
  tagKey,
  tickerHref,
} from "@/lib/format";
import { Avatar } from "./Avatar";
import { PartyPill } from "./PartyPill";
import { TagBadge } from "./TagBadge";

function sideClass(type?: string | null): "buy" | "sell" | "exch" {
  if (isExchange(type)) return "exch";
  return isBuy(type) ? "buy" : "sell";
}

function actionVerb(type?: string | null): string {
  if (isExchange(type)) return "EXCHANGED";
  return isBuy(type) ? "BOUGHT" : "SOLD";
}

function memberMeta(t: Trade): string {
  return [t.chamber, t.state_district].filter(Boolean).join(" · ");
}

function assetMeta(t: Trade): string {
  const parts: string[] = [];
  if (t.asset && t.asset !== t.ticker) parts.push(t.asset);
  const kind = assetTypeLabel(t.asset_type);
  if (kind) parts.push(kind);
  if (t.owner) parts.push(t.owner);
  if (t.strike != null || t.expiration_date) {
    const opt = `${t.strike != null ? `$${t.strike}` : "strike ?"}${t.expiration_date ? ` exp ${t.expiration_date}` : ""}`;
    parts.push(opt);
  }
  return parts.join(" · ");
}

export function DisclosureSpotlight({
  alerts,
  title = "Featured Disclosure Alert",
  viewAllHref,
  viewAllLabel = "All signals",
}: {
  alerts: Trade[];
  title?: string;
  viewAllHref?: string;
  viewAllLabel?: string;
}) {
  if (!alerts.length) return null;

  const [lead, ...rest] = alerts;
  const secondary = rest.slice(0, 3);
  const leadKey = tagKey(lead.tag);
  const leadSide = sideClass(lead.transaction_type);
  const leadLate = lead.lag_days != null && lead.lag_days > 45;
  const leadAssetMeta = assetMeta(lead);

  return (
    <section className="spotlight" aria-label={title}>
      <div className="section-head spotlight-head">
        <div className="spotlight-title-wrap">
          <span className={`pulse-dot ${leadKey}`} aria-hidden="true" />
          <h2 className="section-title">{title}</h2>
          <span className="spotlight-sub">Who · Action · Asset · Amount · Timing</span>
        </div>
        {viewAllHref && (
          <Link className="section-link" href={viewAllHref}>
            {viewAllLabel} →
          </Link>
        )}
      </div>

      <article className={`spotlight-hero severity-${leadKey}`}>
        <div className="spotlight-main">
          <div className="spotlight-badges">
            <TagBadge tag={lead.tag} />
            <span className={`side side-lg ${leadSide}`}>{actionVerb(lead.transaction_type)}</span>
            {leadLate && (
              <span className="lag-warn num">+{lead.lag_days}d late filing</span>
            )}
            {lead.sector && <span className="sector-chip">{lead.sector}</span>}
          </div>

          <div className="spotlight-identity">
            <Avatar src={lead.photo_url} name={lead.representative} party={lead.party} size="lg" />
            <div className="spotlight-copy">
              <div className="spotlight-headline">
                {lead.representative ? (
                  <Link className="spotlight-member" href={politicianHref(lead.representative)}>
                    {lead.representative}
                  </Link>
                ) : (
                  <span className="spotlight-member">Unknown member</span>
                )}
                <span className="spotlight-verb">{sideLabel(lead.transaction_type).toLowerCase()}</span>
                {lead.ticker ? (
                  <Link className="spotlight-ticker" href={tickerHref(lead.ticker)}>
                    {lead.ticker}
                  </Link>
                ) : (
                  <span className="spotlight-ticker dim">—</span>
                )}
                <span className="spotlight-amount num">
                  {formatRange(lead.amount_min, lead.amount_max, lead.amount)}
                </span>
              </div>

              <div className="spotlight-meta">
                <PartyPill party={lead.party} />
                {memberMeta(lead) && <span>{memberMeta(lead)}</span>}
                {leadAssetMeta && (
                  <>
                    <span className="dot-sep">·</span>
                    <span className="ellipsis" title={leadAssetMeta}>{leadAssetMeta}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {lead.reason && (
            <p className="spotlight-reason">
              <span className="reason-label">Signal</span>
              {lead.reason}
            </p>
          )}
        </div>

        <div className="spotlight-side">
          <div className="spotlight-kpis">
            <div className="skpi">
              <span className="skpi-k">Score</span>
              <span className="skpi-v num">{formatScore(lead.score)}<small>/100</small></span>
              <span className="score-bar score-bar-wide">
                <i className={`fill-${leadKey}`} style={{ width: `${Math.min(100, Math.max(0, lead.score || 0))}%` }} />
              </span>
            </div>
            <div className="skpi">
              <span className="skpi-k">Traded</span>
              <span className="skpi-v num skpi-date">{formatDate(lead.transaction_date)}</span>
            </div>
            <div className="skpi">
              <span className="skpi-k">Filed</span>
              <span className={`skpi-v num skpi-date ${leadLate ? "warn-text" : ""}`}>
                {formatDate(lead.notification_date)}
              </span>
            </div>
          </div>

          <div className="spotlight-actions">
            {lead.representative && (
              <Link className="btn-inline" href={politicianHref(lead.representative)}>
                Member profile
              </Link>
            )}
            {lead.ticker && (
              <Link className="btn-inline" href={tickerHref(lead.ticker)}>
                {lead.ticker} activity
              </Link>
            )}
            {lead.pdf_url && (
              <a className="btn-inline ext" href={lead.pdf_url} target="_blank" rel="noreferrer">
                Filing PDF ↗
              </a>
            )}
          </div>
        </div>
      </article>

      {secondary.length > 0 && (
        <div className="spotlight-grid">
          {secondary.map((t) => {
            const key = tagKey(t.tag);
            const side = sideClass(t.transaction_type);
            const late = t.lag_days != null && t.lag_days > 45;
            return (
              <article key={t.id} className={`alert-card severity-${key}`}>
                <div className="alert-card-top">
                  <div className="alert-member">
                    <Avatar src={t.photo_url} name={t.representative} party={t.party} size="sm" />
                    <div className="grow ellipsis">
                      {t.representative ? (
                        <Link className="name ellipsis" href={politicianHref(t.representative)}>
                          {t.representative}
                        </Link>
                      ) : (
                        <span className="name">Unknown</span>
                      )}
                      <div className="sub ellipsis">
                        <PartyPill party={t.party} /> {memberMeta(t)}
                      </div>
                    </div>
                  </div>
                  <TagBadge tag={t.tag} />
                </div>

                <div className="alert-card-trade">
                  <span className={`side ${side}`}>{sideLabel(t.transaction_type)}</span>
                  {t.ticker ? (
                    <Link className="alert-ticker" href={tickerHref(t.ticker)}>
                      {t.ticker}
                    </Link>
                  ) : (
                    <span className="alert-ticker dim">—</span>
                  )}
                  <span className="alert-amount num">
                    {formatRange(t.amount_min, t.amount_max, t.amount)}
                  </span>
                </div>

                <div className="alert-card-foot">
                  <span className={`num ${late ? "warn-text" : "faint"}`}>
                    Filed {formatDate(t.notification_date)}
                    {late ? ` (+${t.lag_days}d)` : ""}
                  </span>
                  <span className="num alert-score">Score {formatScore(t.score)}</span>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
