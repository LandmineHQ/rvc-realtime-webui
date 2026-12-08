import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import type { ApiState } from "@/hooks/useRealtimeApi";
import type { FunctionMode, GpuStats, VbanHealthSummary } from "@/lib/types";
import { AlertTriangle, Loader2, Play, Power, RotateCcw, Square, X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * High-saturation palette. The user asked for these to stay saturated in both
 * themes, so they are literal hex values rather than theme tokens; only the
 * label text carries a separate value per theme so it stays legible on white.
 */
const LIGHT_RED = "#FF1E38";
const SAT_GREEN = "#00D26A";
const TEXT_GREEN = "text-[#00B85C] dark:text-[#00F07A]";
const TEXT_RED = "text-[#E60026] dark:text-[#FF2E4C]";

function formatMem(mb: number | null): string {
  if (mb === null || !Number.isFinite(mb)) return "—";
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MiB`;
}

/** Small caption above every value in the strip. */
function CellLabel({ children, adornment }: { children: string; adornment?: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
      <span className="truncate">{children}</span>
      {adornment}
    </div>
  );
}

function Cell({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("min-w-0 px-4 py-3", className)}>{children}</div>;
}

/** GPU utilisation: number and thin violet bar share one baseline row. */
function GpuCell({ gpu }: { gpu?: GpuStats }) {
  const available = Boolean(gpu?.available);
  const util = gpu?.util_pct ?? null;
  const barWidth = util === null ? 0 : Math.max(2, Math.min(100, util));
  const hot = (util ?? 0) >= 85;
  return (
    <Cell>
      <CellLabel>GPU 占用 · 显存</CellLabel>
      <div className="mt-1 flex items-center gap-2">
        <span className="shrink-0 font-mono text-[19px] font-semibold leading-none tabular-nums tracking-tight text-foreground">
          {available && util !== null ? util : "—"}
          <span className="ml-0.5 text-[11px] font-normal text-slate-500">%</span>
        </span>
        <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
          <span
            className="block h-full rounded-full transition-all"
            style={{ width: `${barWidth}%`, backgroundColor: hot ? LIGHT_RED : "#7C3AED" }}
          />
        </span>
      </div>
      <div className="mt-1 truncate font-mono text-[10.5px] tabular-nums text-slate-500 dark:text-slate-400">
        {available
          ? `${formatMem(gpu?.mem_used_mb ?? null)} / ${formatMem(gpu?.mem_total_mb ?? null)}${
              gpu?.sclk_mhz ? ` · ${gpu.sclk_mhz} MHz` : ""
            }`
          : "未检测到 GPU"}
      </div>
    </Cell>
  );
}

/** VBAN health: saturated traffic light, halo and the bottom-1% value inline. */
function VbanCell({ health, fallbackIp }: { health?: VbanHealthSummary; fallbackIp: string }) {
  const light = health?.traffic_light ?? "idle";
  const bottom1 = health?.bottom1_ms ?? null;
  const avg = health?.avg_ms ?? null;
  const target = health?.target_ip || fallbackIp;
  const color = light === "green" ? SAT_GREEN : light === "red" ? LIGHT_RED : null;
  const valueClass =
    light === "green" ? TEXT_GREEN : light === "red" ? TEXT_RED : "text-foreground";
  return (
    <Cell>
      <CellLabel>VBAN Bottom 1%</CellLabel>
      <div className="mt-1 flex items-center gap-2">
        <span className="relative grid h-[18px] w-[18px] shrink-0 place-items-center">
          {color ? (
            <span
              aria-hidden
              className="absolute inset-0 rounded-full"
              style={{ backgroundColor: color, opacity: 0.18 }}
            />
          ) : null}
          <span
            aria-hidden
            className="relative h-[9px] w-[9px] rounded-full"
            style={{ backgroundColor: color ?? "hsl(var(--muted-foreground))" }}
          />
        </span>
        <span
          className={cn(
            "font-mono text-[19px] font-semibold leading-none tabular-nums tracking-tight",
            valueClass,
          )}
        >
          {bottom1 !== null ? bottom1.toFixed(1) : "—"}
          <span className="ml-0.5 text-[11px] font-normal text-slate-500">ms</span>
        </span>
      </div>
      {light === "red" && health?.unstable_reason ? (
        <div className={cn("mt-1 truncate text-[10.5px]", TEXT_RED)} title={health.unstable_reason}>
          {health.unstable_reason}
        </div>
      ) : (
        <div
          className={cn(
            "mt-1 truncate text-[10.5px]",
            light === "green" ? "text-emerald-700 dark:text-emerald-400" : "text-slate-500 dark:text-slate-400",
          )}
          title={target}
        >
          {light === "green"
            ? `链路稳定 · ${health?.lost_count ?? 0} 丢包`
            : avg !== null
              ? `均 ${avg.toFixed(1)} ms · ${target}`
              : target || "等待采样"}
        </div>
      )}
    </Cell>
  );
}

/** Always-visible header of the detail area: transport controls plus live metrics. */
export function ControlBar({ api }: { api: ApiState }) {
  const status = api.status;
  const config = status?.config;
  const metrics = status?.metrics;
  const running = Boolean(status?.running);
  const loading = Boolean(status?.loading);
  const sleeping = running && Boolean(metrics?.inference_sleeping);

  const budgetMs = config ? Math.round(config.block_time * 1000) : 0;
  const overBudget = running && !sleeping && (metrics?.infer_time_ms ?? 0) > budgetMs;
  const delayTone = (metrics?.delay_time_ms ?? 0) > 750;
  const gpu = status?.gpu;
  const health = status?.vban_health;
  const underruns = metrics?.output_underruns ?? 0;

  const inputDb = Math.round(metrics?.input_rms_db ?? -120);
  const outputDb = Math.round(metrics?.output_rms_db ?? -120);
  const levelHint = running
    ? `IN ${inputDb} / OUT ${outputDb} dBFS${underruns > 0 ? ` · 欠载 ${underruns}` : ""}`
    : "等待启动";

  /** Engine pill: sky while sleeping, emerald while converting, amber loading. */
  const engine = !status
    ? { className: "border-border bg-muted text-slate-500", dot: "hsl(var(--muted-foreground))", text: "连接中", label: "连接中" }
    : loading
      ? {
          className: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300",
          dot: "#F59E0B",
          text: "加载模型",
          label: "加载模型",
        }
      : sleeping
        ? {
            className: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/15 dark:text-sky-300",
            dot: "#0EA5E9",
            text: "静音休眠省电",
            label: "静音休眠省电",
          }
        : running
          ? {
              className: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
              dot: SAT_GREEN,
              text: "引擎运行中",
              label: "引擎运行中",
            }
          : {
              className: "border-border bg-muted text-slate-500 dark:text-slate-400",
              dot: "hsl(var(--muted-foreground))",
              text: "已停止",
              label: "已停止",
            };

  const streamText =
    metrics?.samplerate && metrics?.channels
      ? `${(metrics.samplerate / 1000).toFixed(1)} kHz · ${metrics.channels}ch`
      : "未建立音频流";

  return (
    <header className="sticky top-0 z-20 space-y-3 border-b border-border bg-background/90 px-4 py-3 backdrop-blur-md md:px-6">
      {/* ------------------------------------------------------- action row */}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={api.busy || running || !status} onClick={() => void api.start()}>
          {api.busy && !running ? <Loader2 className="animate-spin" /> : <Play />}
          启动
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={api.busy || !running}
          onClick={() => void api.stop()}
        >
          <Square />
          停止
        </Button>
        <Button
          size="sm"
          variant={status?.restart_required ? "default" : "outline"}
          disabled={api.busy || !running}
          onClick={() => void api.restart()}
          title="按当前配置重新加载模型并重开音频流"
        >
          <RotateCcw />
          重启
        </Button>

        <span className="mx-1 hidden h-5 w-px bg-border sm:block" />

        <Segmented<FunctionMode>
          tone="solid"
          value={config?.function ?? "vc"}
          disabled={api.busy || !status}
          options={[
            { value: "vc", label: "变声输出" },
            { value: "im", label: "仅监听" },
          ]}
          onChange={(next) => void api.patch({ function: next })}
        />

        {status?.restart_required ? (
          <span
            className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-[3px] text-[11px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300"
            title="配置已写入，重启后生效"
          >
            待重启生效
          </span>
        ) : null}

        <div
          className={cn(
            "ml-auto inline-flex min-w-0 items-center gap-2 rounded-full border px-3 py-[5px] text-[11px]",
            engine.className,
          )}
        >
          <span
            aria-hidden
            className="h-[7px] w-[7px] shrink-0 rounded-full"
            style={{ backgroundColor: engine.dot }}
          />
          <span className="truncate font-medium">{engine.label}</span>
          <span className="hidden truncate font-mono opacity-75 sm:inline">{streamText}</span>
        </div>
      </div>

      {/* --------------------------------------------- five-column telemetry */}
      <div className="grid grid-cols-2 divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:grid-cols-3 sm:divide-x lg:grid-cols-5 lg:divide-y-0">
        <Cell>
          <CellLabel>采样率</CellLabel>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="font-mono text-[19px] font-semibold leading-none tabular-nums tracking-tight text-foreground">
              {metrics?.samplerate ? (metrics.samplerate / 1000).toFixed(1) : "—"}
            </span>
            <span className="text-[11px] text-slate-500">
              k{metrics?.channels ? ` · ${metrics.channels}ch` : ""}
            </span>
          </div>
          <div className="mt-1 truncate font-mono text-[10.5px] tabular-nums text-slate-500 dark:text-slate-400">
            {levelHint}
          </div>
        </Cell>

        <Cell>
          <CellLabel>算法延迟</CellLabel>
          <div className="mt-1 flex items-baseline gap-1">
            <span
              className={cn(
                "font-mono text-[19px] font-semibold leading-none tabular-nums tracking-tight",
                delayTone ? "text-amber-600 dark:text-amber-400" : "text-foreground",
              )}
            >
              {metrics?.delay_time_ms ? metrics.delay_time_ms : "—"}
            </span>
            <span className="text-[11px] text-slate-500">ms</span>
          </div>
          <div className="mt-1 truncate text-[10.5px] text-slate-500 dark:text-slate-400">
            {budgetMs ? `块长 ${budgetMs} ms` : "—"}
          </div>
        </Cell>

        <Cell>
          <CellLabel>推理 · SOLA · 回调</CellLabel>
          <div className="mt-1 flex items-baseline gap-1">
            <span
              className={cn(
                "font-mono text-[19px] font-semibold leading-none tabular-nums tracking-tight",
                sleeping
                  ? "text-sky-600 dark:text-sky-400"
                  : !metrics?.callback_count
                    ? "text-foreground"
                    : overBudget
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-emerald-600 dark:text-emerald-400",
              )}
            >
              {sleeping ? "休眠" : metrics?.infer_time_ms ? metrics.infer_time_ms : "—"}
            </span>
            <span className="text-[11px] text-slate-500">
              {sleeping ? "0 ms" : `ms${budgetMs ? ` / ${budgetMs}` : ""}`}
            </span>
          </div>
          <div className="mt-1 truncate font-mono text-[10.5px] tabular-nums text-slate-500 dark:text-slate-400">
            {sleeping
              ? `跳过 ${metrics?.sleep_skipped_blocks ?? 0} 块 · 回调 ${metrics?.callback_count ?? 0}`
              : `SOLA ${metrics?.sola_offset ?? "—"} 帧 · 回调 ${metrics?.callback_count ?? 0}`}
          </div>
        </Cell>

        <GpuCell gpu={gpu} />

        <VbanCell health={health} fallbackIp={status?.vban.voicemeeter_ip ?? ""} />
      </div>

      {overBudget ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
          单块推理 {metrics?.infer_time_ms} ms 超过 {budgetMs} ms 预算，输出会出现断续。可在「性能」中提高采样长度。
        </p>
      ) : null}

      {api.error ? (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>操作失败</AlertTitle>
          <AlertDescription className="flex items-start justify-between gap-3">
            <span className="whitespace-pre-wrap break-words">{api.error}</span>
            <Button
              variant="ghost"
              size="icon"
              className="-mr-2 -mt-1 h-6 w-6"
              onClick={api.clearError}
            >
              <X />
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {!api.error && status?.last_error ? (
        <Alert variant="warning">
          <AlertTriangle />
          <AlertTitle>音频回调异常</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap break-words">
            {status.last_error}
          </AlertDescription>
        </Alert>
      ) : null}

      {api.notice ? (
        <Alert>
          <Power />
          <AlertTitle>状态</AlertTitle>
          <AlertDescription>{api.notice}</AlertDescription>
        </Alert>
      ) : null}
    </header>
  );
}
