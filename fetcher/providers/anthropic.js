'use strict';

const { fetchJson } = require('../lib/http');
const { metric, na, info, buildResult } = require('../lib/metrics');

const BASE = 'https://api.anthropic.com';
const VERSION = '2023-06-01';
const PAGE_CAP = 50; // safety cap on pagination loops

/**
 * Anthropic adapter (Admin API). Requires an ADMIN key (sk-ant-admin...).
 *
 *   Cost Report   GET /v1/organizations/cost_report          → today + MTD spend (USD)
 *   Usage Report  GET /v1/organizations/usage_report/messages → today + MTD tokens
 *   Rate Limits   GET /v1/organizations/rate_limits           → compact summary
 *
 * Day boundaries are UTC (Anthropic's bucket boundary). `balance` is always N/A
 * because Anthropic is post-paid.
 *
 * Resilience: cost + usage are the "core" metrics. Rate limits is best-effort —
 * if only it fails, the card stays `ok` with rateLimit = N/A. The card is only
 * `error` if BOTH core calls fail.
 */
async function fetchAnthropic(key, ctx = {}) {
  const id = 'anthropic';
  const name = 'Anthropic';
  const headers = {
    'x-api-key': key,
    'anthropic-version': VERSION,
    Accept: 'application/json',
  };
  const timeoutMs = ctx.timeoutMs || 8000;
  const now = ctx.now instanceof Date ? ctx.now : new Date();
  const monthStart = utcMonthStartIso(now);
  const todayStr = utcDayStr(now);

  const costUrl = buildUrl(`${BASE}/v1/organizations/cost_report`, {
    starting_at: monthStart,
    bucket_width: '1d',
    limit: 31,
  });
  const usageUrl = buildUrl(`${BASE}/v1/organizations/usage_report/messages`, {
    starting_at: monthStart,
    bucket_width: '1d',
    limit: 31,
  });

  const [costRes, usageRes, rateRes] = await Promise.allSettled([
    fetchAllPages(costUrl, headers, timeoutMs),
    fetchAllPages(usageUrl, headers, timeoutMs),
    fetchJson(`${BASE}/v1/organizations/rate_limits`, { headers, timeoutMs }),
  ]);

  const warnings = [];

  // ---- Cost ----
  let spendToday = na('USD');
  let spendMonth = na('USD');
  if (costRes.status === 'fulfilled') {
    const buckets = costRes.value;
    let monthSum = 0;
    let todaySum = 0;
    for (const bucket of buckets) {
      const amt = sumBucketCost(bucket);
      monthSum += amt;
      if (bucketDayStr(bucket) === todayStr) todaySum += amt;
    }
    spendMonth = metric(round2(monthSum), 'USD');
    spendToday = metric(round2(todaySum), 'USD');
  } else {
    warnings.push(`cost: ${short(costRes.reason)}`);
  }

  // ---- Tokens ----
  let tokensToday = na('tok');
  let tokensMonth = na('tok');
  if (usageRes.status === 'fulfilled') {
    const buckets = usageRes.value;
    let monthTok = 0;
    let todayTok = 0;
    for (const bucket of buckets) {
      const tok = sumBucketTokens(bucket);
      monthTok += tok;
      if (bucketDayStr(bucket) === todayStr) todayTok += tok;
    }
    tokensMonth = metric(monthTok, 'tok');
    tokensToday = metric(todayTok, 'tok');
  } else {
    warnings.push(`usage: ${short(usageRes.reason)}`);
  }

  // ---- Rate limits (best-effort) ----
  let rateLimit = na();
  if (rateRes.status === 'fulfilled') {
    const summary = summarizeRateLimits(rateRes.value);
    rateLimit = summary ? info(summary) : na();
  } else {
    warnings.push(`rate_limits: ${short(rateRes.reason)}`);
  }

  // Card is error only if BOTH core calls failed.
  const coreFailed = costRes.status === 'rejected' && usageRes.status === 'rejected';
  const status = coreFailed ? 'error' : 'ok';
  const error = coreFailed ? short(costRes.reason) : null;

  return buildResult(id, name, {
    status,
    error,
    metrics: {
      spendToday,
      spendMonth,
      balance: na('USD'), // post-paid, no balance
      tokensToday,
      tokensMonth,
      rateLimit,
    },
    extra: { detail: { warnings } },
  });
}

// ── Pagination ───────────────────────────────────────────────
// These endpoints return { data: [...buckets], has_more, next_page }.
async function fetchAllPages(url, headers, timeoutMs) {
  const buckets = [];
  let page = null;
  for (let i = 0; i < PAGE_CAP; i++) {
    const u = new URL(url);
    if (page) u.searchParams.set('page', page);
    const data = await fetchJson(u.toString(), { headers, timeoutMs });
    if (Array.isArray(data.data)) buckets.push(...data.data);
    if (data.has_more && data.next_page) {
      page = data.next_page;
    } else {
      break;
    }
  }
  return buckets;
}

