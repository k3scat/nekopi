import type { Overview, OverviewRow, Request, SessionDetail, SessionSummary, Tally, Totals } from "../../src/dashboard/sessions";

export type { Overview, OverviewRow, Request, SessionDetail, SessionSummary, Tally, Totals };

/** A session that wrote in the last two minutes is treated as running. */
export const LIVE_WINDOW_MS = 120_000;

export function cacheHit(value: Tally): number | undefined {
  const prompt = value.input + value.cacheRead + value.cacheWrite;
  return prompt > 0 ? value.cacheRead / prompt : undefined;
}

export function rate(output: number, durationMs: number): number | undefined {
  return durationMs > 0 ? output / (durationMs / 1000) : undefined;
}

export function promptTokens(value: Tally): number {
  return value.input + value.cacheRead + value.cacheWrite;
}

export function allTokens(value: Tally): number {
  return promptTokens(value) + value.output;
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en-US");

export function count(value: number): string {
  return value < 10_000 ? whole.format(Math.round(value)) : compact.format(value);
}

export function money(value: number): string {
  if (value === 0) return "$0";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return value < 100 ? `$${value.toFixed(2)}` : `$${whole.format(Math.round(value))}`;
}

export function percent(value: number | undefined): string {
  return value === undefined ? "–" : `${(value * 100).toFixed(value > 0.995 && value < 1 ? 1 : 0)}%`;
}

export function perSecond(value: number | undefined): string {
  return value === undefined ? "–" : `${value < 10 ? value.toFixed(1) : Math.round(value)}/s`;
}

export function duration(ms: number | undefined): string {
  if (ms === undefined) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${(ms / 1000).toFixed(seconds < 10 ? 1 : 0)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function dayLabel(at: number, now = Date.now()): string {
  const day = new Date(at), today = new Date(now);
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(today) - start(day)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short",
    ...(day.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

export function shortModel(model: string): string {
  const slash = model.indexOf("/");
  return slash === -1 ? model : model.slice(slash + 1);
}

export function errorCount(totals: Totals): number {
  return totals.toolErrors + totals.requestErrors;
}
