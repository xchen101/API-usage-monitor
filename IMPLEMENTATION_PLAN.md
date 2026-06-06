# Implementation Plan: AI API Usage Desktop Widget

> **For Claude Code.** This is a complete, self-contained build spec. Implement it phase by phase, top to bottom. Each phase ends with a verification step you must pass before continuing. Reference `PRD.md` in this same folder for the product rationale.

---

## 0. Summary

Build a macOS **Übersicht** desktop widget that shows API usage for **Anthropic**, **DeepSeek**, and **OpenRouter**, refreshing every **5 minutes**, pulling directly from each provider's API.

- **Why Übersicht** (not WidgetKit): WidgetKit timeline refreshes are system-throttled and cannot guarantee a 5-minute cadence. Übersicht runs a shell command on a fixed interval and renders the result as HTML/CSS on the desktop layer — exactly the requirement.
- **Architecture**: A Node.js **fetcher** script does all API work and prints one JSON blob to stdout. The Übersicht **widget** (`.jsx`) runs that script every 5 minutes via `command` + `refreshFrequency`, parses the JSON, and renders 3 cards. The widget itself does **no** networking — separation keeps secrets and logic out of the render layer.
- **Keys**: read from `~/.config/api-usage-monitor/.env` (env-var style). The fetcher loads this file explicitly because Übersicht's non-interactive shell does **not** source `~/.zshrc`.

```
┌────────────────────────────┐   spawns every 5 min    ┌──────────────────────┐
│ Übersicht widget (.jsx)    │ ──── command: node ───▶ │ fetcher (Node CLI)   │
│  - renders 3 provider cards│                          │  - loads ~/.config…  │
│  - parses JSON from stdout │ ◀──── JSON on stdout ─── │  - 3 provider adapters│
└────────────────────────────┘                          │  - normalizes output │
                                                         └──────────────────────┘
```

---

## 1. Tech stack & prerequisites

