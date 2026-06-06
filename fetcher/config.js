'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_DIR = path.join(os.homedir(), '.config', 'api-usage-monitor');
const CONFIG_PATH = path.join(CONFIG_DIR, '.env');
const SNAPSHOT_PATH = path.join(CONFIG_DIR, 'snapshots.json');

/**
 * Parse a dotenv-style file into a plain object.
 * Supports `KEY=VALUE` lines, blank lines, and `#` comments.
 * Strips matching single/double quotes around values. ~no deps on purpose.
 */
function parseEnvFile(contents) {
  const out = {};
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load config from ~/.config/api-usage-monitor/.env, falling back to real
 * environment variables. A missing file is NOT fatal — providers without a
 * key simply report `not_configured`.
 *
 * Übersicht spawns a non-interactive shell that does not source ~/.zshrc, so
 * the file is the primary source of truth here; process.env is a convenience
 * fallback for local testing.
 */
function loadConfig() {
  let fileVars = {};
  try {
    const contents = fs.readFileSync(CONFIG_PATH, 'utf8');
    fileVars = parseEnvFile(contents);
  } catch (err) {
    // ENOENT (no file) is expected before setup; anything else we swallow too
    // so the fetcher never crashes on config load.
    fileVars = {};
  }

  // File takes precedence; fall back to process.env for each key.
  const get = (name) => {
    const v = fileVars[name] !== undefined ? fileVars[name] : process.env[name];
    if (v === undefined || v === null) return '';
    return String(v).trim();
  };

  const toNumberOrNull = (raw) => {
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };

  return {
    anthropicKey: get('ANTHROPIC_ADMIN_KEY'),
    deepseekKey: get('DEEPSEEK_API_KEY'),
    openrouterKey: get('OPENROUTER_API_KEY'),
    thresholds: {
      deepseekLowBalanceCny: toNumberOrNull(get('DEEPSEEK_LOW_BALANCE_CNY')),
      openrouterLowBalanceUsd: toNumberOrNull(get('OPENROUTER_LOW_BALANCE_USD')),
    },
    paths: {
      configDir: CONFIG_DIR,
      configPath: CONFIG_PATH,
      snapshotPath: SNAPSHOT_PATH,
    },
  };
}

module.exports = { loadConfig, parseEnvFile, CONFIG_PATH, SNAPSHOT_PATH };
