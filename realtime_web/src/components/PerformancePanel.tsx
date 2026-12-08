import { Badge } from "@/components/ui/badge";
import { LocalSliderField, SliderField, SwitchField } from "@/components/fields";
import {
  Card,
  CardContent,
  PanelHeader,
  SleepBadge,
  StructuralBadge,
} from "@/components/panel";
import type { ApiState } from "@/hooks/useRealtimeApi";
import { useHotParams } from "@/hooks/useHotParams";
import { cn } from "@/lib/utils";

const SAT_GREEN = "#00D26A";
const AMBER = "#F59E0B";
const SKY = "#0EA5E9";
const VIOLET = "#7C3AED";
const SLATE = "#94A3B8";

/** Latency composition bar: block + context + inference + SOLA. */
function LatencyComposition({
  blockMs,
  inferMs,
  crossfadeMs,
  extraMs,
}: {
  blockMs: number;
  inferMs: number;
  crossfadeMs: number;
  extraMs: number;
}) {
  const parts = [
    { key: "缓冲", ms: blockMs, color: VIOLET },
    { key: "上下文", ms: extraMs, color: SLATE },
    { key: "推理", ms: inferMs, color: SAT_GREEN },
    { key: "SOLA", ms: crossfadeMs, color: AMBER },
  ];
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.ms), 0);
  if (total <= 0) {
    return <p className="text-[11px] text-muted-foreground/70">启动后可读取延迟构成。</p>;
  }
  return (
    <div className="space-y-2">
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        {parts.map((part) => {
          const width = (Math.max(0, part.ms) / total) * 100;
          if (width <= 0) return null;
          return (
            <span
              key={part.key}
              style={{ width: `${width}%`, backgroundColor: part.color }}
              title={`${part.key} ${Math.round(part.ms)} ms`}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {parts.map((part) => (
          <span
            key={part.key}
            className="flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400"
          >
            <span className="h-[7px] w-[7px] rounded-full" style={{ backgroundColor: part.color }} />
            {part.key}
            <span className="font-mono tabular-nums">{Math.round(part.ms)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

export function PerformancePanel({ api }: { api: ApiState }) {
  const status = api.status;
  const config = status?.config;
  const metrics = status?.metrics;
  const running = Boolean(status?.running);
  const { pick, set } = useHotParams(config, api.patch);

  const inferMs = metrics?.infer_time_ms ?? 0;
  const blockMs = config ? Math.round(config.block_time * 1000) : 0;
  const ratio = blockMs > 0 && inferMs > 0 ? inferMs / blockMs : 0;
  const sleeping = running && Boolean(metrics?.inference_sleeping);
  const overBudget = running && !sleeping && ratio > 1;
  const marginMs = blockMs - inferMs;

  const silenceSkip = Boolean(pick("silence_skip") ?? true);
  const silenceThreshold = pick("silence_threshold") ?? -55;
  const silenceHold = pick("silence_hold") ?? 1.5;
  const skipped = metrics?.sleep_skipped_blocks ?? 0;
  const wakes = metrics?.sleep_wake_count ?? 0;
  const peakDb = metrics?.input_peak_db ?? -120;

  const crossfadeMs = (config?.crossfade_length ?? 0) * 1000;
  const extraMs = (config?.extra_time ?? 0) * 1000;

  const barColor = sleeping ? SKY : overBudget ? AMBER : SAT_GREEN;
  const barPct = sleeping ? 0 : Math.min(100, Math.max(1.5, ratio * 100));

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      {/* ----------------------------------------------------------- left col */}
      <div className="space-y-5">
        <Card>
          <PanelHeader title="缓冲几何" badge={<StructuralBadge text="变更需重启音频流" />}>
            以下参数决定分块长度与上下文窗口；修改后音频流会自动重启以使新长度生效。
          </PanelHeader>
          <CardContent className="space-y-5">
            <LocalSliderField
              label="采样长度"
              tag="block_time"
              value={config?.block_time ?? 0.28}
              min={0.02}
              max={1.5}
              step={0.01}
              minLabel="0.02 s"
              maxLabel="1.50 s"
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
              minLabel="10 ms"
              maxLabel="150 ms"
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
              minLabel="0.05 s"
              maxLabel="5.00 s"
              format={(value) => `${value.toFixed(2)} s`}
              hint="送入模型的上下文长度，越长音色越稳定，但显存占用与首块开销越高。"
              onCommit={(value) => void api.apply({ extra_time: Number(value.toFixed(2)) })}
            />
          </CardContent>
        </Card>

        <Card>
          <PanelHeader title="推理硬件">服务端实际使用的设备与精度。</PanelHeader>
          <CardContent className="space-y-3">
            <dl className="grid grid-cols-2 gap-3">
              {[
                { label: "GPU", value: metrics?.gpu_name ?? "—" },
                { label: "设备", value: metrics?.device ?? "—" },
                { label: "精度", value: metrics?.is_half ? "fp16" : "fp32" },
                {
                  label: "采样率",
                  value: metrics?.samplerate
                    ? `${(metrics.samplerate / 1000).toFixed(1)} kHz`
                    : "—",
                },
              ].map((item) => (
                <div key={item.label} className="min-w-0 space-y-0.5">
                  <dt className="text-[10px] text-slate-500 dark:text-slate-400">{item.label}</dt>
                  <dd className="truncate font-mono text-[11.5px] text-foreground">{item.value}</dd>
                </div>
              ))}
            </dl>
            <div className="h-px w-full bg-border/70" />
            <p className="text-[11px] leading-relaxed text-muted-foreground/85">
              当前采样长度{" "}
              <span className="font-mono text-foreground">
                {(config?.block_time ?? 0).toFixed(2)} s
              </span>
              ，交叉淡化{" "}
              <span className="font-mono text-foreground">{crossfadeMs.toFixed(0)} ms</span>
              ，上下文{" "}
              <span className="font-mono text-foreground">
                {(config?.extra_time ?? 0).toFixed(2)} s
              </span>
              ，算法延迟合计{" "}
              <span className="font-mono text-foreground">{metrics?.delay_time_ms || "—"} ms</span>。
            </p>
          </CardContent>
        </Card>
      </div>

      {/* ---------------------------------------------------------- right col */}
      <div className="space-y-5">
        <Card>
          <PanelHeader title="推理预算">
            实测单块耗时与采样长度的比值，决定是否会出现欠载。
          </PanelHeader>
          <CardContent className="space-y-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                单块推理 / 预算
              </span>
              <span className="font-mono text-[13px] font-semibold tabular-nums">
                <span
                  className={cn(
                    sleeping
                      ? "text-sky-600 dark:text-sky-400"
                      : overBudget
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-emerald-600 dark:text-emerald-400",
                  )}
                >
                  {sleeping ? "休眠" : inferMs || "—"}
                </span>
                <span className="font-normal text-slate-500"> / {blockMs || "—"} ms</span>
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${barPct}%`, backgroundColor: barColor }}
              />
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground/85">
              {sleeping
                ? `当前处于静音休眠，GPU 已停止空推理（已跳过 ${skipped} 块）。`
                : overBudget
                  ? `实时因子约 ${ratio.toFixed(2)}，输出会断续。建议把采样长度提到 ${
                      Math.ceil((inferMs / 1000) * 20) / 20 + 0.05
                    } s 以上，或把额外推理时长降到 1.0 s。`
                  : running
                    ? `实时因子约 ${ratio.toFixed(2)}，余量 ${marginMs} ms。`
                    : "启动音频转换后可读取实测耗时。"}
            </p>

            <div className="h-px w-full bg-border/70" />

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">延迟构成</span>
              <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500">
                块长 + 上下文 + 推理 + SOLA
              </span>
            </div>
            <LatencyComposition
              blockMs={blockMs}
              inferMs={sleeping ? 0 : inferMs}
              crossfadeMs={crossfadeMs}
              extraMs={extraMs}
            />
          </CardContent>
        </Card>

        <Card>
          <PanelHeader
            title="静音休眠（省电）"
            badge={
              <Badge variant={sleeping ? "sky" : running ? "success" : "secondary"}>
                {sleeping ? "休眠中" : running ? "免重启 · 即时生效" : "待机"}
              </Badge>
            }
          >
            输入持续处于低电平时跳过 GPU 空推理；重新出现声音时以空白上下文重建，不拼接旧状态。
          </PanelHeader>
          <CardContent className="space-y-4">
            <SwitchField
              label="启用静音休眠"
              tag="silence_skip"
              checked={silenceSkip}
              hint="热参数，切换即时生效。仅作用于变声模式；监听模式始终直通。"
              onChange={(checked) => set("silence_skip", checked)}
            />
            <SliderField
              label="休眠触发阈值"
              tag="silence_threshold"
              value={silenceThreshold}
              min={-90}
              max={-20}
              step={1}
              minLabel="-90"
              maxLabel="-20"
              disabled={!silenceSkip}
              format={(value) => `${value.toFixed(0)} dBFS`}
              hint={`低于该值的 10 ms 子帧被判为静音，须连续保持 ${silenceHold.toFixed(1)} s 才进入休眠。`}
              onChange={(value) => set("silence_threshold", value)}
            />
            <SliderField
              label="静音保持时长"
              tag="silence_hold"
              value={silenceHold}
              min={0.2}
              max={10}
              step={0.1}
              minLabel="0.2 s"
              maxLabel="10 s"
              disabled={!silenceSkip}
              format={(value) => `${value.toFixed(1)} s`}
              hint="进入休眠前至少等待缓存尾音与 SOLA 缓冲排空，实际下限取该值与排空所需帧数的较大者。"
              onChange={(value) => set("silence_hold", value)}
            />

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 font-mono text-[10.5px] tabular-nums text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300">
              <span>
                10 ms 峰值 <span className="font-semibold">{peakDb.toFixed(1)}</span> dBFS
              </span>
              <span className="text-sky-400/80">|</span>
              <span>
                已跳过 <span className="font-semibold">{skipped}</span> 块
              </span>
              <span className="text-sky-400/80">|</span>
              <span>
                唤醒 <span className="font-semibold">{wakes}</span> 次
              </span>
            </div>
            <div className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground/85">
              <SleepBadge text="空闲 GPU 0%" />
              <span>
                唤醒时先以等长空白上下文填充，再接入新音频，避免把两段不连续语音当作相邻帧。
              </span>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
