# AI API Usage Desktop Widget

A macOS **desktop widget** (rendered on the wallpaper layer via
[Übersicht](https://tracesof.net/uebersicht/) — *not* a menu-bar app) showing
at-a-glance API usage for **Anthropic**, **DeepSeek**, and **OpenRouter**.

Data is pulled directly from each provider's official API and refreshed every
**5 minutes**. See [`PRD.md`](./PRD.md) and
[`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) for the full spec.

```
┌───────────────────────────┐  spawns every 5 min   ┌────────────────────────┐
│ Übersicht widget (.jsx)   │ ─── node index.js ──▶ │ fetcher (Node CLI)     │
│  - renders 3 cards        │                       │  - loads ~/.config/.env │
│  - parses JSON from stdout│ ◀── JSON on stdout ─── │  - 3 provider adapters  │
│  - NO network / NO secrets│                       │  - prints one JSON blob │
└───────────────────────────┘                       └────────────────────────┘
```

## What each card shows

| Provider   | Spend (today / MTD) | Balance | Tokens (today / MTD) | Rate limit | Currency |
|------------|---------------------|---------|----------------------|------------|----------|
| Anthropic  | ✅ Cost Report       | N/A (post-paid) | ✅ Usage Report | ✅ | USD `$` |
| DeepSeek   | N/A                 | ✅ `/user/balance` | N/A | N/A | CNY `¥` |
| OpenRouter | ✅ (local daily delta)\* | ✅ `/credits` + `/key` | N/A | ✅ | USD `$` |

Unsupported metrics render **`N/A`** (greyed). A per-card status dot shows
🟢 ok / 🔴 error / ⚪ not-configured, plus an "updated HH:MM" footer.

\* OpenRouter only exposes **lifetime** usage. The fetcher persists snapshots to
`~/.config/api-usage-monitor/snapshots.json` and derives today/MTD spend as a
delta. Today/MTD show `N/A` until there's a baseline snapshot from before the
period boundary (i.e. after the widget has been running across a UTC midnight).

## Requirements

- macOS
- [Übersicht](https://tracesof.net/uebersicht/): `brew install --cask ubersicht`
  (launch it once so it creates `~/Library/Application Support/Übersicht/widgets`)
- **Node.js ≥ 18** (uses the built-in global `fetch` — the fetcher has **zero**
  npm dependencies)

## Setup

### 1. Configure your API keys (outside the repo)

```sh
mkdir -p ~/.config/api-usage-monitor
cp .env.example ~/.config/api-usage-monitor/.env
chmod 600 ~/.config/api-usage-monitor/.env
$EDITOR ~/.config/api-usage-monitor/.env     # paste your keys
```

Keys (any subset — missing ones just render "not configured"):

| Variable | Notes |
|----------|-------|
| `ANTHROPIC_ADMIN_KEY` | **Admin** key `sk-ant-admin…`, minted by an org admin in the Claude Console. A normal API key will NOT return usage/cost data. |
| `DEEPSEEK_API_KEY` | Standard key (Bearer). |
| `OPENROUTER_API_KEY` | Standard key `sk-or-…` (Bearer). |
| `DEEPSEEK_LOW_BALANCE_CNY` | *(optional)* highlight balance below this in a warning color. |
| `OPENROUTER_LOW_BALANCE_USD` | *(optional)* same, for OpenRouter. |

> 🔒 The real `.env` lives in `~/.config/`, **never** in this repo. `.gitignore`
> excludes `.env`/`*.env`, and the keys never appear in the widget JS or logs.

### 2. Verify the fetcher works

```sh
node fetcher/index.js | python3 -m json.tool
```

You should see one JSON object with a `providers` array. Cross-check the
Anthropic figures against the Claude Console (cost/usage data lags ~5 min, so
small discrepancies near "now" are expected — see *UTC day boundary* below).

### 3. Install the widget

```sh
scripts/install.sh
```

This copies the widget into Übersicht's folder and rewrites its `command` with
your machine's **absolute** `node` path and repo path — required because
Übersicht runs a non-interactive shell that doesn't load nvm or `~/.zshrc`.

Use `scripts/install.sh --symlink` if you prefer a symlink for live editing (the
absolute paths in `widget/api-usage.jsx` must then already be correct).

The widget should appear top-right within a few seconds. If not, open the
Übersicht menu → **Refresh All Widgets**.

## How it works

- **`fetcher/`** — a dependency-free Node CLI. `index.js` loads config, runs the
  three provider adapters concurrently (`Promise.allSettled`), attaches
  OpenRouter daily deltas, and prints **one JSON object** to stdout. It **always
  exits 0** and always emits valid JSON, even on partial failure — a non-zero
  exit or stderr noise would make the widget render blank.
  - `config.js` — parses `~/.config/api-usage-monitor/.env` (falls back to real
    env vars). A missing file is not fatal.
  - `lib/http.js` — `fetch` wrapper with an 8s timeout and compact error
    messages.
  - `lib/metrics.js` — the normalized result shape (`available:false` → `N/A`).
  - `lib/snapshots.js` — local snapshot persistence for OpenRouter deltas.
  - `providers/*.js` — one isolated adapter per provider. Each catches its own
    errors and returns `status:'error'` so one provider failing never blanks the
    others.
- **`widget/api-usage.jsx`** — the Übersicht render layer. Pure display: parses
  the JSON and draws 3 cards. No network, no secrets.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Widget blank / "Loading…" forever | Run `node fetcher/index.js` manually. Confirm it prints JSON and exits 0. Check the `command` path in the installed `.jsx` uses an **absolute** node path. |
| Anthropic card shows error | Confirm the key is an **Admin** key (`sk-ant-admin…`) and your account has access to the Usage & Cost Admin API. |
| All cards "not configured" | The fetcher can't find keys — check `~/.config/api-usage-monitor/.env` exists and contains the variables (not the repo's `.env.example`). |
| OpenRouter spend shows N/A | Expected until a snapshot exists from before the period boundary. It fills in after the widget runs across a UTC midnight. |
| Wrong node found | Übersicht has no nvm. `scripts/install.sh` bakes in `which node`; re-run it after a Node upgrade. |

### UTC day boundary

Anthropic's cost/usage buckets are **UTC** days. "Today" therefore means the
current UTC day; near local midnight the "today" figure may differ from what the
Console shows in your local timezone. This is expected (see PRD OQ5).

## Security

- Keys only in `~/.config/api-usage-monitor/.env` (`chmod 600`) — never in repo,
  widget JS, logs, or screenshots.
- `.gitignore` excludes `.env`, `*.env`, and `snapshots.json`.
- All calls go directly to provider APIs over HTTPS. No third-party telemetry.

## Project layout

```
fetcher/
  index.js            # CLI entry: config → adapters → JSON
  config.js           # loads ~/.config/api-usage-monitor/.env
  lib/{http,metrics,snapshots}.js
  providers/{anthropic,deepseek,openrouter}.js
widget/api-usage.jsx  # Übersicht widget (display only)
scripts/install.sh    # install into Übersicht + bake in absolute paths
.env.example          # config template (committed); real .env lives in ~/.config
```

## License

[MIT](./LICENSE) © 2026 Li
