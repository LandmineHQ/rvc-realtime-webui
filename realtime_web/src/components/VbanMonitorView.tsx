import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { api, ApiError } from "@/lib/client";
import type { ApiState } from "@/hooks/useRealtimeApi";
import type {
  VbanHeartbeatPoint,
  VbanMonitorResponse,
  VbanTrafficLight,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { Activity, CircleDot, Gauge, Loader2, RotateCcw, Waves } from "lucide-react";

/**
 * High-saturation palette, as requested: the capsules and the traffic light must
 * stay fully saturated in both themes, so they are literal hex values instead of
 * theme tokens. Only the numeric text has a per-theme variant so it stays
 * legible against white.
 */
const SAT_GREEN = "#00D26A";
const SAT_RED = "#FF1E38";
const PILL_GREEN = "#00C853";
const PILL_RED = "#FF1744";
const TEXT_GREEN = "text-[#00B85C] dark:text-[#00F07A]";
const TEXT_RED = "text-[#E60026] dark:text-[#FF2E4C]";
const AVG_COLOR = "#8B5CF6";
const UDP_COLOR = "#3B82F6";

const POLL_MS = 1500;
const SLOT_COUNT = 60;
const MODE_KEY = "rvc-vban-chart-mode";

type ChartMode = "capsules" | "curves";

const WINDOW_OPTIONS = [
  { value: 60, label: "60s" },
  { value: 120, label: "2m" },
  { value: 180, label: "3m" },
] as const;

function describe(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

function fmtMs(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toFixed(digits);
}

function fmtPps(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value >= 100 ? value.toFixed(0) : value.toFixed(1);
}

function clockOf(seconds: number): string {
  const date = new Date(seconds * 1000);
  return date.toLocaleTimeString([], { hour12: false });
}

function lightColor(light: VbanTrafficLight): string {
  if (light === "green") return SAT_GREEN;
  if (light === "red") return SAT_RED;
  return "hsl(var(--muted-foreground))";
}

/* ------------------------------------------------------------------ capsules */

interface Slot {
  index: number;
  start: number;
  end: number;
  empty: boolean;
  unstable: boolean;
  drop: boolean;
  running: boolean;
  points: VbanHeartbeatPoint[];
}

function buildSlots(points: VbanHeartbeatPoint[], windowSec: number): Slot[] {
  const bucket = windowSec / SLOT_COUNT;
  const slots: Slot[] = Array.from({ length: SLOT_COUNT }, (_, index) => ({
    index,
    start: 0,
    end: 0,
    empty: true,
    unstable: false,
    drop: false,
    running: false,
    points: [],
  }));
  if (points.length === 0) return slots;

  const newest = points[points.length - 1].t;
  const origin = newest - windowSec;
  for (let index = 0; index < SLOT_COUNT; index += 1) {
    slots[index].start = origin + index * bucket;
    slots[index].end = origin + (index + 1) * bucket;
  }
  for (const point of points) {
    let index = Math.floor((point.t - origin) / bucket);
    if (index < 0) index = 0;
    if (index >= SLOT_COUNT) index = SLOT_COUNT - 1;
    const slot = slots[index];
    slot.points.push(point);
    slot.empty = false;
    if (point.status === "down") slot.unstable = true;
    if (point.lost || point.udp_drops > 0 || point.audio_drops > 0) slot.drop = true;
    if (point.running) slot.running = true;
  }
  return slots;
}

function SlotBar({
  slots,
  selected,
  onSelect,
  onHover,
}: {
  slots: Slot[];
  selected: number | null;
  onSelect: (index: number) => void;
  onHover?: (index: number | null) => void;
}) {
  return (
    <div className="flex items-stretch gap-[2px]" onMouseLeave={() => onHover?.(null)}>
      {slots.map((slot) => {
        const main = slot.empty
          ? "hsl(var(--muted))"
          : slot.unstable
            ? SAT_RED
            : SAT_GREEN;
        const sub = slot.empty
          ? "hsl(var(--muted))"
          : slot.drop
            ? SAT_RED
            : slot.running
              ? SAT_GREEN
              : "hsl(var(--secondary))";
        const active = selected === slot.index;
        return (
          <button
            key={slot.index}
            type="button"
            onClick={() => onSelect(slot.index)}
            onMouseEnter={() => onHover?.(slot.index)}
            title={
              slot.empty
                ? "无采样"
                : `${clockOf(slot.start)} · ${slot.points.length} 采样${
                    slot.unstable ? " · 异常" : " · 正常"
                  }`
            }
            aria-label={slot.empty ? "无采样" : `${clockOf(slot.start)} 状态`}
            className={cn(
              "group flex min-w-0 flex-1 flex-col gap-[2px] rounded-[2px] outline-none transition-transform",
              active && "ring-1 ring-foreground/60",
            )}
          >
            <span
              className="h-9 w-full rounded-[2px] transition-opacity group-hover:opacity-85"
              style={{ backgroundColor: main }}
            />
            <span
              className="h-5 w-full rounded-[2px] transition-opacity group-hover:opacity-85"
              style={{ backgroundColor: sub }}
            />
          </button>
        );
      })}
    </div>
  );
}

function SlotLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-[2px]" style={{ backgroundColor: SAT_GREEN }} />
        正常
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-[2px]" style={{ backgroundColor: SAT_RED }} />
        延迟毛刺 / 丢包 / 欠载
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-[2px] bg-muted" />
        无采样
      </span>
      <span className="ml-auto flex items-center gap-1.5">
        <span className="text-muted-foreground/70">主带 = 链路稳定性</span>
        <span className="text-muted-foreground/40">|</span>
        <span className="text-muted-foreground/70">次带 = 发包与丢包</span>
      </span>
    </div>
  );
}