- **macOS** with [Übersicht](https://tracesof.net/uebersicht/) installed (`brew install --cask ubersicht`).
- **Node.js ≥ 18** (uses built-in global `fetch`; no HTTP deps needed).
- Language: **JavaScript/Node** for the fetcher, **JSX** (Übersicht's React-like syntax via emotion/styled) for the widget.
- No build step required. Keep dependencies at zero if possible (Node 18+ `fetch` covers it).

---

## 2. Project structure

Create everything under the repo root (`API-usage-monitor/`):

```
API-usage-monitor/
├── PRD.md
├── IMPLEMENTATION_PLAN.md
├── README.md                      # setup + install instructions (Phase 6)
├── .gitignore                     # MUST ignore .env and any secrets
├── .env.example                   # template, committed
├── fetcher/
│   ├── index.js                   # CLI entry: loads env, runs adapters, prints JSON
│   ├── config.js                  # loads ~/.config/api-usage-monitor/.env
│   ├── lib/
│   │   └── http.js                # fetch wrapper: timeout, JSON, error normalization
│   └── providers/
│       ├── anthropic.js           # Cost Report + Usage Report + Rate Limits
│       ├── deepseek.js            # /user/balance
│       └── openrouter.js          # /credits + /key
├── widget/
│   └── api-usage.jsx              # Übersicht widget (symlinked/copied into widgets dir)
└── scripts/
    └── install.sh                 # symlink widget into ~/Library/Application Support/Übersicht/widgets
```

---

## 3. Configuration & secrets

### 3.1 `.env.example` (committed)
```dotenv
# Copy to ~/.config/api-usage-monitor/.env and fill in. chmod 600 that file.
# Anthropic requires an ADMIN key (sk-ant-admin...), not a normal API key.
ANTHROPIC_ADMIN_KEY=
DEEPSEEK_API_KEY=
OPENROUTER_API_KEY=

# Optional: warn (color highlight) when remaining balance drops below threshold
DEEPSEEK_LOW_BALANCE_CNY=20
OPENROUTER_LOW_BALANCE_USD=5
```

### 3.2 `.gitignore` (committed)
```
.env
*.env
!.env.example
node_modules/
```

### 3.3 `fetcher/config.js`
- Resolve config path: `path.join(os.homedir(), '.config/api-usage-monitor/.env')`.
- Parse it manually (simple `KEY=VALUE` per line, ignore blanks/`#`). Do **not** rely on `dotenv` being installed; a ~15-line parser is fine. Merge over `process.env` so real env vars still work as a fallback.
- Export `{ anthropicKey, deepseekKey, openrouterKey, thresholds }`.
- A missing file is **not** fatal — return whatever keys exist; providers without a key report `not_configured`.

---

## 4. Provider adapters (the API contract — implement exactly)

Each adapter exports `async function fetchX(key, ctx)` returning a normalized object:

```js
// normalized provider result
{
  id: 'anthropic' | 'deepseek' | 'openrouter',
  name: 'Anthropic',
  status: 'ok' | 'error' | 'not_configured',
  error: null | 'short message',
  metrics: {
    spendToday:   { value: 12.34, unit: 'USD', available: true },
    spendMonth:   { value: 210.5, unit: 'USD', available: true },
    balance:      { value: null,  unit: 'USD', available: false }, // -> renders N/A
    tokens:       { value: 1530000, unit: 'tok', available: true },
    rateLimit:    { value: '…', available: true }
  }
}
```
> `available: false` ⇒ widget renders `N/A`. This is how the "能取的都取，缺的显示 N/A" rule is enforced uniformly.

### 4.1 Anthropic — `providers/anthropic.js`
**Auth header (all calls):**
```
x-api-key: <ANTHROPIC_ADMIN_KEY>
anthropic-version: 2023-06-01
```
**Base:** `https://api.anthropic.com`

1. **Cost Report (spend)** — `GET /v1/organizations/cost_report`
   - Query: `starting_at` = first day of current month (UTC, ISO8601), bucket by day.
   - Sum all returned cost amounts for **MTD** → `spendMonth`.
   - Sum the bucket whose date == today (UTC) → `spendToday`. Unit USD.
2. **Usage Report (tokens)** — `GET /v1/organizations/usage_report/messages`
   - Query: `starting_at` = today (UTC, 00:00), `bucket_width=1d` (or `1h` and sum).
   - Sum `uncached_input_tokens + cache_creation_tokens + cached_input_tokens + output_tokens` for today → `tokens`. (Decide today vs MTD; PRD wants today + month — provide both `tokensToday` and `tokensMonth` if cheap, else today.)
3. **Rate Limits** — `GET /v1/organizations/rate_limits`
   - Render a compact summary (e.g. requests/min or tokens/min for the primary model) → `rateLimit`.
4. `balance` → `available: false` (Anthropic is post-paid, no balance).
- **Pagination**: these endpoints may paginate (`has_more` / `next_page`). Follow pages until exhausted before summing.
- **Latency note**: usage/cost data lags ~5 min; this is expected, not an error.

### 4.2 DeepSeek — `providers/deepseek.js`
- `GET https://api.deepseek.com/user/balance`
- Header: `Authorization: Bearer <DEEPSEEK_API_KEY>`
- Response: `{ is_available, balance_infos: [{ currency, total_balance, granted_balance, topped_up_balance }] }`
- Map: `balance` = `total_balance` of the CNY entry (unit CNY/¥). Apply low-balance threshold flag.
- `spendToday/spendMonth/tokens/rateLimit` → `available: false` (no public endpoints).

### 4.3 OpenRouter — `providers/openrouter.js`
**Auth:** `Authorization: Bearer <OPENROUTER_API_KEY>` for both calls.
1. `GET https://openrouter.ai/api/v1/credits` → `{ data: { total_credits, total_usage } }`
   - `balance` = `total_credits - total_usage` (unit USD). Apply low-balance flag.
   - `spendMonth`/`spendToday`: API gives **lifetime** `total_usage` only. For v1, set `spendMonth.available = false` with a note, OR (preferred, see Phase 5) compute a daily delta from a locally persisted snapshot. v1 minimum: show lifetime usage as a separate `usageLifetime` field or mark spend N/A.
2. `GET https://openrouter.ai/api/v1/key` → key info incl. `limit`, `usage`, `limit_remaining`, `rate_limit`.
   - `rateLimit` = `rate_limit` summary; if a per-key credit `limit_remaining` exists, prefer it for `balance`.
- `tokens` → `available: false`.

### 4.4 `lib/http.js`
- `fetchJson(url, { headers, timeoutMs = 8000 })` using `AbortController`.
- On non-2xx: throw `Error('<status> <short body>')`.
- Adapters catch their own errors and return `status: 'error', error: <message>` so one provider failing never throws out of the whole run.

---

## 5. Fetcher entry — `fetcher/index.js`

- Load config (Phase 3).
- For each provider: if key missing → push `{status:'not_configured'}`; else call adapter inside try/catch.
- Run the three adapters **concurrently** (`Promise.allSettled`).
- Print a single JSON object to stdout:
```json
{ "generatedAt": "2026-06-06T12:00:00Z", "providers": [ {…}, {…}, {…} ] }
```
- Exit 0 always (even on partial failure) so the widget always gets parseable JSON.
- **(Optional, recommended) daily-delta persistence**: write each run's raw spend/usage snapshot to `~/.config/api-usage-monitor/snapshots.json`. On next run, compute today/MTD deltas for OpenRouter lifetime usage. Keep it small (prune > 35 days). This unblocks OQ1 in the PRD.

---

## 6. Übersicht widget — `widget/api-usage.jsx`

Übersicht widget contract (CommonJS exports):
```js
export const command = "/usr/local/bin/node /ABS/PATH/API-usage-monitor/fetcher/index.js";
// Use the absolute node path (which node) and absolute repo path. Document this in README.
export const refreshFrequency = 300000; // 5 minutes, in ms

export const render = ({ output }) => { /* parse output JSON, render cards */ };
export const className = `top: 40px; right: 40px;`; // position on desktop
```
Requirements:
- Parse `output`; if parse fails or empty, render a loading/error shell.
- Render 3 cards per the PRD design (header + status dot, metric rows, `N/A` greyed, footer "updated HH:MM" from `generatedAt` in local time).
- Tabular/monospace numbers; dark semi-transparent card background; per-provider accent color.
- Per-card status: `ok` (green dot), `error` (red dot + message), `not_configured` (grey dot + "set key in .env").
- Apply low-balance warning color when the adapter flags it.
- **No network calls in the widget** — display only.

### `scripts/install.sh`
- Symlink (or copy) `widget/api-usage.jsx` into `~/Library/Application Support/Übersicht/widgets/`.
- Echo reminder to set the absolute node path and repo path in the widget `command`, and to create `~/.config/api-usage-monitor/.env` (chmod 600) from `.env.example`.

---

## 7. Build phases & verification (do in order)

| Phase | Deliverable | Verification (must pass) |
|------|-------------|--------------------------|
| **P1** | Repo scaffold: structure, `.gitignore`, `.env.example`, `config.js` | `node -e` loads config from a test `.env`; `git status` shows `.env` ignored |
| **P2** | `lib/http.js` + DeepSeek adapter | Run fetcher with only DeepSeek key → prints valid JSON with real balance; wrong key → card `status:error`, others unaffected |
| **P3** | OpenRouter adapter (`/credits` + `/key`) | Fetcher prints OpenRouter balance + rate limit; spend handled per Phase 5 decision |
| **P4** | Anthropic adapter (cost + usage + rate limits, with pagination) | Fetcher prints Anthropic today + MTD spend and tokens using an Admin key; verify numbers against the Claude Console |
| **P5** | `index.js` concurrent run + always-valid JSON (+ optional snapshots) | Kill one provider's network / bad key → JSON still valid, other two `ok`, exit 0 |
| **P6** | Widget `.jsx` + `install.sh` + `README.md` | Widget appears on desktop, shows 3 cards, refreshes every 5 min, `N/A` renders for unavailable metrics, timestamp updates |
| **P7** | End-to-end QA | Observe ≥2 refresh cycles 5 min apart; induce a provider error and confirm isolation; grep repo for any literal key (must find none) |

### Final acceptance checklist
- [ ] 3 cards on the desktop (not menu bar), refreshing every 5 minutes.
- [ ] Each card shows all API-supported metrics; unsupported show `N/A`.
- [ ] Anthropic shows today + MTD spend and tokens (Admin key).
- [ ] DeepSeek shows balance (¥); OpenRouter shows balance + rate limit ($).
- [ ] One provider failing does not blank the others (per-card error state).
- [ ] No API keys in repo/source/logs; `.env` is gitignored and chmod 600.
- [ ] "Updated HH:MM" timestamp present and advancing.

---

## 8. API reference (verified)

| Provider | Endpoint | Auth header | Key fields |
|----------|----------|-------------|-----------|
| Anthropic Cost | `GET https://api.anthropic.com/v1/organizations/cost_report` | `x-api-key: sk-ant-admin…` + `anthropic-version: 2023-06-01` | daily cost buckets by workspace/model |
| Anthropic Usage | `GET https://api.anthropic.com/v1/organizations/usage_report/messages` | same | token buckets (uncached/cached/cache-creation/output), `bucket_width` 1m/1h/1d |
| Anthropic Rate Limits | `GET https://api.anthropic.com/v1/organizations/rate_limits` | same | per-model rate limit config |
| DeepSeek Balance | `GET https://api.deepseek.com/user/balance` | `Authorization: Bearer …` | `balance_infos[].{currency,total_balance,granted_balance,topped_up_balance}` |
| OpenRouter Credits | `GET https://openrouter.ai/api/v1/credits` | `Authorization: Bearer …` | `data.{total_credits,total_usage}` |
| OpenRouter Key | `GET https://openrouter.ai/api/v1/key` | `Authorization: Bearer …` | `usage`, `limit`, `limit_remaining`, `rate_limit` |

**Constraints to respect:** Anthropic usage/cost data has ~5-min latency and recommends ≤1 poll/min (our 5-min cadence is safe). Anthropic admin endpoints require an Admin API key created by an org admin. DeepSeek balance currency is typically CNY. OpenRouter `/credits` is lifetime totals, not period-bucketed.

---

## 9. Notes / gotchas for the implementer
- **Übersicht shell is non-interactive** → it will NOT read `~/.zshrc`. The fetcher must load keys from the config file itself (Phase 3), and the widget `command` must use an **absolute** node path (`which node`) and **absolute** script path.
- Always print valid JSON and exit 0, even on failure — a non-zero exit or stderr noise will make the widget render blank.
- Keep the fetcher dependency-free if possible (Node 18+ `fetch`). If you add deps, add `node_modules/` to `.gitignore` (already there) and document `npm install` in README.
- Day boundaries are UTC on Anthropic; document this so "today" discrepancies near midnight are expected.
