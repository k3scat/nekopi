"use client";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { count } from "./lib";

export interface Series<T> { label: string; color: string; value: (item: T) => number }

export type Strip<T> =
  | { kind: "stack"; label: string; height: number; series: Series<T>[]; format?: (value: number) => string }
  | { kind: "bars"; label: string; height: number; series: Series<T>; format?: (value: number) => string }
  | { kind: "dots"; label: string; height: number; series: Series<T>; format?: (value: number) => string }
  | { kind: "ticks"; label: string; height: number; marks: (item: T) => Array<{ error?: boolean }> };

interface Props<T> {
  items: readonly T[];
  strips: Strip<T>[];
  tooltip: (item: T, index: number) => ReactNode;
  /** Axis caption under the last strip, such as "Request" or "Day". */
  axis: (item: T, index: number) => string;
  label: string;
}

const LEFT = 52, RIGHT = 8, GAP = 16, LABEL = 26;
const TICK = "fill-muted-foreground text-[11px] tabular-nums";

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find(multiple => multiple * power >= value)!;
  return step * power;
}

/** Bars grow from the baseline with a 4px rounded data end, square at the base. */
function barPath(x: number, y: number, width: number, height: number, rounded: boolean): string {
  if (height <= 0) return "";
  const r = rounded ? Math.min(4, width / 2, height) : 0;
  return `M${x},${y + height}V${y + r}${r ? `Q${x},${y} ${x + r},${y}` : ""}H${x + width - r}${r ? `Q${x + width},${y} ${x + width},${y + r}` : ""}V${y + height}Z`;
}