/* -------------------------------------------------------------------- charts */

const CHART_W = 760;
const PAD_L = 46;
const PAD_R = 66;
const LAT_H = 200;
const RATE_H = 158;
const PAD_T = 14;
const PAD_B = 22;
const PLOT_W = CHART_W - PAD_L - PAD_R;

interface Scale {
  origin: number;
  span: number;
  x: (t: number) => number;
}

function makeScale(points: VbanHeartbeatPoint[], windowSec: number): Scale {
  const newest = points.length > 0 ? points[points.length - 1].t : Date.now() / 1000;
  const origin = newest - windowSec;
  return {
    origin,
    span: windowSec,
    x: (t: number) => PAD_L + ((t - origin) / windowSec) * PLOT_W,
  };
}

function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const scaled = value / magnitude;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return step * magnitude;
}

function seriesPath(
  points: VbanHeartbeatPoint[],
  scale: Scale,
  valueOf: (point: VbanHeartbeatPoint) => number | null,
  yOf: (value: number) => number,
): { line: string; dots: Array<{ x: number; y: number; point: VbanHeartbeatPoint }> } {
  const segments: string[] = [];
  const dots: Array<{ x: number; y: number; point: VbanHeartbeatPoint }> = [];
  let current = "";
  for (const point of points) {
    const value = valueOf(point);
    if (value === null || !Number.isFinite(value)) {
      if (current) segments.push(current);
      current = "";
      continue;
    }
    const x = scale.x(point.t);
    const y = yOf(value);
    dots.push({ x, y, point });
    current += current ? ` L ${x.toFixed(2)} ${y.toFixed(2)}` : `M ${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  if (current) segments.push(current);
  return { line: segments.join(" "), dots };
}

function ReferenceLine({
  y,
  color,
  label,
  labelY,
  dashed = true,
}: {
  y: number;
  color: string;
  label: string;
  labelY?: number;
  dashed?: boolean;
}) {
  const textY = labelY ?? y + 3.5;
  return (
    <g>
      <line
        x1={PAD_L}
        x2={PAD_L + PLOT_W}
        y1={y}
        y2={y}
        stroke={color}
        strokeWidth={1.2}
        strokeDasharray={dashed ? "5 4" : undefined}
        opacity={0.9}
      />
      <text
        x={PAD_L + PLOT_W + 6}
        y={textY}
        fill={color}
        fontSize={10}
        fontFamily="ui-monospace, monospace"
      >
        {label}
      </text>
    </g>
  );
}

function AxisTicks({
  ticks,
  plotBottom,
  plotTop,
}: {
  ticks: Array<{ value: number; y: number }>;
  plotBottom: number;
  plotTop: number;
}) {
  return (
    <g>
      {ticks.map((tick) => (
        <g key={tick.value}>
          <line
            x1={PAD_L}
            x2={PAD_L + PLOT_W}
            y1={tick.y}
            y2={tick.y}
            stroke="hsl(var(--border))"
            strokeWidth={0.6}
            opacity={0.5}
          />
          <text
            x={PAD_L - 6}
            y={tick.y + 3}
            textAnchor="end"
            fill="hsl(var(--muted-foreground))"
            fontSize={9}
            fontFamily="ui-monospace, monospace"
          >
            {tick.value}
          </text>
        </g>
      ))}
      <line
        x1={PAD_L}
        x2={PAD_L + PLOT_W}
        y1={plotBottom}
        y2={plotBottom}
        stroke="hsl(var(--border))"
        strokeWidth={0.8}
      />
      <line
        x1={PAD_L}
        x2={PAD_L}
        y1={plotTop}
        y2={plotBottom}
        stroke="hsl(var(--border))"
        strokeWidth={0.8}
      />
    </g>
  );
}

function HoverMark({
  index,
  total,
  scale,
  points,
}: {
  index: number;
  total: number;
  scale: Scale;
  points: VbanHeartbeatPoint[];
}) {
  if (index < 0 || index >= total) return null;
  const point = points[index];
  const x = scale.x(point.t);
  return (
    <>
      <line
        x1={x}
        x2={x}
        y1={PAD_T}
        y2={LAT_H - PAD_B}
        stroke="hsl(var(--foreground))"
        strokeWidth={0.8}
        strokeDasharray="3 3"
        opacity={0.5}
      />
    </>
  );
}

function LatencyChart({
  points,
  windowSec,
  summary,
  hover,
  onHover,
}: {
  points: VbanHeartbeatPoint[];
  windowSec: number;
  summary: VbanMonitorResponse["summary"];
  hover: number | null;
  onHover: (index: number | null) => void;
}) {
  const scale = makeScale(points, windowSec);
  const plotTop = PAD_T;
  const plotBottom = LAT_H - PAD_B;
  const plotHeight = plotBottom - plotTop;

  const observed = points
    .map((point) => point.rtt_ms)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const peak = Math.max(
    0.6,
    Math.max(0, ...observed) * 1.12,
    summary.bottom1_ms ?? 0,
    summary.threshold_ms,
  );
  const yMax = niceMax(peak);
  const yOf = (value: number) => plotBottom - (value / yMax) * plotHeight;

  const ticks = Array.from({ length: 4 }, (_, index) => {
    const value = (yMax / 4) * index;
    return { value: Math.round(value * 10) / 10, y: yOf(value) };
  });

  const path = seriesPath(points, scale, (point) => point.rtt_ms, yOf);
  const area =
    path.line && path.dots.length > 0
      ? `${path.line} L ${path.dots[path.dots.length - 1].x.toFixed(2)} ${plotBottom} L ${path.dots[0].x.toFixed(2)} ${plotBottom} Z`
      : "";

  /**
   * The four reference labels sit in one narrow right-hand gutter.  At LAN
   * latencies (1–5 ms) their real y positions are within a few pixels of each
   * other, so the labels are pushed apart while the dashed lines stay put.
   */
  const references = [
    summary.threshold_ms > 0
      ? {
          y: yOf(Math.min(summary.threshold_ms, yMax)),
          color: "hsl(var(--muted-foreground))",
          label: `阈值 ${summary.threshold_ms.toFixed(0)}`,
        }
      : null,
    summary.bottom1_ms !== null
      ? {
          y: yOf(Math.min(summary.bottom1_ms, yMax)),
          color: SAT_RED,
          label: `B1% ${summary.bottom1_ms.toFixed(1)}`,
        }
      : null,
    summary.avg_ms !== null
      ? {
          y: yOf(Math.min(summary.avg_ms, yMax)),
          color: AVG_COLOR,
          label: `均 ${summary.avg_ms.toFixed(1)}`,
        }
      : null,
    summary.top1_ms !== null
      ? {
          y: yOf(Math.min(summary.top1_ms, yMax)),
          color: SAT_GREEN,
          label: `T1% ${summary.top1_ms.toFixed(1)}`,
        }
      : null,
  ].filter((item): item is { y: number; color: string; label: string } => item !== null);

  const minGap = 11;
  const labelYs: number[] = [];
  references.forEach((item, index) => {
    if (index === 0) {
      labelYs.push(Math.max(plotTop + 6, item.y + 3.5));
      return;
    }
    labelYs.push(Math.max(labelYs[index - 1] + minGap, item.y + 3.5));
  });
  const overflow = labelYs.length > 0 ? labelYs[labelYs.length - 1] - (plotBottom - 2) : 0;
  if (overflow > 0) {
    for (let index = labelYs.length - 1; index >= 0; index -= 1) {
      const ceiling = index === labelYs.length - 1 ? plotBottom - 2 : labelYs[index + 1] - minGap;
      labelYs[index] = Math.min(labelYs[index], ceiling);
    }
    for (let index = 0; index < labelYs.length; index += 1) {
      const floor = index === 0 ? plotTop + 6 : labelYs[index - 1] + minGap;
      labelYs[index] = Math.max(labelYs[index], floor);
    }
  }

  const handleMove = (event: React.MouseEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const relative = ((event.clientX - rect.left) / rect.width) * CHART_W;
    const targetTime = scale.origin + ((relative - PAD_L) / PLOT_W) * scale.span;
    let best = 0;
    let bestDelta = Infinity;
    for (let index = 0; index < points.length; index += 1) {
      const delta = Math.abs(points[index].t - targetTime);
      if (delta < bestDelta) {
        bestDelta = delta;
        best = index;
      }
    }
    onHover(best);
  };

  return (
    <svg
      viewBox={`0 0 ${CHART_W} ${LAT_H}`}
      className="w-full select-none"
      role="img"
      aria-label="VBAN 链路延迟曲线"
      onMouseMove={handleMove}
      onMouseLeave={() => onHover(null)}
    >
      <defs>
        <linearGradient id="latFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={SAT_GREEN} stopOpacity={0.28} />
          <stop offset="100%" stopColor={SAT_GREEN} stopOpacity={0.02} />
        </linearGradient>
      </defs>
      <AxisTicks ticks={ticks} plotBottom={plotBottom} plotTop={plotTop} />
      {area ? <path d={area} fill="url(#latFill)" /> : null}
      {references.map((item, index) => (
        <ReferenceLine
          key={item.label}
          y={item.y}
          color={item.color}
          label={item.label}
          labelY={labelYs[index]}
        />
      ))}

      {path.line ? (
        <path
          d={path.line}
          fill="none"
          stroke={SAT_GREEN}
          strokeWidth={1.8}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ) : null}

      {path.dots.map((dot) => {
        const slow = dot.point.status === "down";
        return (
          <circle
            key={`${dot.point.t}-${dot.x}`}
            cx={dot.x}
            cy={dot.y}
            r={slow ? 2.6 : 1.4}
            fill={slow ? SAT_RED : SAT_GREEN}
          />
        );
      })}

      {points.map((point) =>
        point.lost ? (
          <line
            key={`lost-${point.t}`}
            x1={scale.x(point.t)}
            x2={scale.x(point.t)}
            y1={plotTop}
            y2={plotBottom}
            stroke={SAT_RED}
            strokeWidth={1.4}
            opacity={0.7}
          />
        ) : null,
      )}

      {hover !== null ? (
        <HoverMark index={hover} total={points.length} scale={scale} points={points} />
      ) : null}

      <text
        x={PAD_L}
        y={LAT_H - 6}
        fill="hsl(var(--muted-foreground))"
        fontSize={9}
        fontFamily="ui-monospace, monospace"
      >
        -{windowSec}s
      </text>
      <text
        x={PAD_L + PLOT_W / 2}
        y={LAT_H - 6}
        textAnchor="middle"
        fill="hsl(var(--muted-foreground))"
        fontSize={9}
        fontFamily="ui-monospace, monospace"
      >
        -{Math.round(windowSec / 2)}s
      </text>
      <text
        x={PAD_L + PLOT_W}
        y={LAT_H - 6}
        textAnchor="end"
        fill="hsl(var(--muted-foreground))"
        fontSize={9}
        fontFamily="ui-monospace, monospace"
      >
        现在
      </text>
    </svg>
  );
}

function RateChart({
  points,
  windowSec,
  hover,
  onHover,
}: {
  points: VbanHeartbeatPoint[];
  windowSec: number;
  hover: number | null;
  onHover: (index: number | null) => void;
}) {
  const scale = makeScale(points, windowSec);
  const plotTop = PAD_T;
  const plotBottom = RATE_H - PAD_B;
  const plotHeight = plotBottom - plotTop;

  const peak = Math.max(
    1,
    ...points.map((point) => Math.max(point.vban_tx_pps, point.udp_rx_pps)),
  );
  const yMax = niceMax(peak * 1.15);
  const yOf = (value: number) => plotBottom - (value / yMax) * plotHeight;

  const dropMax = Math.max(1, ...points.map((point) => point.udp_drops + point.audio_drops));
  const barWidth = Math.max(1.4, PLOT_W / Math.max(1, points.length) - 1);

  const ticks = Array.from({ length: 3 }, (_, index) => {
    const value = (yMax / 3) * index;
    return { value: Math.round(value), y: yOf(value) };
  });

  const txPath = seriesPath(points, scale, (point) => point.vban_tx_pps, yOf);
  const rxPath = seriesPath(points, scale, (point) => point.udp_rx_pps, yOf);

  const handleMove = (event: React.MouseEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const relative = ((event.clientX - rect.left) / rect.width) * CHART_W;
    const targetTime = scale.origin + ((relative - PAD_L) / PLOT_W) * scale.span;
    let best = 0;
    let bestDelta = Infinity;
    for (let index = 0; index < points.length; index += 1) {
      const delta = Math.abs(points[index].t - targetTime);
      if (delta < bestDelta) {
        bestDelta = delta;
        best = index;
      }
    }
    onHover(best);
  };

  return (
    <svg
      viewBox={`0 0 ${CHART_W} ${RATE_H}`}
      className="w-full select-none"
      role="img"
      aria-label="VBAN 发包速率与丢包曲线"
      onMouseMove={handleMove}
      onMouseLeave={() => onHover(null)}
    >
      <AxisTicks ticks={ticks} plotBottom={plotBottom} plotTop={plotTop} />

      {points.map((point) => {
        const total = point.udp_drops + point.audio_drops;
        if (total <= 0) return null;
        const height = Math.max(2, (total / dropMax) * plotHeight * 0.55);
        return (
          <rect
            key={`drop-${point.t}`}
            x={scale.x(point.t) - barWidth / 2}
            y={plotBottom - height}
            width={barWidth}
            height={height}
            fill={SAT_RED}
            opacity={0.85}
            rx={0.8}
          />
        );
      })}

      {rxPath.line ? (
        <path
          d={rxPath.line}
          fill="none"
          stroke={UDP_COLOR}
          strokeWidth={1.3}
          strokeDasharray="4 3"
          strokeLinejoin="round"
        />
      ) : null}
      {txPath.line ? (
        <path
          d={txPath.line}
          fill="none"
          stroke={SAT_GREEN}
          strokeWidth={1.8}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ) : null}

      {hover !== null && hover < points.length ? (
        <line
          x1={scale.x(points[hover].t)}
          x2={scale.x(points[hover].t)}
          y1={plotTop}
          y2={plotBottom}
          stroke="hsl(var(--foreground))"
          strokeWidth={0.8}
          strokeDasharray="3 3"
          opacity={0.5}
        />
      ) : null}

      <text
        x={PAD_L}
        y={RATE_H - 5}
        fill="hsl(var(--muted-foreground))"
        fontSize={9}
        fontFamily="ui-monospace, monospace"
      >
        pps
      </text>
      <text
        x={PAD_L + PLOT_W}
        y={RATE_H - 5}
        textAnchor="end"
        fill="hsl(var(--muted-foreground))"
        fontSize={9}
        fontFamily="ui-monospace, monospace"
      >
        红柱 = 丢包 / 欠载
      </text>
    </svg>
  );
}

/* ---------------------------------------------------------------------- view */

function HealthCard({
  label,
  value,
  unit,
  tone,
  hint,
  dot,
}: {
  label: string;
  value: string;
  unit?: string;
  tone?: "green" | "red" | "default";
  hint?: string;
  /** Colour of the corner marker; one hue per statistic, as in the diagram. */
  dot?: string;
}) {
  return (
    <div className="relative min-w-0 rounded-xl border border-border bg-card px-3 py-2.5">
      {dot ? (
        <span
          aria-hidden
          className="absolute right-2.5 top-2.5 h-[6px] w-[6px] rounded-full"
          style={{ backgroundColor: dot }}
        />
      ) : null}
      <div className="truncate pr-3 text-[10px] text-slate-500 dark:text-slate-400">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span
          className={cn(
            "font-mono text-[17px] font-semibold leading-none tabular-nums tracking-tight",
            tone === "green" && TEXT_GREEN,
            tone === "red" && TEXT_RED,
            (!tone || tone === "default") && "text-foreground",
          )}
        >
          {value}
        </span>
        {unit ? <span className="text-[10.5px] text-slate-500">{unit}</span> : null}
      </div>
      <div className="mt-1 truncate text-[10px] text-slate-500 dark:text-slate-400" title={hint}>
        {hint ?? "\u00a0"}
      </div>
    </div>
  );
}

export function VbanMonitorView({ api: state }: { api: ApiState }) {
  const [snapshot, setSnapshot] = useState<VbanMonitorResponse | null>(null);
  const [windowSec, setWindowSec] = useState<number>(60);
  const [mode, setMode] = useState<ChartMode>(() => {
    const stored = window.localStorage.getItem(MODE_KEY);
    return stored === "curves" ? "curves" : "capsules";
  });
  const [loading, setLoading] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async (span: number) => {
    try {
      const next = await api.vbanMonitor(span);
      if (!alive.current) return;
      setSnapshot(next);
      setError(null);
    } catch (err) {
      if (!alive.current) return;
      setError(`读取链路监控失败：${describe(err)}`);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(windowSec);
    const timer = window.setInterval(() => void load(windowSec), POLL_MS);
    return () => window.clearInterval(timer);
  }, [load, windowSec]);

  useEffect(() => {
    window.localStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  const summary = snapshot?.summary;
  const points = useMemo(() => snapshot?.points ?? [], [snapshot]);
  const events = snapshot?.events ?? [];
  const light = summary?.traffic_light ?? "idle";
  const healthy = light === "green";
  const unstable = light === "red";
  const displayColor = lightColor(light);
  const slots = useMemo(() => buildSlots(points, windowSec), [points, windowSec]);

  const activeSlot = useMemo(() => {
    if (mode !== "capsules") return null;
    if (hoverSlot !== null && slots[hoverSlot] && !slots[hoverSlot].empty) {
      return slots[hoverSlot];
    }
    if (selected !== null) return slots[selected] ?? null;
    for (let index = slots.length - 1; index >= 0; index -= 1) {
      if (!slots[index].empty) return slots[index];
    }
    return null;
  }, [hoverSlot, mode, selected, slots]);

  const hoverPoint = hover !== null && hover < points.length ? points[hover] : null;
  const endpoint = summary?.target_ip
    ? `${summary.target_ip}:${snapshot?.config.send_port ?? state.status?.vban.send_port ?? 6980}`
    : state.status?.vban.voicemeeter_ip
      ? `${state.status.vban.voicemeeter_ip}:${state.status.vban.send_port}`
      : "—";
  const channel = snapshot
    ? `${snapshot.config.recv_stream} → ${snapshot.config.send_stream}`
    : `${state.status?.vban.recv_stream ?? "?"} → ${state.status?.vban.send_stream ?? "?"}`;

  const handleReset = async () => {
    setResetting(true);
    try {
      const next = await api.resetVbanMonitor();
      setSnapshot(next);
      setSelected(null);
      setError(null);
    } catch (err) {
      setError(`重置失败：${describe(err)}`);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-5">
      {error ? (
        <div className="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-[11px] leading-relaxed text-destructive">
          {error}
        </div>
      ) : null}

      {/* --------------------------------------------------- Kuma style banner */}
      <Card>
        <CardContent className="space-y-4 pt-4 md:pt-4">
          <div
            className={cn(
              "flex flex-wrap items-start justify-between gap-3 rounded-xl border px-3.5 py-3",
              healthy
                ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-500/30 dark:bg-emerald-500/10"
                : unstable
                  ? "border-rose-200 bg-rose-50/70 dark:border-rose-500/30 dark:bg-rose-500/10"
                  : "border-border bg-slate-50/70 dark:bg-slate-900/40",
            )}
          >
            <div className="flex min-w-0 items-start gap-3">
              <span className="relative mt-[3px] flex h-3.5 w-3.5 shrink-0">
                {(healthy || unstable) && (
                  <span
                    className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60"
                    style={{ backgroundColor: displayColor }}
                  />
                )}
                <span
                  className="relative inline-flex h-3.5 w-3.5 rounded-full"
                  style={{ backgroundColor: displayColor }}
                />
              </span>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
                    {healthy
                      ? "VBAN 链路在线"
                      : unstable
                        ? "VBAN 链路不稳定"
                        : loading
                          ? "正在建立监控"
                          : "等待首个采样"}
                  </h2>
                  <span
                    className="rounded-full px-2.5 py-[2px] font-mono text-[10px] font-bold tracking-wide text-white"
                    style={{
                      backgroundColor: healthy ? PILL_GREEN : unstable ? PILL_RED : "#6B7280",
                    }}
                  >
                    {healthy ? "UP" : unstable ? "DOWN" : "IDLE"}
                  </span>
                  <span
                    className="rounded-full px-2.5 py-[2px] font-mono text-[10px] font-bold tabular-nums text-white"
                    style={{
                      backgroundColor: healthy ? PILL_GREEN : unstable ? PILL_RED : "#6B7280",
                    }}
                    title="窗口内链路在线率"
                  >
                    {summary ? `${summary.uptime_pct.toFixed(2)}%` : "—"} UP
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                  <span className="truncate">{channel}</span>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="truncate">{endpoint}</span>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span>{snapshot?.interval_ms ?? 1000} ms / 点</span>
                </div>
                {unstable && summary?.unstable_reason ? (
                  <p className={cn("text-[11px] leading-relaxed", TEXT_RED)}>
                    {summary.unstable_reason}
                  </p>
                ) : null}
                {snapshot?.probe_error ? (
                  <p className="text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
                    {snapshot.probe_error}
                  </p>
                ) : null}
                {snapshot?.tick_error ? (
                  <p className="text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
                    采样线程异常：{snapshot.tick_error}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center rounded-full border border-border bg-card p-[3px] text-[10.5px]">
                {WINDOW_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setWindowSec(option.value)}
                    className={cn(
                      "rounded-full px-2.5 py-[4px] font-medium transition-colors",
                      windowSec === option.value
                        ? "bg-emerald-500 font-semibold text-white"
                        : "text-slate-500 hover:text-foreground dark:text-slate-400",
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center rounded-full border border-border bg-card p-[3px] text-[10.5px]">
                {(
                  [
                    { value: "capsules" as const, label: "胶囊格", icon: Activity },
                    { value: "curves" as const, label: "曲线图", icon: Waves },
                  ] satisfies Array<{ value: ChartMode; label: string; icon: typeof Activity }>
                ).map((option) => {
                  const Icon = option.icon;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setMode(option.value)}
                      className={cn(
                        "flex items-center gap-1 rounded-full px-2.5 py-[4px] font-medium transition-colors",
                        mode === option.value
                          ? "bg-primary font-semibold text-primary-foreground"
                          : "text-slate-500 hover:text-foreground dark:text-slate-400",
                      )}
                    >
                      <Icon className="h-3 w-3" />
                      {option.label}
                    </button>
                  );
                })}
              </div>

              <Button
                variant="outline"
                size="sm"
                className="rounded-full"
                disabled={resetting}
                onClick={() => void handleReset()}
                title="清空当前窗口的采样与事件"
              >
                {resetting ? <Loader2 className="animate-spin" /> : <RotateCcw />}
                重置
              </Button>
            </div>
          </div>

          <Separator />

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <HealthCard
              label="Bottom 1% (P99)"
              value={fmtMs(summary?.bottom1_ms)}
              unit="ms"
              tone={unstable ? "red" : healthy ? "green" : "default"}
              hint={`阈值 ${summary?.threshold_ms?.toFixed(0) ?? "—"} ms`}
              dot={SAT_GREEN}
            />
            <HealthCard
              label="Average"
              value={fmtMs(summary?.avg_ms)}
              unit="ms"
              hint={`抖动 ${fmtMs(summary?.jitter_ms)} ms`}
              dot={AVG_COLOR}
            />
            <HealthCard
              label="Top 1% (P1)"
              value={fmtMs(summary?.top1_ms)}
              unit="ms"
              tone="green"
              hint={`最低 ${fmtMs(summary?.min_ms)} / 最高 ${fmtMs(summary?.max_ms)}`}
              dot={UDP_COLOR}
            />
            <HealthCard
              label="VBAN 发包速率"
              value={fmtPps(summary?.vban_tx_pps)}
              unit="pps"
              hint={`均值 ${fmtPps(summary?.avg_vban_tx_pps)} · UDP收 ${fmtPps(summary?.avg_udp_rx_pps)}`}
            />
            <HealthCard
              label="丢包 · 欠载"
              value={summary ? `${summary.loss_pct.toFixed(2)}%` : "—"}
              tone={summary && (summary.loss_pct > 0 || summary.audio_drops > 0) ? "red" : undefined}
              hint={
                summary
                  ? `ICMP ${summary.lost_count} · UDP ${summary.udp_drops} · 音频 ${summary.audio_drops}`
                  : undefined
              }
              dot={SAT_RED}
            />
            <HealthCard
              label="在线率 Uptime"
              value={summary ? summary.uptime_pct.toFixed(2) : "—"}
              unit="%"
              tone={unstable ? "red" : healthy ? "green" : "default"}
              hint={`${summary?.samples ?? 0} / ${windowSec} 采样 · ${snapshot?.window ?? windowSec}s 窗口`}
            />
          </div>
        </CardContent>
      </Card>

      {/* --------------------------------------------------------- main display */}
      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0 pb-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              {mode === "capsules" ? (
                <CircleDot className="h-4 w-4" />
              ) : (
                <Gauge className="h-4 w-4" />
              )}
              {mode === "capsules" ? "链路心跳胶囊格" : "链路延迟与发包曲线"}
            </CardTitle>
            <CardDescription>
              {mode === "capsules"
                ? "每格聚合一个时间桶，桶内任一采样异常即整格标红；点击某格查看该时间段详情。"
                : "延迟曲线叠加 Top 1% / Average / Bottom 1% 三条统计参考线与警戒阈值。"}
            </CardDescription>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {points.length} 点
          </span>
        </CardHeader>
        <CardContent className="space-y-3">
          {mode === "capsules" ? (
            <>
              <SlotBar
                slots={slots}
                selected={activeSlot?.index ?? null}
                onSelect={setSelected}
                onHover={setHoverSlot}
              />
              <div className="flex items-center justify-between font-mono text-[10px] text-muted-foreground/70">
                <span>-{windowSec}s</span>
                <span>-{Math.round(windowSec / 2)}s</span>
                <span>现在</span>
              </div>
              <SlotLegend />
              {activeSlot && !activeSlot.empty ? (
                <div className="rounded-lg border border-border/60 bg-secondary/30 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
                    <span className="font-mono text-muted-foreground">
                      {clockOf(activeSlot.start)} – {clockOf(activeSlot.end)}
                    </span>
                    <Badge variant={activeSlot.unstable ? "destructive" : "success"} className="text-[10px]">
                      {activeSlot.unstable ? "存在异常" : "全部正常"}
                    </Badge>
                    <span className="font-mono">
                      RTT {fmtMs(activeSlot.points[activeSlot.points.length - 1]?.rtt_ms)} ms
                    </span>
                    <span className="font-mono text-muted-foreground">
                      发包 {fmtPps(activeSlot.points[activeSlot.points.length - 1]?.vban_tx_pps)} pps
                    </span>
                    <span className="font-mono text-muted-foreground">
                      丢包{" "}
                      {activeSlot.points.reduce(
                        (total, point) => total + point.udp_drops + point.audio_drops,
                        0,
                      )}
                    </span>
                    <span className="font-mono text-muted-foreground">
                      {activeSlot.points.length} 采样
                    </span>
                  </div>
                  {activeSlot.points.some((point) => point.reason) ? (
                    <p className={cn("mt-1 text-[11px] leading-relaxed", TEXT_RED)}>
                      {Array.from(
                        new Set(activeSlot.points.map((point) => point.reason).filter(Boolean)),
                      ).join("；")}
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground/70">
                  窗口内暂无采样，监控线程每秒写入一个点。
                </p>
              )}
            </>
          ) : (
            <div className="space-y-1">
              <LatencyChart
                points={points}
                windowSec={windowSec}
                summary={summary ?? {
                  window: windowSec,
                  samples: 0,
                  top1_ms: null,
                  avg_ms: null,
                  bottom1_ms: null,
                  min_ms: null,
                  max_ms: null,
                  jitter_ms: null,
                  current_rtt_ms: null,
                  loss_pct: 0,
                  lost_count: 0,
                  uptime_pct: 0,
                  audio_drops: 0,
                  udp_drops: 0,
                  vban_tx_pps: 0,
                  avg_vban_tx_pps: 0,
                  avg_udp_tx_pps: 0,
                  avg_udp_rx_pps: 0,
                  threshold_ms: 20,
                  traffic_light: "idle",
                  unstable_reason: "",
                  running: false,
                  interval_ms: 1000,
                  target_ip: "",
                  probe_error: null,
                  tick_error: null,
                }}
                hover={hover}
                onHover={setHover}
              />
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
                延迟分布（ms）
              </div>
              <RateChart points={points} windowSec={windowSec} hover={hover} onHover={setHover} />
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-muted-foreground/80">
                <span className="flex items-center gap-1.5">
                  <span className="h-[2px] w-4" style={{ backgroundColor: SAT_GREEN }} />
                  VBAN 发包
                </span>
                <span className="flex items-center gap-1.5">
                  <span
                    className="h-[2px] w-4"
                    style={{
                      backgroundImage: `repeating-linear-gradient(90deg, ${UDP_COLOR} 0 4px, transparent 4px 7px)`,
                    }}
                  />
                  UDP 接收
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2 rounded-[1px]" style={{ backgroundColor: SAT_RED }} />
                  丢包 / 欠载
                </span>
                <span className="ml-auto font-mono">
                  {hoverPoint
                    ? `${clockOf(hoverPoint.t)} · ${fmtMs(hoverPoint.rtt_ms)} ms · ${
                        hoverPoint.lost ? "丢包" : "正常"
                      }`
                    : "移动鼠标查看单点采样"}
                </span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ------------------------------------------------------------- events */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2">
            <Activity className="h-4 w-4" />
            状态变更事件
          </CardTitle>
          <CardDescription>链路在正常与异常之间跳变时记录，最多保留 30 条。</CardDescription>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <p className="text-[11px] text-muted-foreground/70">窗口内无状态跳变。</p>
          ) : (
            <div className="space-y-1.5">
              {events.map((event) => (
                <div
                  key={`${event.t}-${event.text}`}
                  className="flex items-start gap-2 rounded-lg border border-border/50 px-2.5 py-1.5"
                >
                  <span
                    className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: event.status === "up" ? SAT_GREEN : SAT_RED }}
                  />
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                    {clockOf(event.t)}
                  </span>
                  <Badge
                    variant={event.status === "up" ? "success" : "destructive"}
                    className="shrink-0 text-[10px]"
                  >
                    {event.status === "up" ? "恢复" : "异常"}
                  </Badge>
                  <span className="min-w-0 break-words text-[11px] leading-relaxed">{event.text}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
