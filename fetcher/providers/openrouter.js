'use strict';

const { fetchJson } = require('../lib/http');
const { metric, na, info, buildResult } = require('../lib/metrics');

const BASE = 'https://openrouter.ai/api/v1';

/**
 * OpenRouter adapter — balance + rate limit (+ lifetime usage for delta calc).
 *
 * GET /credits → { data: { total_credits, total_usage } }   (lifetime totals)
 * GET /key     → { data: { usage, limit, limit_remaining, rate_limit: {...} } }
 *
 * - balance: prefer per-key `limit_remaining` when set, else
 *   `total_credits - total_usage`.
 * - rateLimit: summarize `rate_limit` ({ requests, interval }).
 * - spend today/MTD: the API only exposes LIFETIME `total_usage`. We surface it
 *   in `detail.usageLifetime`; index.js computes today/MTD deltas from locally
 *   persisted snapshots and fills spendToday/spendMonth when a baseline exists.
 * - tokens: not aggregated by OpenRouter → N/A.
 */
async function fetchOpenRouter(key, ctx = {}) {
  const id = 'openrouter';
  const name = 'OpenRouter';
  const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
  const timeoutMs = ctx.timeoutMs || 8000;

  try {
    // Both calls are independent; run them together but tolerate /key failing
    // (credits is the important one for balance).
    const [creditsRes, keyRes] = await Promise.allSettled([
      fetchJson(`${BASE}/credits`, { headers, timeoutMs }),
      fetchJson(`${BASE}/key`, { headers, timeoutMs }),
    ]);

    if (creditsRes.status === 'rejected') {
      // If even credits failed, the whole card is an error.
      throw creditsRes.reason;
    }

    const credits = (creditsRes.value && creditsRes.value.data) || {};
    const totalCredits = toNum(credits.total_credits);
    const totalUsage = toNum(credits.total_usage);

    const keyData =
      keyRes.status === 'fulfilled' && keyRes.value && keyRes.value.data
        ? keyRes.value.data
        : null;
    const keyLimitRemaining = keyData ? toNum(keyData.limit_remaining) : null;

    // Balance: prefer per-key remaining credit, else credits - usage.
    let balanceValue = keyLimitRemaining;
    if (balanceValue == null && totalCredits != null && totalUsage != null) {
      balanceValue = round2(totalCredits - totalUsage);
    }

    const lowThreshold = ctx.thresholds && ctx.thresholds.openrouterLowBalanceUsd;
    const balanceMetric = metric(balanceValue, 'USD');
    if (lowThreshold != null && balanceValue != null && balanceValue < lowThreshold) {
      balanceMetric.warn = true;
    }

    // Rate limit summary, e.g. "20 req / 10s".
    const rateLimit = summarizeRateLimit(keyData && keyData.rate_limit);

    return buildResult(id, name, {
      status: 'ok',
      metrics: {
        balance: balanceMetric,
        // Filled in by index.js from snapshot deltas; N/A until a baseline exists.
        spendToday: na('USD'),
        spendMonth: na('USD'),
        tokensToday: na('tok'),
        tokensMonth: na('tok'),
        rateLimit: rateLimit ? info(rateLimit) : na(),
      },
      extra: {
        detail: {
          usageLifetime: totalUsage,
          totalCredits,
          keyLimit: keyData ? toNum(keyData.limit) : null,
          keyUsage: keyData ? toNum(keyData.usage) : null,
          keyLabel: keyData && keyData.label ? keyData.label : null,
          isFreeTier: keyData ? Boolean(keyData.is_free_tier) : null,
          keyError: keyRes.status === 'rejected' ? short(keyRes.reason) : null,
        },
      },
    });
  } catch (err) {
    return buildResult(id, name, { status: 'error', error: short(err) });
  }
}

function summarizeRateLimit(rl) {
  if (!rl || typeof rl !== 'object') return null;
  const requests = toNum(rl.requests);
  const interval = rl.interval;
  // OpenRouter uses a negative (or null) request count to mean "no limit".
  if (requests == null || requests < 0) return 'unlimited';
  if (interval) return `${requests} req / ${interval}`;
  return `${requests} req`;
}

function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function short(err) {
  return err && err.message ? err.message : String(err);
}

module.exports = { fetchOpenRouter };
