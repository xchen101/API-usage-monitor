#!/usr/bin/env node
'use strict';

/**
 * Fetcher CLI entry point.
 *
 * Loads config, runs the three provider adapters CONCURRENTLY, attaches
 * OpenRouter today/MTD deltas from local snapshots, and prints ONE JSON object
 * to stdout. It always exits 0 and always emits parseable JSON — a non-zero
 * exit or stderr noise would make the Übersicht widget render blank.
 *
 *   { "generatedAt": "<ISO>", "providers": [ {…anthropic}, {…deepseek}, {…openrouter} ] }
 */

const { loadConfig } = require('./config');
const { buildResult } = require('./lib/metrics');
const { updateOpenRouterSnapshot } = require('./lib/snapshots');
const { fetchAnthropic } = require('./providers/anthropic');
const { fetchDeepSeek } = require('./providers/deepseek');
const { fetchOpenRouter } = require('./providers/openrouter');

const PROVIDERS = [
  { id: 'anthropic', name: 'Anthropic', keyName: 'anthropicKey', fetch: fetchAnthropic },
  { id: 'deepseek', name: 'DeepSeek', keyName: 'deepseekKey', fetch: fetchDeepSeek },
  { id: 'openrouter', name: 'OpenRouter', keyName: 'openrouterKey', fetch: fetchOpenRouter },
];

async function main() {
  const cfg = loadConfig();
  const now = new Date();
  const ctx = { thresholds: cfg.thresholds, now, timeoutMs: 8000 };

  const settled = await Promise.allSettled(
    PROVIDERS.map(async (p) => {
      const key = cfg[p.keyName];
      if (!key) {
        return buildResult(p.id, p.name, { status: 'not_configured' });
      }
      // Adapters are designed to catch their own errors, but guard anyway so a
      // throw can never escape and break the JSON contract.
      try {
        return await p.fetch(key, ctx);
      } catch (err) {
        return buildResult(p.id, p.name, {
          status: 'error',
          error: err && err.message ? err.message : String(err),
        });
      }
    })
  );

  const providers = settled.map((s, i) => {
    if (s.status === 'fulfilled') return s.value;
    const p = PROVIDERS[i];
    return buildResult(p.id, p.name, {
      status: 'error',
      error: s.reason && s.reason.message ? s.reason.message : String(s.reason),
    });
  });

  // OpenRouter daily-delta: persist lifetime usage and fill spendToday/MTD.
  applyOpenRouterDeltas(providers, cfg, now);

  process.stdout.write(
    JSON.stringify({ generatedAt: now.toISOString(), providers })
  );
}

function applyOpenRouterDeltas(providers, cfg, now) {
  const or = providers.find((p) => p.id === 'openrouter');
  if (!or || or.status !== 'ok' || !or.detail) return;
  const usage = or.detail.usageLifetime;
  if (usage == null) return;

  let deltas;
  try {
    deltas = updateOpenRouterSnapshot({
      filePath: cfg.paths.snapshotPath,
      usage,
      now,
    });
  } catch {
    return; // snapshot I/O must never break the run
  }

  if (deltas.today != null) {
    or.metrics.spendToday = { value: deltas.today, unit: 'USD', available: true };
  }
  if (deltas.month != null) {
    or.metrics.spendMonth = { value: deltas.month, unit: 'USD', available: true };
  }
}

main().catch((err) => {
  // Last-resort guard: still emit valid JSON so the widget never blanks.
  const message = err && err.message ? err.message : String(err);
  process.stdout.write(
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      error: message,
      providers: PROVIDERS.map((p) =>
        buildResult(p.id, p.name, { status: 'error', error: 'fetcher crashed' })
      ),
    })
  );
  process.exit(0);
});