export function Strips<T>({ items, strips, tooltip, axis, label }: Props<T>) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    setWidth(Math.floor(element.clientWidth));
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const plot = Math.max(0, width - LEFT - RIGHT);
  const band = items.length ? plot / items.length : 0;
  const bar = Math.min(24, Math.max(1, band >= 6 ? band - 2 : band));
  const offset = (band - bar) / 2;

  const layout = useMemo(() => {
    let y = 0;
    return strips.map(strip => {
      const top = y + LABEL;
      y = top + strip.height + GAP;
      let max = 1;
      if (strip.kind === "stack") max = niceMax(Math.max(0, ...items.map(item => strip.series.reduce((sum, s) => sum + s.value(item), 0))));
      else if (strip.kind !== "ticks") max = niceMax(Math.max(0, ...items.map(item => strip.series.value(item))));
      else max = Math.max(1, ...items.map(item => strip.marks(item).length));
      return { strip, top, max };
    });
  }, [strips, items]);
  const height = layout.length ? layout.at(-1)!.top + layout.at(-1)!.strip.height + 22 : 0;

  const pick = (clientX: number) => {
    const rect = box.current!.getBoundingClientRect();
    const index = Math.floor((clientX - rect.left - LEFT) / band);
    setActive(index >= 0 && index < items.length ? index : undefined);
  };
  const keys = (event: KeyboardEvent) => {
    if (!items.length) return;
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (event.key === "End") setActive(items.length - 1);
    else if (event.key === "Home") setActive(0);
    else if (step) setActive(current => Math.min(items.length - 1, Math.max(0, (current ?? (step > 0 ? -1 : items.length)) + step)));
    else return;
    event.preventDefault();
  };

  const tipLeft = active === undefined ? 0 : LEFT + band * (active + 0.5);
  const flip = tipLeft > width * 0.6;

  return (
    <div className="relative" ref={box}>
      {width > 0 && (
        <svg className="block overflow-visible rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" width={width} height={height} role="img" aria-label={`${label}. Use the arrow keys to read each column.`}
          tabIndex={0} onKeyDown={keys} onBlur={() => setActive(undefined)}
          onPointerMove={event => pick(event.clientX)} onPointerDown={event => pick(event.clientX)} onPointerLeave={() => setActive(undefined)}>
          {layout.map(({ strip, top, max }) => {
            const scale = (value: number) => (value / max) * strip.height;
            const format = "format" in strip && strip.format ? strip.format : count;
            return (
              <g key={strip.label}>
                <text className="fill-foreground text-xs font-medium" x={0} y={top - 10}>{strip.label}</text>
                {strip.kind !== "ticks" && (
                  <>
                    <line className="stroke-border" strokeDasharray="3 3" x1={LEFT} x2={LEFT + plot} y1={top} y2={top} />
                    <text className={TICK} x={LEFT - 6} y={top + 4} textAnchor="end">{format(max)}</text>
                    <text className={TICK} x={LEFT - 6} y={top + strip.height} textAnchor="end">0</text>
                  </>
                )}
                <line className="stroke-border" x1={LEFT} x2={LEFT + plot} y1={top + strip.height} y2={top + strip.height} />
                {items.map((item, index) => {
                  const x = LEFT + index * band + offset;
                  if (strip.kind === "stack") {
                    let base = top + strip.height;
                    const parts = strip.series.map(s => scale(s.value(item)));
                    const last = parts.findLastIndex(part => part > 0);
                    return (
                      <g key={index}>
                        {parts.map((part, at) => {
                          if (part <= 0) return null;
                          // A 2px surface gap separates stacked segments when there is room for it.
                          const gap = at > 0 && part > 3 ? 2 : 0;
                          base -= part;
                          return <path key={at} d={barPath(x, base, bar, part - gap, at === last)} style={{ fill: strip.series[at]!.color }} />;
                        })}
                      </g>
                    );
                  }
                  if (strip.kind === "bars") {
                    const value = scale(strip.series.value(item));
                    return <path key={index} d={barPath(x, top + strip.height - value, bar, value, true)} style={{ fill: strip.series.color }} />;
                  }
                  if (strip.kind === "dots") {
                    const raw = strip.series.value(item);
                    if (!raw) return null;
                    return <circle key={index} className="stroke-card stroke-2" cx={x + bar / 2} cy={top + strip.height - scale(raw)} r={Math.min(4, Math.max(2, bar / 2))} style={{ fill: strip.series.color }} />;
                  }
                  const marks = strip.marks(item);
                  const size = Math.max(2, Math.min(6, strip.height / Math.max(1, Math.min(strip.height / 3, layout.find(entry => entry.strip === strip)!.max))));
                  return (
                    <g key={index}>
                      {marks.map((mark, at) => (
                        <rect key={at} className={mark.error ? "fill-destructive" : "fill-muted-foreground/50"} x={x} width={bar}
                          y={top + strip.height - (at + 1) * size} height={Math.max(1, size - 1)} />
                      ))}
                    </g>
                  );
                })}
              </g>
            );
          })}
          {active !== undefined && (
            <rect className="pointer-events-none fill-foreground/5" x={LEFT + active * band} width={Math.max(1, band)} y={0} height={height - 18} />
          )}
          {items.length > 0 && (
            <>
              <text className={TICK} x={LEFT} y={height - 4}>{axis(items[0]!, 0)}</text>
              <text className={TICK} x={LEFT + plot} y={height - 4} textAnchor="end">{axis(items.at(-1)!, items.length - 1)}</text>
            </>
          )}
        </svg>
      )}
      {active !== undefined && items[active] !== undefined && (
        <div className="pointer-events-none absolute top-6 z-10 grid min-w-48 max-w-72 gap-1.5 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-xl" role="status" style={{ left: tipLeft, transform: flip ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}>
          {tooltip(items[active]!, active)}
        </div>
      )}
    </div>
  );
}

export function Legend({ items }: { items: Array<{ label: string; color: string }> }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map(item => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: item.color }} aria-hidden />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

export function TipRow({ color, label, value }: { color?: string; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className={cn("size-2.5 shrink-0 rounded-[2px]", !color && "invisible")} style={{ background: color }} aria-hidden />
      <span className="text-muted-foreground">{label}</span>
      <span className="ml-auto pl-3 font-mono font-medium tabular-nums text-foreground">{value}</span>
    </div>
  );
}
