import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";
import type { ApiState } from "@/hooks/useRealtimeApi";
import type { GpuStats, VbanHealthSummary } from "@/lib/types";
import { AlertTriangle, Play, Power, RotateCcw, Square, X, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * High-saturation palette. The user asked for these to stay saturated in both
 * themes, so they are literal hex values rather than theme tokens; only the
 * label text carries a separate value per theme so it stays legible on white.
 */
const LIGHT_RED = "#FF1E38";
const TEXT_GREEN = "text-[#00B85C] dark:text-[#00F07A]";
const TEXT_RED = "text-[#E60026] dark:text-[#FF2E4C]";

function formatMem(mb: number | null): string {
  if (mb === null || !Number.isFinite(mb)) return "—";
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MiB`;
}

function statusBadge(api: ApiState) {
  const status = api.status;
  if (!status) return { variant: "secondary" as const, text: "连接中" };
  if (status.loading) return { variant: "warning" as const, text: "加载中" };
  if (status.running) return { variant: "success" as const, text: "运行中" };
  return { variant: "secondary" as const, text: "已停止" };
}

/** Label row of one metric cell; `extra` renders inline after the title. */
function MetricLabel({ children, extra }: { children: string; extra?: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground/80">
      <span className="truncate">{children}</span>
      {extra}
    </div>
  );
}

/** GPU utilisation with a thin fill bar and the memory line underneath. */
function GpuStat({ gpu }: { gpu?: GpuStats }) {
  const available = Boolean(gpu?.available);
  const util = gpu?.util_pct ?? null;
  const barWidth = util === null ? 0 : Math.max(2, Math.min(100, util));
  const hot = (util ?? 0) >= 85;
  return (
    <div className="min-w-0">
      <MetricLabel>GPU 占用 · 显存</MetricLabel>
      <div className="mt-0.5 flex items-baseline gap-1">
        <span className="font-mono text-lg leading-tight tabular-nums text-foreground">
          {available && util !== null ? util : "—"}
        </span>
        <span className="text-xs text-muted-foreground">%</span>
        <span className="ml-auto font-mono text-xs tabular-nums text-muted-foreground">
          {available ? formatMem(gpu?.mem_used_mb ?? null) : "—"}
        </span>
      </div>
      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-secondary">
        <div
          className="h-full rounded-full transition-all"
          style={{
            width: `${barWidth}%`,
            backgroundColor: hot ? LIGHT_RED : "hsl(var(--primary))",
          }}
        />
      </div>
      <div className="mt-1 truncate text-[11px] text-muted-foreground/70">
        {available
          ? `${formatMem(gpu?.mem_used_mb ?? null)} / ${formatMem(gpu?.mem_total_mb ?? null)}${
              gpu?.sclk_mhz ? ` · ${gpu.sclk_mhz} MHz` : ""
            }`
          : "未检测到 GPU"}
      </div>
    </div>
  );
}

/** VBAN health: saturated traffic light plus the bottom-1% round trip. */
function VbanStat({ health, fallbackIp }: { health?: VbanHealthSummary; fallbackIp: string }) {
  const light = health?.traffic_light ?? "idle";
  const bottom1 = health?.bottom1_ms ?? null;
  const avg = health?.avg_ms ?? null;
  const target = health?.target_ip || fallbackIp;
  const dotClass =
    light === "green"
      ? "bg-[#00D26A] shadow-[0_0_8px_2px_rgba(0,210,106,0.75)]"
      : light === "red"
        ? "bg-[#FF1E38] shadow-[0_0_8px_2px_rgba(255,30,56,0.85)]"
        : "bg-muted-foreground/40";
  const valueClass =
    light === "green" ? TEXT_GREEN : light === "red" ? TEXT_RED : "text-foreground";
  return (
    <div className="min-w-0">
      <MetricLabel
        extra={
          <span
            aria-hidden
            className={cn("inline-block h-2.5 w-2.5 shrink-0 rounded-full", dotClass)}
          />
        }
      >
        VBAN Bottom 1%
      </MetricLabel>
      <div className="mt-0.5 flex items-baseline gap-1">
        <span className={cn("font-mono text-lg leading-tight tabular-nums", valueClass)}>
          {bottom1 !== null ? bottom1.toFixed(1) : "—"}
        </span>
        <span className="text-xs text-muted-foreground">ms</span>
      </div>
      {light === "red" && health?.unstable_reason ? (
        <div className={cn("truncate text-[11px]", TEXT_RED)} title={health.unstable_reason}>
          {health.unstable_reason}
        </div>
      ) : (
        <div className="truncate text-[11px] text-muted-foreground/70" title={target}>
          {avg !== null ? `均 ${avg.toFixed(1)}ms · ${target}` : target || "等待采样"}
        </div>
      )}
    </div>
  );
}

/** Always-visible header of the detail area: transport controls plus live metrics. */
export function ControlBar({ api }: { api: ApiState }) {
  const status = api.status;
  const config = status?.config;
  const metrics = status?.metrics;
  const badge = statusBadge(api);
  const running = Boolean(status?.running);
  const sleeping = running && Boolean(metrics?.inference_sleeping);

  const budgetMs = config ? Math.round(config.block_time * 1000) : 0;
  const overBudget = running && !sleeping && (metrics?.infer_time_ms ?? 0) > budgetMs;
  const delayTone = (metrics?.delay_time_ms ?? 0) > 750;
  const gpu = status?.gpu;
  const health = status?.vban_health;
  const underruns = metrics?.output_underruns ?? 0;
  const levelHint = running
    ? `IN ${Math.round(metrics?.input_rms_db ?? -120)} / OUT ${Math.round(
        metrics?.output_rms_db ?? -120,
      )} dBFS${underruns > 0 ? ` · 欠载 ${underruns}` : ""}`
    : "等待启动";

  return (
    <header className="sticky top-0 z-20 space-y-3 border-b bg-background/85 px-4 py-3 backdrop-blur-md md:px-6">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={badge.variant}>
          {status?.loading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
          {badge.text}
        </Badge>
        {status?.restart_required ? (
          <Badge variant="warning">配置已变更，待重启生效</Badge>
        ) : null}
        {sleeping ? <Badge variant="secondary">休眠省电</Badge> : null}

        <div className="flex items-center rounded-md border border-border/70 p-0.5 text-[11px]">
          {(["vc", "im"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              disabled={api.busy}
              onClick={() => void api.patch({ function: mode })}
              className={cn(
                "rounded px-2 py-1 transition-colors disabled:opacity-50",
                (config?.function ?? "vc") === mode
                  ? "bg-primary/15 font-medium text-primary"
                  : "text-muted-foreground hover:bg-secondary/60",
              )}
            >
              {mode === "vc" ? "变声" : "监听"}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            size="sm"
            disabled={api.busy || running || !status}
            onClick={() => void api.start()}
          >
            {api.busy && !running ? <Loader2 className="animate-spin" /> : <Play />}
            开始转换
          </Button>
          <Button
            size="sm"
            variant="secondary"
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
            应用并重启
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
        {/* 1 sampling rate (+ input/output level) */}
        <div className="min-w-0">
          <MetricLabel>采样率</MetricLabel>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span className="font-mono text-lg leading-tight tabular-nums text-foreground">
              {metrics?.samplerate ? (metrics.samplerate / 1000).toFixed(1) : "—"}
            </span>
            <span className="text-xs text-muted-foreground">
              k{metrics?.channels ? ` ${metrics.channels}ch` : ""}
            </span>
          </div>
          <div className="truncate text-[11px] text-muted-foreground/70" title={levelHint}>
            {levelHint}
          </div>
        </div>

        {/* 2 algorithmic latency */}
        <div className="min-w-0">
          <MetricLabel>算法延迟</MetricLabel>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span
              className={cn(
                "font-mono text-lg leading-tight tabular-nums",
                delayTone ? "text-amber-600 dark:text-amber-400" : "text-foreground",
              )}
            >
              {metrics?.delay_time_ms ? metrics.delay_time_ms : "—"}
            </span>
            <span className="text-xs text-muted-foreground">ms</span>
          </div>
          <div className="truncate text-[11px] text-muted-foreground/70">
            {budgetMs ? `块长 ${budgetMs} ms` : "—"}
          </div>
        </div>

        {/* 3 inference / SOLA / callbacks, merged into one cell */}
        <div className="min-w-0">
          <MetricLabel>推理 · SOLA · 回调</MetricLabel>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span
              className={cn(
                "font-mono text-lg leading-tight tabular-nums",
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
            <span className="text-xs text-muted-foreground">
              {sleeping ? "0 ms" : `ms${budgetMs ? ` / ${budgetMs}` : ""}`}
            </span>
          </div>
          <div className="truncate text-[11px] text-muted-foreground/70">
            {sleeping
              ? `已跳过 ${metrics?.sleep_skipped_blocks ?? 0} 块 · 回调 ${metrics?.callback_count ?? 0}`
              : `SOLA ${metrics?.sola_offset ?? "—"} 帧 · 回调 ${metrics?.callback_count ?? 0}`}
          </div>
        </div>

        {/* 4 GPU utilisation and memory */}
        <GpuStat gpu={gpu} />

        {/* 5 VBAN bottom-1% latency with the traffic light */}
        <VbanStat health={health} fallbackIp={status?.vban.voicemeeter_ip ?? ""} />
      </div>

      {overBudget ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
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
