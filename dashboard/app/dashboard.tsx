"use client";
import {
  Activity, Cat, ChevronRight, CircleDollarSign, Clock3, Coins, DatabaseZap, Folder, FolderOpen, FolderTree, Gauge, Monitor, Moon, Pause,
  Search, Sun, Timer, TriangleAlert, Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import {
  allTokens, cacheHit, clock, count, dayLabel, duration, errorCount, LIVE_WINDOW_MS, money, percent,
  perSecond, promptTokens, rate, shortModel,
  type Overview, type OverviewRow, type Request, type SessionDetail, type SessionSummary,
} from "./lib";
import { Legend, Strips, TipRow, type Strip } from "./strips";
import { usePoll } from "./use-poll";

type View = "session" | "overview";
interface Route { view: View; session?: string; days: number }

const RANGES = [{ days: 7, label: "7d" }, { days: 30, label: "30d" }, { days: 90, label: "90d" }, { days: 0, label: "All" }];
const SERIES = {
  cached: { label: "Cache read", color: "var(--chart-cached)" },
  uncached: { label: "Uncached input", color: "var(--chart-uncached)" },
  write: { label: "Cache write", color: "var(--chart-write)" },
  output: { label: "Output", color: "var(--chart-output)" },
};

function readRoute(): Route {
  const params = new URLSearchParams(window.location.search);
  const days = Number(params.get("days"));
  return { view: params.get("view") === "overview" ? "overview" : "session", session: params.get("s") ?? undefined,
    days: RANGES.some(range => range.days === days) ? days : 30 };
}

function writeRoute(route: Route): void {
  const params = new URLSearchParams();
  if (route.view === "overview") params.set("view", "overview");
  if (route.session) params.set("s", route.session);
  if (route.days !== 30) params.set("days", String(route.days));
  const query = params.toString();
  window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);
}

export function Dashboard() {
  const [route, setRoute] = useState<Route | undefined>(undefined);
  const [live, setLive] = useState(true);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setRoute(readRoute());
    if (localStorage.getItem("nekopi-live") === "off") setLive(false);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(tick);
  }, []);
  useEffect(() => { if (route) writeRoute(route); }, [route]);

  const list = usePoll<{ roots: string[]; home?: string; sessions: SessionSummary[] }>(route ? "/api/sessions" : undefined, live ? 3000 : undefined);
  const sessions = list.data?.sessions;
  const selected = route?.session ?? sessions?.[0]?.id;

  const toggleLive = () => setLive(on => {
    localStorage.setItem("nekopi-live", on ? "off" : "on");
    return !on;
  });
  const go = (patch: Partial<Route>) => setRoute(current => current && { ...current, ...patch });

  return (
    <div className="flex min-h-svh flex-col md:h-svh md:flex-row">
      <SessionIndex sessions={sessions} selected={route?.view === "session" ? selected : undefined} now={now} live={live}
        onSelect={id => go({ session: id, view: "session" })} roots={list.data?.roots} home={list.data?.home} />
      <div className="flex min-w-0 flex-1 flex-col md:overflow-y-auto">
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur md:px-6">
          <Tabs value={route?.view ?? "session"} onValueChange={value => go({ view: value as View })}>
            <TabsList>
              <TabsTrigger value="session">Session</TabsTrigger>
              <TabsTrigger value="overview">Overview</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={toggleLive}
              title={live ? "Refreshing every few seconds. Click to pause." : "Paused. Click to refresh live."}>
              {live ? <LiveDot /> : <Pause />}
              {live ? "Live" : "Paused"}
            </Button>
            <ThemeToggle />
          </div>
        </header>

        {list.error && <Notice>{list.error} Start it with <code className="font-mono">nekopi dashboard</code>.</Notice>}

        <main className="mx-auto w-full max-w-[1400px] flex-1 p-4 md:p-6">
          {route?.view === "overview"
            ? <OverviewView days={route.days} live={live} onDays={days => go({ days })} />
            : selected ? <SessionView id={selected} live={live} now={now} />
              : sessions ? <Empty roots={list.data?.roots} /> : <Loading />}
        </main>
      </div>
    </div>
  );
}

