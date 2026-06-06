// AI API Usage — Übersicht desktop widget.
//
// Pure display layer: it runs the fetcher CLI every 5 minutes and renders the
// JSON it prints. NO network calls happen here — all API work + secrets live in
// the fetcher (see ../fetcher/index.js).
//
// IMPORTANT (set by scripts/install.sh, or edit by hand):
//   - `command` must use an ABSOLUTE node path and an ABSOLUTE script path.
//     Übersicht runs a non-interactive shell that does NOT source ~/.zshrc, so
//     `node` is not on PATH and nvm is not loaded. Use `which node` output.

export const command =
  "/Users/xiaolichen/.nvm/versions/node/v24.4.1/bin/node /Users/xiaolichen/Development/API-usage-monitor/fetcher/index.js";

export const refreshFrequency = 300000; // 5 minutes, in ms

// Position on the desktop (top-right by default).
export const className = `
  top: 40px;
  right: 40px;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  z-index: 0;
`;

// ── Theme ────────────────────────────────────────────────────
const ACCENT = {
  anthropic: "#cc785c", // clay / warm
  deepseek: "#4d6bfe", // brand blue
  openrouter: "#8b8f9e", // neutral slate
};
const COLOR = {
  cardBg: "rgba(22, 22, 26, 0.82)",
  text: "#e8e8ea",
  label: "#9aa0aa",
  na: "#5b606b",
  warn: "#f5a623",
  ok: "#34c759",
  error: "#ff453a",
  idle: "#6b7280",
  mono: '"SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
};

const STATUS_DOT = {
  ok: COLOR.ok,
  error: COLOR.error,
  not_configured: COLOR.idle,
};

// ── Render ───────────────────────────────────────────────────
export const render = ({ output, error }) => {
  if (error) return shell(`widget error: ${String(error)}`);

  let data = null;
  try {
    data = output ? JSON.parse(output) : null;
  } catch (e) {
    data = null;
  }

  if (!data || !Array.isArray(data.providers)) {
    return shell("Loading… (first refresh can take a few seconds)");
  }

  const updated = formatTime(data.generatedAt);

  return (
    <div style={styles.stack}>
      {data.providers.map((p) => (
        <Card key={p.id} p={p} updated={updated} />
      ))}
    </div>
  );
};

// ── Components ───────────────────────────────────────────────
const Card = ({ p, updated }) => {
  const accent = ACCENT[p.id] || "#888";
  const dot = STATUS_DOT[p.status] || COLOR.idle;
  return (
    <div style={{ ...styles.card, borderLeft: `3px solid ${accent}` }}>
      <div style={styles.header}>
        <span style={{ ...styles.dot, background: dot }} />
        <span style={styles.name}>{p.name}</span>
      </div>

      {p.status === "not_configured" ? (
        <div style={styles.note}>set key in ~/.config/api-usage-monitor/.env</div>
      ) : p.status === "error" ? (
        <div style={styles.errText}>⚠ {clip(p.error, 60)}</div>
      ) : (
        <div style={styles.body}>
          {rows(p).map((r) => (
            <Row key={r.label} label={r.label} cell={r.cell} />
          ))}
        </div>
      )}

      <div style={styles.footer}>updated {updated}</div>
    </div>
  );
};

const Row = ({ label, cell }) => (
  <div style={styles.row}>
    <span style={styles.rowLabel}>{label}</span>
    <span
      style={{
        ...styles.rowValue,
        color: cell.na ? COLOR.na : cell.warn ? COLOR.warn : COLOR.text,
      }}
    >
      {cell.text}
    </span>
  </div>
);

// Build the 4 uniform rows for a card from its metrics.
function rows(p) {
  const m = p.metrics || {};
  return [
    { label: "Spend", cell: spendCell(m.spendToday, m.spendMonth) },
    { label: "Balance", cell: valueCell(m.balance) },
    { label: "Tokens", cell: tokensCell(m.tokensToday, m.tokensMonth) },
    { label: "Rate", cell: rateCell(m.rateLimit) },
  ];
}

// ── Cell builders → { text, na, warn } ───────────────────────
function spendCell(today, month) {
  const t = today && today.available ? money(today.value, today.unit) : null;
  const mo = month && month.available ? money(month.value, month.unit) : null;
  if (t == null && mo == null) return naCell();
  return {
    text: `${t == null ? "—" : t} / ${mo == null ? "—" : mo}`,
    na: false,
    warn: false,
  };
}

function valueCell(metric) {
  if (!metric || !metric.available) return naCell();
  return { text: money(metric.value, metric.unit), na: false, warn: !!metric.warn };
}

function tokensCell(today, month) {
  const t = today && today.available ? compactTokens(today.value) : null;
  const mo = month && month.available ? compactTokens(month.value) : null;
  if (t == null && mo == null) return naCell();
  return { text: `${t == null ? "—" : t} / ${mo == null ? "—" : mo}`, na: false, warn: false };
}

function rateCell(metric) {
  if (!metric || !metric.available) return naCell();
  return { text: String(metric.value), na: false, warn: false };
}

function naCell() {
  return { text: "N/A", na: true, warn: false };
}

// ── Formatting ───────────────────────────────────────────────
function money(value, unit) {
  if (value == null) return null;
  const sym = unit === "CNY" ? "¥" : unit === "USD" ? "$" : "";
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return `${sym}${n.toFixed(2)}`;
}

function compactTokens(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

function formatTime(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "—";
  }
}

function clip(s, n) {
  if (!s) return "error";
  const str = String(s);
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
}

// ── Loading / error shell ────────────────────────────────────
function shell(message) {
  return (
    <div style={styles.stack}>
      <div style={{ ...styles.card, borderLeft: "3px solid #555" }}>
        <div style={styles.header}>
          <span style={{ ...styles.dot, background: COLOR.idle }} />
          <span style={styles.name}>API Usage</span>
        </div>
        <div style={styles.note}>{message}</div>
      </div>
    </div>
  );
}

// ── Styles ───────────────────────────────────────────────────
const styles = {
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    width: "300px",
    color: COLOR.text,
  },
  card: {
    background: COLOR.cardBg,
    backdropFilter: "blur(8px)",
    WebkitBackdropFilter: "blur(8px)",
    borderRadius: "10px",
    padding: "12px 14px",
    boxShadow: "0 4px 18px rgba(0,0,0,0.35)",
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    marginBottom: "8px",
  },
  dot: {
    width: "9px",
    height: "9px",
    borderRadius: "50%",
    display: "inline-block",
    flexShrink: 0,
  },
  name: { fontSize: "13px", fontWeight: 600, letterSpacing: "0.2px" },
  body: { display: "flex", flexDirection: "column", gap: "5px" },
  row: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: "10px",
  },
  rowLabel: { fontSize: "11px", color: COLOR.label },
  rowValue: {
    fontSize: "12px",
    fontFamily: COLOR.mono,
    fontVariantNumeric: "tabular-nums",
    textAlign: "right",
  },
  footer: {
    marginTop: "9px",
    fontSize: "10px",
    color: COLOR.label,
    textAlign: "right",
    opacity: 0.8,
  },
  note: { fontSize: "11px", color: COLOR.label, lineHeight: 1.4 },
  errText: { fontSize: "11px", color: COLOR.error, lineHeight: 1.4 },
};
