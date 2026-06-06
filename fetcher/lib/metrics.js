'use strict';

/**
 * Helpers for the normalized provider-result contract documented in
 * IMPLEMENTATION_PLAN.md §4. Every adapter returns the same shape so the widget
 * can render uniformly and show `N/A` for anything unavailable.
 */

/** A metric that has a real value. */
function metric(value, unit) {
  return { value, unit: unit || null, available: value !== null && value !== undefined };
}

/** A metric the provider's API cannot supply → renders as `N/A`. */
function na(unit) {
  return { value: null, unit: unit || null, available: false };
}

/** A free-form (usually string) metric such as a rate-limit summary. */
function info(value) {
  return { value: value ?? null, available: value !== null && value !== undefined };
}

/**
 * Build a full normalized provider result. Callers pass a partial `metrics`
 * map; any of the canonical keys not provided default to `N/A` so the widget
 * always sees the same set of rows.
 */
function buildResult(id, name, { status = 'ok', error = null, metrics = {}, extra = {} } = {}) {
  const base = {
    spendToday: na('USD'),
    spendMonth: na('USD'),
    balance: na('USD'),
    tokensToday: na('tok'),
    tokensMonth: na('tok'),
    rateLimit: na(),
  };
  return {
    id,
    name,
    status,
    error,
    metrics: { ...base, ...metrics },
    ...extra,
  };
}

module.exports = { metric, na, info, buildResult };
