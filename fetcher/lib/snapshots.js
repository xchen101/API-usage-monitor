'use strict';

const fs = require('fs');
const path = require('path');

const RETAIN_DAYS = 35;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Local snapshot persistence used to derive today/MTD spend deltas for
 * providers (currently OpenRouter) that only expose LIFETIME usage totals.
 *
 * File: ~/.config/api-usage-monitor/snapshots.json
 * Shape: { openrouter: [ { ts: ISO8601, usage: number }, ... ] }
 *
 * All functions are defensive: a missing/corrupt file is treated as empty, and
 * write failures are swallowed (deltas simply won't persist) so the fetcher
 * never crashes on snapshot I/O.
 */

function loadSnapshots(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

function saveSnapshots(filePath, obj) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(obj), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** UTC start-of-today and start-of-month in epoch ms. */
function boundaries(now) {
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const monthMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  return { todayMs, monthMs };
}

/**
 * Given prior snapshots and the current lifetime usage, compute the spend since
 * a period boundary. Baseline = the latest snapshot strictly before `boundaryMs`.
 * Returns null when no pre-boundary baseline exists yet (e.g. first day of use)
 * or when the delta would be negative (lifetime counter reset / anomaly).
 */
function deltaSince(snaps, currentUsage, boundaryMs) {
  if (currentUsage == null) return null;
  let baseline = null;
  for (const s of snaps) {
    const t = Date.parse(s.ts);
    if (!Number.isFinite(t) || s.usage == null) continue;
    if (t < boundaryMs && (baseline == null || t > baseline.t)) {
      baseline = { t, usage: s.usage };
    }
  }
  if (baseline == null) return null;
  const delta = currentUsage - baseline.usage;
  if (!Number.isFinite(delta) || delta < 0) return null;
  return round2(delta);
}

/**
 * Record the current OpenRouter lifetime usage and return today/MTD deltas.
 *
 * @returns {{ today: number|null, month: number|null }}
 */
function updateOpenRouterSnapshot({ filePath, usage, now }) {
  const store = loadSnapshots(filePath);
  const snaps = Array.isArray(store.openrouter) ? store.openrouter : [];
  const { todayMs, monthMs } = boundaries(now);

  // Compute deltas from PRIOR snapshots (before adding the current point).
  const today = deltaSince(snaps, usage, todayMs);
  const month = deltaSince(snaps, usage, monthMs);

  if (usage != null) {
    snaps.push({ ts: now.toISOString(), usage });
  }

  // Prune anything older than the retention window.
  const cutoff = now.getTime() - RETAIN_DAYS * MS_PER_DAY;
  store.openrouter = snaps.filter((s) => {
    const t = Date.parse(s.ts);
    return Number.isFinite(t) && t >= cutoff;
  });

  saveSnapshots(filePath, store);
  return { today, month };
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = {
  loadSnapshots,
  saveSnapshots,
  deltaSince,
  updateOpenRouterSnapshot,
  RETAIN_DAYS,
};
