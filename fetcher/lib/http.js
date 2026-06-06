'use strict';

/**
 * Minimal fetch wrapper around the Node 18+ global `fetch`.
 *
 * - Enforces a per-call timeout via AbortController (default 8s).
 * - Parses JSON; tolerates empty bodies.
 * - On non-2xx, throws an Error with a compact `<status> <short body>` message
 *   so adapters can surface a readable error without leaking secrets.
 *
 * Adapters are expected to catch their own errors and translate them into a
 * `{ status: 'error', error }` result so a single provider failing never throws
 * out of the whole run.
 */
async function fetchJson(url, { headers = {}, timeoutMs = 8000, method = 'GET' } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    res = await fetch(url, { method, headers, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') {
      throw new Error(`timeout after ${timeoutMs}ms`);
    }
    // Network/DNS errors etc. — keep the message short.
    throw new Error(`network error: ${err && err.message ? err.message : String(err)}`);
  }
  clearTimeout(timer);

  const text = await res.text();

  if (!res.ok) {
    throw new Error(`${res.status} ${shortBody(text)}`.trim());
  }

  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`invalid JSON from ${safeHost(url)}`);
  }
}

/** Truncate a response body to a short, single-line snippet for error messages. */
function shortBody(text) {
  if (!text) return '';
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > 160 ? `${oneLine.slice(0, 157)}...` : oneLine;
}

/** Extract just the host from a URL for error context (never the full path/query). */
function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'remote';
  }
}

module.exports = { fetchJson };
