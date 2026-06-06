# Product Requirements Document: AI API Usage Desktop Widget

**Version**: Draft 1.0
**Date**: 2026-06-06
**Author**: Li
**Status**: Approved for implementation

---

## 1. Introduction / Overview

A macOS **desktop widget** (rendered on the desktop wallpaper layer via [Übersicht](https://tracesof.net/uebersicht/), **not** a menu-bar app) that displays at-a-glance API usage across three AI providers: **Anthropic**, **DeepSeek**, and **OpenRouter**.

Data is pulled **directly from each provider's official API** and refreshed **every 5 minutes**. The widget gives a single-pane view of spend, balance, token consumption, and rate-limit headroom so the user can monitor cost and quota without logging into three separate dashboards.

### Why this exists
- Spend across multiple AI providers is invisible until the monthly bill arrives.
- Each provider has a separate console; there is no unified view.
- A passive, always-visible desktop widget removes the friction of manually checking.

---

## 2. Goals / Objectives

| # | Goal | Measure |
|---|------|---------|
| G1 | Unified at-a-glance view of 3 providers | All 3 provider cards visible on desktop simultaneously |
| G2 | Near-real-time freshness | Data refreshed every 5 minutes (±30s), last-updated timestamp shown |
| G3 | Show every metric each API can provide | Per-provider: spend, balance, tokens, rate-limit — render real value or `N/A` |
| G4 | Cost visibility across two windows | Each card shows **today** and **this month** figures where the API supports it |
| G5 | Zero-friction operation | After one-time setup, runs unattended on login with no user interaction |
| G6 | Secure, simple key handling | Keys read from environment-variable-backed config; never hardcoded, never committed |

---

## 3. Target Audience / User Personas

**Primary persona — "The multi-provider developer" (Li)**
- Individual developer/power-user running workloads across Anthropic, DeepSeek, and OpenRouter.
- Is an **organization admin** on Anthropic (can mint an Admin API key).
- Comfortable editing config files and installing developer tooling (Übersicht, Homebrew).
- Wants passive monitoring, not an interactive app. Single-user, single-machine (personal Mac).
- Pain point: surprise bills, running out of prepaid balance mid-task.

Non-goals for audience: not a team/multi-tenant product, no shared dashboards, no historical analytics warehouse.

---

## 4. User Stories / Use Cases

- **US1** — As a developer, I want to see all three providers' usage on my desktop, so that I don't have to open three consoles.
- **US2** — As a developer, I want the data to refresh every 5 minutes automatically, so that the numbers are current without me doing anything.
- **US3** — As a developer, I want to see today's and this month's spend, so that I can track burn rate against my budget.
- **US4** — As a developer, I want to see my DeepSeek and OpenRouter remaining balance, so that I can top up before running out.
- **US5** — As a developer, I want to see Anthropic token consumption and rate-limit headroom, so that I can tell whether I'm near limits.
- **US6** — As a developer, I want metrics an API can't provide to show `N/A` rather than break the layout, so that the widget stays readable.
- **US7** — As a developer, I want a clear "last updated HH:MM" and an error indicator per provider, so that I can trust the data or know when a fetch failed.
- **US8** — As a developer, I want my API keys stored outside the widget code, so that nothing sensitive is committed or exposed.

---

## 5. Functional Requirements

### 5.1 Data sources & metric matrix
Each provider card renders the metrics its API supports; unsupported metrics render `N/A`.

| Provider | Spend (today / month) | Balance / remaining | Tokens | Rate-limit headroom | Auth |
|----------|----------------------|---------------------|--------|---------------------|------|
| **Anthropic** | ✅ Cost Report (daily $, aggregate to today + MTD) | ❌ N/A (post-paid, no balance) | ✅ Usage Report (input/output/cache tokens) | ✅ Rate Limits API | **Admin API key** `sk-ant-admin…` |
| **DeepSeek** | ❌ N/A (no public spend endpoint) | ✅ `/user/balance` (total/granted/topped-up, CNY) | ❌ N/A | ❌ N/A | Standard API key (Bearer) |
| **OpenRouter** | ✅ `/credits` (total_usage → derive spend) | ✅ `/credits` (total_credits − total_usage) + `/key` limit_remaining | ❌ N/A (not aggregated) | ✅ `/key` (rate limit + limit_remaining) | Standard API key (Bearer) |

> Note: "today / this month" applies to spend & tokens (time-bucketed). Balance and rate-limit are point-in-time snapshots.

### 5.2 Core behaviours
- **FR1** Widget displays one card per provider (3 cards), each labelled with provider name + icon/color.
- **FR2** Each card shows the supported metrics from the matrix above; missing metrics show `N/A` (greyed).
- **FR3** Data refreshes on a **5-minute interval**; Übersicht's `refreshFrequency` drives this.
- **FR4** Each card shows a **last-updated timestamp** (local time).
- **FR5** On a per-provider fetch failure, that card shows an **error state** (e.g. ⚠ + short message) without breaking the others.
- **FR6** Currency shown in the API's native unit (Anthropic/OpenRouter USD `$`, DeepSeek CNY `¥`); no FX conversion.
- **FR7** Anthropic spend = sum of Cost Report for **today (UTC day)** and **month-to-date**; tokens similarly bucketed.
- **FR8** OpenRouter spend = `total_usage` (lifetime) and, where derivable, a today/MTD delta is **out of scope for v1** (lifetime usage + remaining shown instead; see Open Questions).
- **FR9** Keys are loaded from an env-backed config file; the widget never contains literal keys.
- **FR10** Optional low-balance highlight: when DeepSeek/OpenRouter remaining balance falls below a configurable threshold, the value renders in a warning color. *(Nice-to-have, v1 optional.)*

### 5.3 Configuration
- **FR11** A single config file at `~/.config/api-usage-monitor/.env` holds:
  `ANTHROPIC_ADMIN_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`, and optional threshold settings.
- **FR12** If a provider's key is absent, its card renders a **"not configured"** state and does not block the other providers.

---

## 6. Non-Functional Requirements

- **NFR1 — Refresh reliability**: True 5-minute cadence (Übersicht is chosen specifically because native WidgetKit cannot guarantee this).
- **NFR2 — Performance**: A refresh cycle (3 API calls, some multi-endpoint) completes in < 10s; widget render is instant from cached JSON.
- **NFR3 — Resilience**: A slow/failed provider must not block rendering of the others (independent fetch + per-card error isolation; sensible timeouts ~8s per call).
- **NFR4 — Security**: Keys only in `~/.config/api-usage-monitor/.env` (chmod 600). No keys in widget JS, repo, logs, or screenshots. `.gitignore` excludes the env file.
- **NFR5 — Privacy**: All calls go directly to provider APIs over HTTPS; no third-party telemetry.
- **NFR6 — Maintainability**: Each provider is an isolated adapter module so APIs can change independently.
- **NFR7 — Footprint**: Lightweight — a periodic shell/Node fetch + static HTML/CSS render; no Electron, no always-running heavy process.
- **NFR8 — Rate-limit politeness**: 5-min cadence respects provider polling guidance (Anthropic recommends ≤1 poll/min; data has ~5-min latency, so 5-min cadence is well within bounds).

---

## 7. Design Considerations

- **Layout**: Vertical stack of 3 cards (or compact 3-column row — configurable), positioned top-right of desktop by default.
- **Aesthetic**: Dark, semi-transparent card background suited to sitting on a wallpaper; provider accent colors (Anthropic warm/clay, DeepSeek blue, OpenRouter neutral).
- **Per-card anatomy**:
  - Header: provider name + status dot (green ok / red error / grey not-configured).
  - Body: metric rows — label + value, `N/A` greyed.
  - Footer: "updated HH:MM".
- **Typography**: Monospace or tabular figures for numbers so values don't jitter on refresh.
- **States to design**: loading (first run), ok, partial (some metrics N/A), error, not-configured.
- **Responsiveness**: Fixed widget width (~280–340px); height grows with content.

---

## 8. Success Metrics

- **SM1** All 3 cards render with live data within 1 minute of login. *(target: 100%)*
- **SM2** Refresh occurs every 5 minutes; observed drift < 30s. *(target: ≥95% of cycles)*
- **SM3** A single provider outage never blanks the other two cards. *(target: 100%)*
- **SM4** Zero API keys present in the git repo or widget source. *(target: 0, enforced by .gitignore + review)*
- **SM5** User checks provider consoles manually ≤1×/week after adoption (qualitative).

---

## 9. Open Questions / Future Considerations

- **OQ1** OpenRouter exposes lifetime `total_usage`, not a today/MTD breakdown. v1 shows lifetime usage + remaining; a daily-delta tracker (persist snapshots locally to compute deltas) is a **future** enhancement.
- **OQ2** DeepSeek currently exposes only balance. If/when DeepSeek ships a usage endpoint, add spend/tokens to its card.
- **OQ3** Low-balance desktop **notification** (vs. just color highlight) — future.
- **OQ4** Multi-currency normalization to a single display currency — deliberately out of scope.
- **OQ5** Anthropic Cost Report day boundary is UTC; consider a local-timezone "today" reconciliation in a later version.
- **OQ6** Historical charts / sparklines (requires local persistence of snapshots) — future phase.

---
