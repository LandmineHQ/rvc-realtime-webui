import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MetricStat } from "@/components/fields";
import type { ApiState } from "@/hooks/useRealtimeApi";
import { AlertTriangle, Play, Power, RotateCcw, Square, X, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

function statusBadge(api: ApiState) {
  const status = api.status;
  if (!status) return { variant: "secondary" as const, text: "连接中" };
  if (status.loading) return { variant: "warning" as const, text: "加载中" };
  if (status.running) return { variant: "success" as const, text: "运行中" };
  return { variant: "secondary" as const, text: "已停止" };
}

/** Always-visible header of the detail area: transport controls plus live metrics. */
export function ControlBar({ api }: { api: ApiState }) {
  const status = api.status;
  const config = status?.config;
  const metrics = status?.metrics;
  const badge = statusBadge(api);
  const running = Boolean(status?.running);

  const budgetMs = config ? Math.round(config.block_time * 1000) : 0;
  const overBudget = running && (metrics?.infer_time_ms ?? 0) > budgetMs;
  const delayTone = (metrics?.delay_time_ms ?? 0) > 750 ? "warn" : "default";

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

      <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
        <MetricStat
          label="采样率"
          value={metrics?.samplerate ? `${(metrics.samplerate / 1000).toFixed(1)}k` : "—"}
          unit={metrics?.channels ? `${metrics.channels}ch` : undefined}
        />
        <MetricStat
          label="算法延迟"
          value={metrics?.delay_time_ms ? metrics.delay_time_ms : "—"}
          unit="ms"
          tone={delayTone}
        />
        <MetricStat
          label="单块推理"
          value={metrics?.infer_time_ms ? metrics.infer_time_ms : "—"}
          unit="ms"
          tone={metrics?.callback_count ? (overBudget ? "warn" : "ok") : "default"}
          hint={budgetMs ? `预算 ${budgetMs} ms` : undefined}
        />
        <MetricStat label="SOLA" value={metrics?.sola_offset ?? "—"} unit="帧" />
        <MetricStat
          label="回调"
          value={metrics?.callback_count ?? 0}
          hint={
            metrics?.last_callback_ts
              ? new Date(metrics.last_callback_ts * 1000).toLocaleTimeString()
              : undefined
          }
        />
        <MetricStat
          label="VBAN"
          value={status?.vban.voicemeeter_ip || "—"}
          unit={status?.vban.send_port ? `:${status.vban.send_port}` : undefined}
          hint={
            status
              ? `${status.vban.recv_stream || "?"} → ${status.vban.send_stream || "?"}`
              : undefined
          }
        />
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