function LiveDot({ className }: { className?: string }) {
  return (
    <span className={cn("relative flex size-2", className)} aria-hidden>
      <span className="absolute inline-flex size-full animate-ping rounded-full bg-live opacity-60 motion-reduce:hidden" />
      <span className="relative inline-flex size-2 rounded-full bg-live" />
    </span>
  );
}

const THEMES = [
  { value: "system", label: "System theme", Icon: Monitor },
  { value: "light", label: "Light theme", Icon: Sun },
  { value: "dark", label: "Dark theme", Icon: Moon },
] as const;

function ThemeToggle() {
  const [theme, setTheme] = useState<string>("system");
  useEffect(() => setTheme(localStorage.getItem("nekopi-theme") ?? "system"), []);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => document.documentElement.classList.toggle("dark", theme === "dark" || (theme === "system" && media.matches));
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
  return (
    <ToggleGroup type="single" variant="outline" size="sm" value={theme} aria-label="Theme"
      onValueChange={value => {
        if (!value) return;
        if (value === "system") localStorage.removeItem("nekopi-theme"); else localStorage.setItem("nekopi-theme", value);
        setTheme(value);
      }}>
      {THEMES.map(({ value, label, Icon }) => (
        <ToggleGroupItem key={value} value={value} aria-label={label} title={label}><Icon /></ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="mx-4 mt-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm md:mx-6">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
      <p>{children}</p>
    </div>
  );
}

function Loading() {
  return (
    <div className="grid gap-4">
      <Skeleton className="h-8 w-72" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-28 rounded-xl" />)}
      </div>
      <Skeleton className="h-80 rounded-xl" />
    </div>
  );
}

function Empty({ roots, title = "No sessions yet", children }: { roots?: string[]; title?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed px-6 py-20 text-center">
      <Activity className="mb-4 size-10 text-muted-foreground" />
      <h1 className="text-lg font-semibold">{title}</h1>
      <p className="mt-1 max-w-md text-sm text-muted-foreground">
        {children ?? <>Sessions appear as soon as Pi writes them. Start <code className="font-mono">nekopi</code> or <code className="font-mono">pi</code> in a project and send a prompt.</>}
      </p>
      {roots && <p className="mt-3 text-xs text-muted-foreground">Reading {roots.join(", ")}</p>}
    </div>
  );
}

type IndexMode = "projects" | "recent";

interface Project { cwd: string; name: string; sessions: SessionSummary[]; updatedAt: number; running: boolean }

function tildify(path: string, home?: string): string {
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
}

/** Projects grouped under their parent folder, both in path order; the Recent view covers recency. */
function projectTree(sessions: SessionSummary[], now: number, live: boolean, home?: string): Array<[string, Project[]]> {
  const projects = new Map<string, Project>();
  for (const session of sessions) {
    const cwd = session.cwd || "unknown project";
    const project = projects.get(cwd) ?? { cwd, name: cwd.split("/").filter(Boolean).at(-1) ?? cwd, sessions: [], updatedAt: 0, running: false };
    project.sessions.push(session);
    project.updatedAt = Math.max(project.updatedAt, session.updatedAt);
    project.running ||= live && now - session.updatedAt < LIVE_WINDOW_MS;
    projects.set(cwd, project);
  }
  const parents = new Map<string, Project[]>();
  for (const project of [...projects.values()].sort((a, b) => a.cwd.localeCompare(b.cwd))) {
    const slash = project.cwd.lastIndexOf("/");
    const parent = slash > 0 ? tildify(project.cwd.slice(0, slash), home) : slash === 0 ? "/" : "";
    parents.set(parent, [...(parents.get(parent) ?? []), project]);
  }
  return [...parents].sort(([a], [b]) => a.localeCompare(b));
}

function SessionIndex({ sessions, selected, now, live, onSelect, roots, home }: {
  sessions?: SessionSummary[]; selected?: string; now: number; live: boolean; onSelect: (id: string) => void; roots?: string[]; home?: string;
}) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<IndexMode>("projects");
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (localStorage.getItem("nekopi-index") === "recent") setMode("recent");
    const focus = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || target.closest("input, textarea, [contenteditable]")) return;
      event.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (sessions ?? []).filter(session => !needle
      || `${session.title} ${tildify(session.cwd, home)} ${session.cwd} ${session.models.join(" ")} ${session.id}`.toLowerCase().includes(needle));
  }, [sessions, query, home]);
  const days = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const session of filtered) {
      const label = dayLabel(session.updatedAt, now);
      map.set(label, [...(map.get(label) ?? []), session]);
    }
    return [...map];
  }, [filtered, now]);
  const tree = useMemo(() => projectTree(filtered, now, live, home), [filtered, now, live, home]);

  // The selected session's project opens itself, so following a link or the default selection never hides it.
  const selectedCwd = sessions?.find(session => session.id === selected)?.cwd;
  useEffect(() => {
    if (selectedCwd !== undefined) setOpen(current => current.has(selectedCwd || "unknown project") ? current : new Set(current).add(selectedCwd || "unknown project"));
  }, [selectedCwd]);
  const toggle = (cwd: string) => setOpen(current => {
    const next = new Set(current);
    if (!next.delete(cwd)) next.add(cwd);
    return next;
  });
  const searching = query.trim() !== "";

  return (
    <aside aria-label="Sessions" className="flex shrink-0 flex-col border-b bg-muted/40 max-md:max-h-[45svh] md:w-80 md:border-r md:border-b-0">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b px-4">
        <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground"><Cat className="size-4" /></span>
        <div className="leading-tight">
          <p className="text-sm font-semibold">NekoPi</p>
          <p className="text-xs text-muted-foreground">Session usage</p>
        </div>
      </div>
      <div className="grid shrink-0 gap-2 p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input ref={search} type="search" placeholder="Search path, title or model" value={query} className="bg-background pr-8 pl-8"
            onChange={event => setQuery(event.target.value)} onKeyDown={event => event.key === "Escape" && setQuery("")}
            aria-label="Filter sessions by path, title or model" aria-keyshortcuts="/" />
          {!query && <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground">/</kbd>}
        </div>
        <Tabs value={mode} onValueChange={value => { setMode(value as IndexMode); localStorage.setItem("nekopi-index", value); }}>
          <TabsList className="w-full">
            <TabsTrigger value="projects"><FolderTree />Projects</TabsTrigger>
            <TabsTrigger value="recent"><Clock3 />Recent</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {!sessions && Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="mx-1 mb-2 h-10" />)}
        {sessions && !filtered.length && <p className="px-2 py-6 text-center text-sm text-muted-foreground">No session matches “{query}”.</p>}
        {mode === "recent" ? days.map(([label, items]) => (
          <section key={label} className="mb-2">
            <h2 className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">{label}</h2>
            <ul className="grid gap-0.5">
              {items.map(session => (
                <li key={session.id}>
                  <SessionRow session={session} active={session.id === selected} now={now} live={live} home={home} onSelect={onSelect} heading="project" />
                </li>
              ))}
            </ul>
          </section>
        )) : tree.map(([parent, projects]) => (
          <section key={parent} className="mb-2">
            <h2 className="truncate px-2 pt-2 pb-1 font-mono text-[11px] text-muted-foreground" title={parent}>{parent || "elsewhere"}</h2>
            <ul className="grid gap-0.5">
              {projects.map(project => {
                const expanded = searching || open.has(project.cwd);
                const holdsSelected = project.sessions.some(session => session.id === selected);
                return (
                  <li key={project.cwd}>
                    <Collapsible open={expanded} onOpenChange={() => toggle(project.cwd)}>
                      <CollapsibleTrigger title={tildify(project.cwd, home)}
                        className={cn("flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
                          holdsSelected && !expanded && "bg-accent")}>
                        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-90")} />
                        {expanded ? <FolderOpen className="size-4 shrink-0 text-muted-foreground" /> : <Folder className="size-4 shrink-0 text-muted-foreground" />}
                        <span className="truncate font-medium">{project.name}</span>
                        {project.running && <LiveDot className="shrink-0" />}
                        <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground tabular-nums">
                          {dayLabel(project.updatedAt, now) === "Today" ? clock(project.updatedAt) : dayLabel(project.updatedAt, now).replace(/^\w+, /u, "")}
                        </span>
                        <Badge variant="secondary" className="h-5 min-w-5 shrink-0 px-1.5 tabular-nums">{project.sessions.length}</Badge>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <ul className="mt-0.5 mb-1 ml-[15px] grid gap-0.5 border-l pl-2">
                          {project.sessions.map(session => (
                            <li key={session.id}>
                              <SessionRow session={session} active={session.id === selected} now={now} live={live} home={home} onSelect={onSelect} heading="title" />
                            </li>
                          ))}
                        </ul>
                      </CollapsibleContent>
                    </Collapsible>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      {roots && sessions && (
        <p className="shrink-0 truncate border-t px-4 py-2 text-xs text-muted-foreground" title={roots.join(", ")}>
          {sessions.length} sessions · {roots.map(root => tildify(root, home)).join(", ")}
        </p>
      )}
    </aside>
  );
}

function SessionRow({ session, active, now, live, home, onSelect, heading }: {
  session: SessionSummary; active: boolean; now: number; live: boolean; home?: string; onSelect: (id: string) => void; heading: "project" | "title";
}) {
  const running = live && now - session.updatedAt < LIVE_WINDOW_MS;
  const errors = errorCount(session.totals);
  const when = heading === "title" && dayLabel(session.updatedAt, now) !== "Today"
    ? `${dayLabel(session.updatedAt, now).replace(/^\w+, /u, "")} ${clock(session.startedAt || session.updatedAt)}`
    : clock(session.startedAt || session.updatedAt);
  return (
    <button type="button" aria-current={active ? "true" : undefined} onClick={() => onSelect(session.id)}
      title={heading === "title" ? undefined : tildify(session.cwd, home)}
      className={cn("grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
        active && "bg-background shadow-sm ring-1 ring-border hover:bg-background")}>
      <span className="flex min-w-0 items-center gap-1.5 font-medium">
        <span className="truncate">{heading === "title" ? session.title : session.project || "unknown project"}</span>
        {running && <LiveDot className="shrink-0" />}
      </span>
      <span className="text-right text-xs font-medium tabular-nums">
        {session.totals.cost > 0 ? money(session.totals.cost + session.totals.extra.cost) : `${count(allTokens(session.totals))} tok`}
      </span>
      <span className="truncate text-xs text-muted-foreground">{heading === "title" ? when : session.title}</span>
      <span className="text-right text-xs text-muted-foreground tabular-nums">
        {heading === "project" && `${when} · `}{session.totals.requests} req
        {errors > 0 && <span className="text-destructive"> · {errors} err</span>}
      </span>
    </button>
  );
}

interface Stat { label: string; value: string; Icon: LucideIcon; note?: string; alert?: boolean }

function Stats({ items }: { items: Stat[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
      {items.map(({ label, value, Icon, note, alert }) => (
        <Card key={label} className="gap-1 py-4">
          <CardHeader className="px-4">
            <CardDescription>{label}</CardDescription>
            <CardAction><Icon className={cn("size-4", alert ? "text-destructive" : "text-muted-foreground")} /></CardAction>
            <CardTitle className={cn("text-2xl font-semibold tabular-nums", alert && "text-destructive")}>{value}</CardTitle>
          </CardHeader>
          {note && <CardContent className="px-4 text-xs text-muted-foreground">{note}</CardContent>}
        </Card>
      ))}
    </div>
  );
}

function Panel({ title, description, action, children, flush }: {
  title: string; description?: string; action?: ReactNode; children: ReactNode; flush?: boolean;
}) {
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className={cn(flush && "px-0")}>{children}</CardContent>
    </Card>
  );
}

const NUM = "text-right tabular-nums";

function requestTooltip(request: Request, index: number) {
  const errors = request.tools.filter(tool => tool.error).length;
  return (
    <>
      <div className="font-medium">Request {index + 1} · {clock(request.at)}</div>
      <TipRow color={SERIES.cached.color} label="Cache read" value={count(request.cacheRead)} />
      <TipRow color={SERIES.uncached.color} label="Uncached input" value={count(request.input)} />
      {request.cacheWrite > 0 && <TipRow color={SERIES.write.color} label="Cache write" value={count(request.cacheWrite)} />}
      <TipRow color={SERIES.output.color} label={request.reasoning ? `Output (${count(request.reasoning)} reasoning)` : "Output"} value={count(request.output)} />
      <TipRow label="Cache hit" value={percent(cacheHit(request))} />
      <TipRow label={`Rate over ${duration(request.durationMs)}`} value={perSecond(request.durationMs ? rate(request.output, request.durationMs) : undefined)} />
      {request.cost > 0 && <TipRow label="Cost" value={money(request.cost)} />}
      {request.tools.length > 0 && (
        <div className="border-t pt-1.5 text-muted-foreground">
          {request.tools.length} tool call{request.tools.length > 1 ? "s" : ""} · {[...new Set(request.tools.map(tool => tool.name))].join(", ")}
          {errors > 0 && <span className="text-destructive"> · {errors} failed</span>}
        </div>
      )}
      {request.stop === "error" && <div className="text-destructive">The provider returned an error.</div>}
      {request.stop === "aborted" && <div className="text-muted-foreground">Aborted.</div>}
      <div className="text-muted-foreground">{shortModel(request.model)}</div>
    </>
  );
}

const REQUEST_STRIPS: Strip<Request>[] = [
  { kind: "stack", label: "Prompt tokens per request", height: 150, series: [
    { ...SERIES.cached, value: request => request.cacheRead },
    { ...SERIES.uncached, value: request => request.input },
    { ...SERIES.write, value: request => request.cacheWrite },
  ] },
  { kind: "bars", label: "Output tokens", height: 64, series: { ...SERIES.output, value: request => request.output } },
  { kind: "dots", label: "Output tokens per second", height: 56, format: value => `${count(value)}/s`,
    series: { ...SERIES.output, value: request => request.durationMs ? rate(request.output, request.durationMs) ?? 0 : 0 } },
  { kind: "ticks", label: "Tool calls (failed in red)", height: 30, marks: request => request.tools },
];

const ROW_LIMIT = 400;

function SessionView({ id, live, now }: { id: string; live: boolean; now: number }) {
  const { data, error } = usePoll<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`, live ? 2000 : undefined);
  const [showAll, setShowAll] = useState(false);
  const seen = useRef<{ id: string; count: number }>({ id, count: 0 });
  useEffect(() => setShowAll(false), [id]);
  useEffect(() => {
    if (!data?.title) return;
    document.title = `${data.title} · NekoPi`;
    return () => { document.title = "NekoPi dashboard"; };
  }, [data?.title]);

  if (error && !data) return <Notice>{error}</Notice>;
  if (!data || data.id !== id) return <Loading />;

  // Rows that arrived since the last render slide in; the first render shows everything at rest.
  const fresh = seen.current.id === id ? seen.current.count : data.requests.length;
  seen.current = { id, count: data.requests.length };

  const t = data.totals;
  const running = live && now - data.updatedAt < LIVE_WINDOW_MS;
  const errors = errorCount(t);
  const extraCost = t.extra.cost;
  const elapsed = data.updatedAt - data.startedAt;
  const rows = showAll ? data.requests : data.requests.slice(-ROW_LIMIT);
  const first = data.requests.length - rows.length;
  const extraKinds = Object.entries(data.extra.reduce<Record<string, { n: number; cost: number; tokens: number }>>((acc, entry) => {
    const kind = acc[entry.kind] ??= { n: 0, cost: 0, tokens: 0 };
    kind.n++; kind.cost += entry.cost; kind.tokens += allTokens(entry);
    return acc;
  }, {}));

  return (
    <article className="grid grid-cols-[minmax(0,1fr)] gap-4 md:gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{data.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
            <span title={data.cwd} className="mr-1">{data.cwd || "unknown project"}</span>
            {data.models.map(model => <Badge key={model} variant="secondary">{shortModel(model)}</Badge>)}
            <Badge variant="outline">{dayLabel(data.startedAt, now)} {clock(data.startedAt)}{elapsed > 60_000 ? `–${clock(data.updatedAt)}` : ""}</Badge>
            <Badge variant="outline" className="font-mono" title={data.file}>{data.id.slice(0, 8)}</Badge>
          </div>
        </div>
        {running && (
          <Badge variant="outline" className="gap-2 py-1" title="This session wrote in the last two minutes; figures refresh every two seconds.">
            <LiveDot />Running
          </Badge>
        )}
      </header>

      <Stats items={[
        { label: "Cost", Icon: CircleDollarSign, value: money(t.cost + extraCost), note: extraCost > 0 ? `${money(extraCost)} outside requests` : t.cost === 0 ? "None reported" : "As reported by Pi" },
        { label: "Requests", Icon: Activity, value: count(t.requests), note: t.aborted ? `${t.aborted} aborted` : `${t.requests ? duration(t.durationMs / t.requests) : "–"} average` },
        { label: "Tokens", Icon: Coins, value: count(allTokens(t)), note: `${count(promptTokens(t))} in · ${count(t.output)} out` },
        { label: "Cache hit", Icon: DatabaseZap, value: percent(cacheHit(t)), note: `${count(t.cacheRead)} read${t.cacheWrite ? ` · ${count(t.cacheWrite)} written` : ""}` },
        { label: "Output rate", Icon: Gauge, value: perSecond(rate(t.timedOutput, t.durationMs)), note: "Per request, end to end" },
        { label: "Tool calls", Icon: Wrench, value: count(t.toolCalls), note: data.tools.length ? `${data.tools.length} tool${data.tools.length > 1 ? "s" : ""} · ${duration(t.toolDurationMs)}` : "None" },
        { label: "Errors", Icon: TriangleAlert, value: count(errors), alert: errors > 0, note: errors ? `${t.toolErrors} tool · ${t.requestErrors} request` : "None" },
        { label: "Model time", Icon: Timer, value: duration(t.durationMs), note: `Session span ${duration(elapsed)}` },
      ]} />

      <Panel title="Timeline" description="Every model request, oldest first. Hover or use the arrow keys for details."
        action={<Legend items={[SERIES.cached, SERIES.uncached, ...(t.cacheWrite ? [SERIES.write] : []), SERIES.output]} />}>
        {data.requests.length ? (
          <Strips items={data.requests} strips={REQUEST_STRIPS} tooltip={requestTooltip}
            axis={(request, index) => `#${index + 1} ${clock(request.at)}`} label="Per-request tokens, output rate and tool calls" />
        ) : <p className="text-sm text-muted-foreground">No model requests yet.</p>}
      </Panel>

      {data.tools.length > 0 && (
        <Panel title="Tools" flush>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-6">Tool</TableHead><TableHead className={NUM}>Calls</TableHead><TableHead className={NUM}>Failed</TableHead>
                <TableHead className={NUM}>Failure rate</TableHead><TableHead className={NUM}>Total time</TableHead><TableHead className={NUM}>Average</TableHead>
                <TableHead className="w-1/4 pr-6">Share of calls</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...data.tools].sort((a, b) => b.calls - a.calls).map(tool => (
                <TableRow key={tool.name}>
                  <TableCell className="pl-6 font-mono">{tool.name}</TableCell>
                  <TableCell className={NUM}>{count(tool.calls)}</TableCell>
                  <TableCell className={cn(NUM, tool.errors && "text-destructive")}>{count(tool.errors)}</TableCell>
                  <TableCell className={NUM}>{percent(tool.calls ? tool.errors / tool.calls : undefined)}</TableCell>
                  <TableCell className={NUM}>{duration(tool.durationMs)}</TableCell>
                  <TableCell className={NUM}>{duration(tool.calls ? tool.durationMs / tool.calls : undefined)}</TableCell>
                  <TableCell className="pr-6">
                    <div className="h-2 min-w-24 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${(tool.calls / t.toolCalls) * 100}%` }} />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {extraKinds.length > 0 && (
            <p className="px-6 pt-4 text-xs text-muted-foreground">
              Usage outside requests: {extraKinds.map(([kind, value]) => `${kind.replace(/_/gu, " ")} ×${value.n} (${value.cost ? money(value.cost) : `${count(value.tokens)} tokens`})`).join(" · ")}
            </p>
          )}
        </Panel>
      )}

      {data.requests.length > 0 && (
        <Panel title="Requests" description={`${count(data.requests.length)} model requests`} flush
          action={data.requests.length > ROW_LIMIT && (
            <Button variant="ghost" size="sm" onClick={() => setShowAll(all => !all)}>
              {showAll ? `Show the last ${ROW_LIMIT}` : `Show all ${data.requests.length}`}
            </Button>
          )}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={cn(NUM, "pl-6")}>#</TableHead><TableHead>Time</TableHead>
                {data.models.length > 1 && <TableHead>Model</TableHead>}
                <TableHead className={NUM}>Cache read</TableHead><TableHead className={NUM}>Uncached</TableHead><TableHead className={NUM}>Output</TableHead>
                <TableHead className={NUM}>Hit</TableHead><TableHead className={NUM}>Rate</TableHead><TableHead className={NUM}>Duration</TableHead>
                <TableHead>Tools</TableHead><TableHead className={cn(NUM, "pr-6")}>Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((request, at) => {
                const index = first + at;
                const failed = request.tools.filter(tool => tool.error).length;
                return (
                  <TableRow key={index} className={cn(index >= fresh && "animate-in fade-in slide-in-from-top-1 duration-500 motion-reduce:animate-none")}>
                    <TableCell className={cn(NUM, "pl-6 text-muted-foreground")}>{index + 1}</TableCell>
                    <TableCell className="tabular-nums">{clock(request.at)}</TableCell>
                    {data.models.length > 1 && <TableCell>{shortModel(request.model)}</TableCell>}
                    <TableCell className={NUM}>{count(request.cacheRead)}</TableCell>
                    <TableCell className={NUM}>{count(request.input)}</TableCell>
                    <TableCell className={NUM}>{count(request.output)}</TableCell>
                    <TableCell className={NUM}>{percent(cacheHit(request))}</TableCell>
                    <TableCell className={NUM}>{perSecond(request.durationMs ? rate(request.output, request.durationMs) : undefined)}</TableCell>
                    <TableCell className={NUM}>{duration(request.durationMs)}</TableCell>
                    <TableCell className="max-w-72 truncate">
                      {request.stop === "error" && <Badge variant="destructive" className="mr-1.5">error</Badge>}
                      {request.stop === "aborted" && <Badge variant="outline" className="mr-1.5">aborted</Badge>}
                      {request.tools.length > 0 && (
                        <span className="font-mono text-xs" title={request.tools.map(tool => `${tool.name}${tool.error ? " (failed)" : ""}`).join(", ")}>
                          {summarizeTools(request)}{failed > 0 && <span className="text-destructive"> · {failed} failed</span>}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className={cn(NUM, "pr-6")}>{request.cost ? money(request.cost) : "–"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Panel>
      )}
    </article>
  );
}

function summarizeTools(request: Request): string {
  const counts = new Map<string, number>();
  for (const tool of request.tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
  return [...counts].map(([name, n]) => n > 1 ? `${name} ×${n}` : name).join(", ");
}

function dayTooltip(row: OverviewRow) {
  return (
    <>
      <div className="font-medium">{new Date(`${row.key}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</div>
      <TipRow color={SERIES.cached.color} label="Cache read" value={count(row.cacheRead)} />
      <TipRow color={SERIES.uncached.color} label="Uncached input" value={count(row.input)} />
      {row.cacheWrite > 0 && <TipRow color={SERIES.write.color} label="Cache write" value={count(row.cacheWrite)} />}
      <TipRow color={SERIES.output.color} label="Output" value={count(row.output)} />
      <TipRow label="Cost" value={money(row.cost)} />
      <TipRow label={`${row.sessions} session${row.sessions === 1 ? "" : "s"}`} value={`${count(row.requests)} req`} />
      {row.errors > 0 && <div className="text-destructive">{row.errors} errors</div>}
    </>
  );
}

const DAY_STRIPS: Strip<OverviewRow>[] = [
  { kind: "stack", label: "Prompt tokens per day", height: 150, series: [
    { ...SERIES.cached, value: row => row.cacheRead },
    { ...SERIES.uncached, value: row => row.input },
    { ...SERIES.write, value: row => row.cacheWrite },
  ] },
  { kind: "bars", label: "Output tokens per day", height: 64, series: { ...SERIES.output, value: row => row.output } },
  { kind: "bars", label: "Cost per day", height: 64, format: money, series: { label: "Cost", color: "var(--chart-output)", value: row => row.cost } },
];

/** Every calendar day in range, so quiet days read as gaps, not as missing columns. */
function fillDays(days: OverviewRow[], since: number): OverviewRow[] {
  if (!days.length) return days;
  const byKey = new Map(days.map(row => [row.key, row]));
  const start = new Date(since ? since : `${days[0]!.key}T12:00:00`);
  const end = new Date();
  const out: OverviewRow[] = [];
  for (const day = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 12); day <= end; day.setDate(day.getDate() + 1)) {
    const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    out.push(byKey.get(key) ?? { key, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0,
      sessions: 0, requests: 0, toolCalls: 0, errors: 0, durationMs: 0, timedOutput: 0 });
  }
  return out;
}

function GroupTable({ title, rows, first }: { title: string; rows: OverviewRow[]; first: string }) {
  if (!rows.length) return null;
  return (
    <Panel title={title} flush>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-6">{first}</TableHead><TableHead className={NUM}>Sessions</TableHead><TableHead className={NUM}>Requests</TableHead>
            <TableHead className={NUM}>Tokens</TableHead><TableHead className={NUM}>Cache hit</TableHead><TableHead className={NUM}>Output rate</TableHead>
            <TableHead className={NUM}>Tool calls</TableHead><TableHead className={NUM}>Errors</TableHead><TableHead className={cn(NUM, "pr-6")}>Cost</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(row => (
            <TableRow key={row.key}>
              <TableCell className="max-w-80 truncate pl-6 font-medium" title={row.key}>{first === "Model" ? shortModel(row.key) : row.key}</TableCell>
              <TableCell className={NUM}>{count(row.sessions)}</TableCell>
              <TableCell className={NUM}>{count(row.requests)}</TableCell>
              <TableCell className={NUM}>{count(allTokens(row))}</TableCell>
              <TableCell className={NUM}>{percent(cacheHit(row))}</TableCell>
              <TableCell className={NUM}>{perSecond(rate(row.timedOutput, row.durationMs))}</TableCell>
              <TableCell className={NUM}>{count(row.toolCalls)}</TableCell>
              <TableCell className={cn(NUM, row.errors && "text-destructive")}>{count(row.errors)}</TableCell>
              <TableCell className={cn(NUM, "pr-6")}>{money(row.cost)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}

function OverviewView({ days, live, onDays }: { days: number; live: boolean; onDays: (days: number) => void }) {
  const { data, error } = usePoll<Overview>(`/api/overview?days=${days}`, live ? 10_000 : undefined);
  const t = data?.totals;
  const dayRows = data ? fillDays(data.days, data.since) : [];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
          <p className="text-sm text-muted-foreground">Usage across every session on this machine.</p>
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" value={String(days)} aria-label="Date range"
          onValueChange={value => value && onDays(Number(value))}>
          {RANGES.map(range => <ToggleGroupItem key={range.days} value={String(range.days)} className="px-3">{range.label}</ToggleGroupItem>)}
        </ToggleGroup>
      </header>
      {error && !data ? <Notice>{error}</Notice> : !t ? <Loading /> : t.requests === 0 ? (
        <Empty title="Nothing in this range">No model requests were made in the selected period. Choose a longer range.</Empty>
      ) : (
        <>
          <Stats items={[
            { label: "Cost", Icon: CircleDollarSign, value: money(t.cost), note: "Includes usage outside requests" },
            { label: "Sessions", Icon: Activity, value: count(t.sessions), note: `${count(t.requests)} requests` },
            { label: "Tokens", Icon: Coins, value: count(allTokens(t)), note: `${count(promptTokens(t))} in · ${count(t.output)} out` },
            { label: "Cache hit", Icon: DatabaseZap, value: percent(cacheHit(t)), note: `${count(t.cacheRead)} read` },
            { label: "Output rate", Icon: Gauge, value: perSecond(rate(t.timedOutput, t.durationMs)), note: "Per request, end to end" },
            { label: "Tool calls", Icon: Wrench, value: count(t.toolCalls) },
            { label: "Errors", Icon: TriangleAlert, value: count(t.errors), alert: t.errors > 0 },
            { label: "Model time", Icon: Timer, value: duration(t.durationMs) },
          ]} />
          <Panel title="By day" description="Quiet days stay as gaps."
            action={<Legend items={[SERIES.cached, SERIES.uncached, ...(t.cacheWrite ? [SERIES.write] : []), SERIES.output]} />}>
            <Strips items={dayRows} strips={DAY_STRIPS} tooltip={dayTooltip}
              axis={row => new Date(`${row.key}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "short" })}
              label="Tokens and cost per day" />
          </Panel>
          <GroupTable title="By model" rows={data.models} first="Model" />
          <GroupTable title="By project" rows={data.projects} first="Project" />
        </>
      )}
    </div>
  );
}