// ── Cost summing ─────────────────────────────────────────────
function sumBucketCost(bucket) {
  const results = (bucket && Array.isArray(bucket.results) && bucket.results) || [];
  let sum = 0;
  for (const r of results) {
    if (!r) continue;
    // Cost results carry `amount` (decimal string) and `currency`.
    if (r.currency && String(r.currency).toUpperCase() !== 'USD') continue;
    const amt = toNum(r.amount);
    if (amt != null) sum += amt;
  }
  return sum;
}

// ── Token summing ────────────────────────────────────────────
function sumBucketTokens(bucket) {
  const results = (bucket && Array.isArray(bucket.results) && bucket.results) || [];
  let sum = 0;
  for (const r of results) {
    if (!r) continue;
    sum += sumTokenFields(r);
  }
  return sum;
}

function sumTokenFields(r) {
  const input =
    firstNum(r.uncached_input_tokens, r.input_tokens) ?? 0;
  const cacheCreate =
    firstNum(r.cache_creation_input_tokens, r.cache_creation_tokens) ??
    sumIfObject(r.cache_creation) ??
    0;
  const cacheRead =
    firstNum(r.cache_read_input_tokens, r.cached_input_tokens, r.cache_read_tokens) ?? 0;
  const output = firstNum(r.output_tokens) ?? 0;
  return input + cacheCreate + cacheRead + output;
}

// ── Rate-limit summary ───────────────────────────────────────
// Real shape (verified): { data: [ { type, group_type, models, limits } ] }
// where group_type is 'model_group' | 'batch' | 'web_search', and `limits` is
// an array of { type, value } entries (requests_per_minute,
// input_tokens_per_minute_cache_aware, output_tokens_per_minute, ...).
function summarizeRateLimits(payload) {
  const list =
    (payload && Array.isArray(payload.data) && payload.data) ||
    (Array.isArray(payload) ? payload : null);
  if (!list || !list.length) return null;

  // Prefer a per-model group; among those prefer the one covering the primary
  // (Opus) models, else the first model_group, else just the first entry.
  const modelGroups = list.filter((e) => e && e.group_type === 'model_group');
  const pick =
    modelGroups.find(
      (e) => Array.isArray(e.models) && e.models.some((m) => /opus/i.test(m))
    ) ||
    modelGroups[0] ||
    list[0];
  if (!pick) return null;

  const limits = Array.isArray(pick.limits) ? pick.limits : [];
  const limitByType = (types) => {
    for (const t of types) {
      const hit = limits.find((l) => l && l.type === t && toNum(l.value) != null);
      if (hit) return toNum(hit.value);
    }
    return null;
  };

  const rpm = limitByType(['requests_per_minute']);
  const itpm = limitByType([
    'input_tokens_per_minute_cache_aware',
    'input_tokens_per_minute',
    'tokens_per_minute',
  ]);
  const otpm = limitByType(['output_tokens_per_minute']);

  const parts = [];
  if (rpm != null) parts.push(`${compact(rpm)} rpm`);
  if (itpm != null) parts.push(`${compact(itpm)} tpm`);
  else if (otpm != null) parts.push(`${compact(otpm)} otpm`);
  return parts.length ? parts.join(' · ') : null;
}

// ── Date helpers (UTC) ───────────────────────────────────────
function utcMonthStartIso(now) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0)
  ).toISOString();
}
function utcDayStr(date) {
  return date.toISOString().slice(0, 10); // YYYY-MM-DD
}
function bucketDayStr(bucket) {
  const s = bucket && (bucket.starting_at || bucket.start_time || bucket.bucket_start);
  return typeof s === 'string' ? s.slice(0, 10) : null;
}

// ── small utils ──────────────────────────────────────────────
function buildUrl(base, params) {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  }
  return u.toString();
}
function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function firstNum(...vals) {
  for (const v of vals) {
    const n = toNum(v);
    if (n != null) return n;
  }
  return null;
}
function sumIfObject(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    let s = 0;
    for (const val of Object.values(v)) {
      const n = toNum(val);
      if (n != null) s += n;
    }
    return s;
  }
  return null;
}
function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
function compact(n) {
  if (n >= 1_000_000) return `${round2(n / 1_000_000)}M`;
  if (n >= 1_000) return `${round2(n / 1_000)}k`;
  return String(n);
}
function short(err) {
  return err && err.message ? err.message : String(err);
}

module.exports = { fetchAnthropic, sumTokenFields, sumBucketCost };
