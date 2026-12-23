---
name: ui-disclosure-design
description: >-
  Use this skill when improving the design or UX of CongressInvests (web_fused/)
  or CI://TERMINAL (ci_terminal/), especially for making disclosure alerts
  objective, scannable, and immediately clear about which representative traded,
  which ticker/asset was bought or sold, amount range, timing/lag, and why it
  was flagged.
---

# Objective Disclosure Alert Design Guidelines

Use this skill when editing `web_fused/app/**`, `web_fused/components/**`, `web_fused/app/globals.css`, or disclosure views in `ci_terminal/`.

## Core Objective: Answer 5 Questions in 2 Seconds

Every featured disclosure alert card or hero banner must communicate these facts immediately, without requiring the user to scroll into a raw table:

1. **WHO** — Member name (linked to `/politicians/[slug]`), avatar photo, party pill (`D`/`R`/`I`), chamber (`House`/`Senate`), and state-district (`CA-11`).
2. **ACTION** — Explicit, high-contrast action badge (`BUY` / `SELL` / `EXCH`), never buried inside text.
3. **WHAT** — Prominent ticker symbol (linked to `/stocks/[ticker]`), asset/company name, and instrument/owner tag when relevant (`Call`/`Put`, `SP`/`JT`, strike/expiration).
4. **HOW MUCH & WHEN** — Dollar value range (`$50K–$100K`), trade date vs filing date, and explicit late-disclosure warning (`+Nd late` when `lag_days > 45`).
5. **WHY IT MATTERS** — Suspicion score (`0–100`), tag (`High alert` / `Suspicious` / `Noteworthy`), and concise `reason` string (plus source PDF link when available).

## Visual System (`web_fused/app/globals.css`)

Preserve the dark institutional desk aesthetic:

- Backgrounds: `--bg: #080808`, `--surface: #121212`, `--surface-2: #171717`, borders `--line: #262626`
- Primary accent: `--accent: #f28c00` / `--accent-2: #f59e0b` (amber, no Bloomberg marks)
- Semantic colors:
  - Buy: `--buy: #22c55e` / `--buy-dim`
  - Sell: `--sell: #ef4444` / `--sell-dim`
  - Exchange: neutral amber/slate tint (`.side.exch`)
  - Alert severity: `--high-alert: #ef4444`, `--suspicious: #f97316`, `--noteworthy: #3b82f6`, `--routine: #737373`
- Typography: `--sans` (Inter) for labels/prose, `--mono` (JetBrains Mono, `tabular-nums`) for tickers, money, dates, and scores.
- Keep responsive breakpoints working across desktop (`>= 1100px`), tablet (`<= 1100px`), mobile (`<= 860px` / `<= 520px`), and 4K (`>= 2200px`).

## Component & API Alignment

- Reuse `Avatar`, `PartyPill`, `TagBadge`, and helpers from `web_fused/lib/format.ts`.
- Keep `/api/dashboard` backwards-compatible when adding fields (e.g., `featured_alerts` alongside `recent_trades`).
- Avoid speculative language or investment advice; display factual filing details and midpoint disclaimers clearly.

## Verification

1. Backend contract check: `python -m pytest tests/test_api.py`
2. Frontend typecheck & production build:
   `cd web_fused; npm run build`
