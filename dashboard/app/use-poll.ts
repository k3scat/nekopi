"use client";
import { useEffect, useRef, useState } from "react";

export interface Polled<T> { data?: T; error?: string; loading: boolean }

/**
 * Fetch `url` and refetch every `intervalMs` while the tab is visible.
 * The server answers unchanged data with 304, which the browser turns back
 * into the cached body, so an idle poll costs a header round trip.
 */
export function usePoll<T>(url: string | undefined, intervalMs: number | undefined): Polled<T> {
  const [state, setState] = useState<Polled<T>>({ loading: !!url });
  const last = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!url) { setState({ loading: false }); return; }
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined, controller: AbortController | undefined;
    last.current = undefined;
    setState(previous => ({ ...previous, loading: true }));

    const run = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        controller = new AbortController();
        try {
          const response = await fetch(url, { cache: "no-cache", signal: controller.signal });
          if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
          const text = await response.text();
          // Skip the parse and the re-render when nothing changed.
          if (!stopped && text !== last.current) {
            last.current = text;
            setState({ data: JSON.parse(text) as T, loading: false });
          } else if (!stopped) setState(previous => previous.loading || previous.error ? { data: previous.data, loading: false } : previous);
        } catch (error) {
          if (stopped || (error instanceof DOMException && error.name === "AbortError")) return;
          setState(previous => ({ data: previous.data, loading: false,
            error: error instanceof TypeError ? "The dashboard server is not reachable." : String(error instanceof Error ? error.message : error) }));
        }
      }
      if (!stopped && intervalMs) timer = setTimeout(run, intervalMs);
    };
    const wake = () => {
      if (document.visibilityState !== "visible" || !intervalMs) return;
      clearTimeout(timer);
      void run();
    };
    void run();
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", wake);
    };
  }, [url, intervalMs]);

  return state;
}
