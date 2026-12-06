import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { LocalSliderField } from "@/components/fields";
import type { ApiState } from "@/hooks/useRealtimeApi";
import { cn } from "@/lib/utils";

export function PerformancePanel({ api }: { api: ApiState }) {
  const status = api.status;
  const config = status?.config;
  const metrics = status?.metrics;
  const running = Boolean(status?.running);

  const inferMs = metrics?.infer_time_ms ?? 0;
  const budgetMs = config ? Math.round(config.block_time * 1000) : 0;
  const ratio = budgetMs > 0 && inferMs > 0 ? inferMs / budgetMs : 0;
  const overBudget = running && ratio > 1;

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle>缓冲几何</CardTitle>
          <CardDescription>
            以下参数决定分块长度与上下文窗口；修改后音频流会自动重启以使新长度生效。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <LocalSliderField
            label="采样长度"
            tag="block_time"
            value={config?.block_time ?? 0.28}
            min={0.02}
            max={1.5}
            step={0.01}
            format={(value) => `${value.toFixed(2)} s`}
            hint="单个音频块时长。越长越不容易欠载，但算法延迟同比增加。"
            onCommit={(value) => void api.apply({ block_time: Number(value.toFixed(2)) })}
          />
          <LocalSliderField
            label="淡入淡出长度"
            tag="crossfade_length"
            value={config?.crossfade_length ?? 0.08}
            min={0.01}
            max={0.15}
            step={0.01}
            format={(value) => `${(value * 1000).toFixed(0)} ms`}
            hint="SOLA 交叉淡化窗口；过短易有拼接声，过长会削薄瞬态。"
            onCommit={(value) => void api.apply({ crossfade_length: Number(value.toFixed(2)) })}
          />
          <LocalSliderField
            label="额外推理时长"
            tag="extra_time"
            value={config?.extra_time ?? 2.0}
            min={0.05}
            max={5}
            step={0.01}
            format={(value) => `${value.toFixed(2)} s`}
            hint="送入模型的上下文长度，越长音色越稳定，但显存占用与首块开销越高。"
            onCommit={(value) => void api.apply({ extra_time: Number(value.toFixed(2)) })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>推理预算</CardTitle>
          <CardDescription>实测单块耗时与采样长度的比值，决定是否会出现欠载。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[11px] text-muted-foreground">单块推理 / 预算</span>
            <span className="font-mono text-sm tabular-nums">
              <span className={cn(overBudget ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400")}>
                {inferMs || "—"}
              </span>
              <span className="text-muted-foreground"> / {budgetMs || "—"} ms</span>
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-secondary">
            <div
              className={cn(
                "h-full rounded-full transition-all",
                overBudget ? "bg-amber-500" : "bg-emerald-500",
              )}
              style={{ width: `${Math.min(100, Math.max(2, ratio * 100))}%` }}
            />
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground/80">
            {overBudget
              ? `实时因子约 ${ratio.toFixed(2)}，输出会断续。建议把采样长度提到 ${
                  Math.ceil((inferMs / 1000) * 20) / 20 + 0.05
                } s 以上，或把额外推理时长降到 1.0 s。`
              : running
                ? `实时因子约 ${ratio.toFixed(2)}，仍有裕量。`
                : "启动音频转换后可读取实测耗时。"}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>推理硬件</CardTitle>
          <CardDescription>服务端实际使用的设备与精度。</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-3 text-[11px] sm:grid-cols-4">
            {[
              { label: "GPU", value: metrics?.gpu_name ?? "—" },
              { label: "设备", value: metrics?.device ?? "—" },
              { label: "精度", value: metrics?.is_half ? "fp16" : "fp32" },
              {
                label: "采样率",
                value: metrics?.samplerate ? `${(metrics.samplerate / 1000).toFixed(1)} kHz` : "—",
              },
            ].map((item) => (
              <div key={item.label} className="space-y-0.5">
                <dt className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
                  {item.label}
                </dt>
                <dd className="truncate font-mono text-xs text-foreground">{item.value}</dd>
              </div>
            ))}
          </dl>
          <Separator className="my-3" />
          <p className="text-[11px] leading-relaxed text-muted-foreground/80">
            当前采样长度 <span className="font-mono text-foreground">{(config?.block_time ?? 0).toFixed(2)} s</span>
            ，交叉淡化 <span className="font-mono text-foreground">{((config?.crossfade_length ?? 0) * 1000).toFixed(0)} ms</span>
            ，上下文 <span className="font-mono text-foreground">{(config?.extra_time ?? 0).toFixed(2)} s</span>
            ，算法延迟合计 <span className="font-mono text-foreground">{metrics?.delay_time_ms || "—"} ms</span>。
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
