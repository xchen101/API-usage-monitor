'use strict';

const { fetchJson } = require('../lib/http');
const { metric, na, buildResult } = require('../lib/metrics');

const BASE = 'https://api.deepseek.com';

/**
 * DeepSeek adapter — balance only.
 *
 * GET /user/balance →
 *   { is_available, balance_infos: [{ currency, total_balance,
 *                                     granted_balance, topped_up_balance }] }
 *
 * Only `balance` is supported; spend/tokens/rate-limit have no public endpoint
 * and render as N/A.
 */
async function fetchDeepSeek(key, ctx = {}) {
  const id = 'deepseek';
  const name = 'DeepSeek';
  try {
    const data = await fetchJson(`${BASE}/user/balance`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      timeoutMs: ctx.timeoutMs || 8000,
    });

    const infos = Array.isArray(data && data.balance_infos) ? data.balance_infos : [];
    // Prefer CNY, then USD, then whatever the first entry is.
    const pick =
      infos.find((b) => b && b.currency === 'CNY') ||
      infos.find((b) => b && b.currency === 'USD') ||
      infos[0] ||
      null;

    if (!pick) {
      return buildResult(id, name, {
        status: 'error',
        error: 'no balance_infos in response',
      });
    }

    const currency = pick.currency || 'CNY';
    const total = toNum(pick.total_balance);

    const lowThreshold = ctx.thresholds && ctx.thresholds.deepseekLowBalanceCny;
    const low =
      currency === 'CNY' &&
      lowThreshold != null &&
      total != null &&
      total < lowThreshold;

    const balanceMetric = metric(total, currency);
    if (low) balanceMetric.warn = true;

    return buildResult(id, name, {
      status: 'ok',
      metrics: {
        balance: balanceMetric,
        // spend / tokens / rate-limit: no DeepSeek endpoint.
        spendToday: na(currency),
        spendMonth: na(currency),
        tokensToday: na('tok'),
        tokensMonth: na('tok'),
        rateLimit: na(),
      },
      extra: {
        detail: {
          isAvailable: data.is_available !== false,
          granted: toNum(pick.granted_balance),
          toppedUp: toNum(pick.topped_up_balance),
        },
      },
    });
  } catch (err) {
    return buildResult(id, name, { status: 'error', error: short(err) });
  }
}

function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function short(err) {
  return err && err.message ? err.message : String(err);
}

module.exports = { fetchDeepSeek };
