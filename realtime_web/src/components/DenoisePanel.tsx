import { SliderField, SwitchField } from "@/components/fields";
import {
  Card,
  CardContent,
  HotBadge,
  PanelHeader,
} from "@/components/panel";
import type { ApiState } from "@/hooks/useRealtimeApi";
import { useHotParams } from "@/hooks/useHotParams";
import { ArrowRight, Waves } from "lucide-react";
import { cn } from "@/lib/utils";

/** One stage in the denoise chain strip, mirroring `feature-realtime-voice.svg`. */
function Stage({
  index,
  name,
  enabled,
  detail,
}: {
  index: number;
  name: string;
  enabled: boolean;
  detail: string;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span
        className={cn(
          "grid h-5 w-5 shrink-0 place-items-center rounded-full font-mono text-[10px] font-semibold",
          enabled
            ? "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300"
            : "bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500",
        )}
      >
        {index}
      </span>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[11.5px] font-medium text-foreground">{name}</span>
          <span
            className={cn(
              "shrink-0 rounded-full px-1.5 py-[1px] text-[9px] font-medium",
              enabled
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400",
            )}
          >
            {enabled ? "已启用" : "关闭"}
          </span>
        </div>
        <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
          {detail}
        </div>
      </div>
    </div>
  );
}

export function DenoisePanel({ api }: { api: ApiState }) {
  const config = api.status?.config;
  const { pick, set } = useHotParams(config, api.patch);

  const threhold = pick("threhold") ?? -60;
  const inputOn = Boolean(pick("I_noise_reduce"));
  const outputOn = Boolean(pick("O_noise_reduce"));
  const gateOff = threhold <= -60;
  const mode = pick("function") ?? "vc";
  const activeStages = Number(!gateOff) + Number(inputOn) + Number(outputOn);

  return (
    <div className="space-y-5">
      <Card>
        <PanelHeader
          title="降噪"
          tags={["threhold", "I_noise_reduce", "O_noise_reduce"]}
          badge={<HotBadge />}
        >
          噪声门在推理前屏蔽静音帧，输入/输出降噪为谱门限滤波。三者均为热参数，调整不中断音频流。
        </PanelHeader>
        <CardContent className="space-y-4">
          <SliderField
            label="响应阈值（噪声门）"
            tag="threhold"
            value={threhold}
            min={-60}
            max={0}
            step={1}
            minLabel="-60 dB"
            maxLabel="0 dB"
            format={(value) => (value <= -60 ? "关闭" : `${value.toFixed(0)} dB`)}
            hint="低于该门限的 10 ms 帧被置零，可抑制底噪被模型放大；−60 dB 表示不启用。"
            onChange={(value) => set("threhold", value)}
          />

          <div className="h-px w-full bg-border/70" />

          <div className="grid gap-3 sm:grid-cols-2">
            <SwitchField
              label="输入降噪"
              tag="I_noise_reduce"
              hint="对采集信号做谱门限降噪；启用后算法延迟增加至多 40 ms。"
              checked={inputOn}
              onChange={(checked) => set("I_noise_reduce", checked)}
            />
            <SwitchField
              label="输出降噪"
              tag="O_noise_reduce"
              hint="对推理结果再滤一次，抑制合成器底噪与齿音毛刺；不影响延迟。"
              checked={outputOn}
              onChange={(checked) => set("O_noise_reduce", checked)}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <PanelHeader
          title="当前组合"
          badge={
            <span className="rounded-full bg-slate-100 px-2 py-[2px] font-mono text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {activeStages} / 3 启用
            </span>
          }
        >
          三项串联后的处理顺序与生效状态。
        </PanelHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3 rounded-xl border border-border bg-slate-50/60 px-3 py-2.5 dark:bg-slate-900/40 lg:flex-nowrap">
            <Stage
              index={1}
              name="噪声门"
              enabled={!gateOff}
              detail={gateOff ? "threhold = -60 dB" : `${threhold.toFixed(0)} dBFS 门限`}
            />
            <ArrowRight className="hidden h-3 w-3 shrink-0 text-slate-300 dark:text-slate-600 lg:block" />
            <Stage
              index={2}
              name="输入降噪"
              enabled={inputOn}
              detail={inputOn ? "谱门限 · 交叉淡化" : "直通"}
            />
            <ArrowRight className="hidden h-3 w-3 shrink-0 text-slate-300 dark:text-slate-600 lg:block" />
            <Stage
              index={3}
              name="输出降噪"
              enabled={mode === "vc" && outputOn}
              detail={
                mode !== "vc" ? "监听模式下不经过" : outputOn ? "谱门限 · 仅变声模式" : "直通"
              }
            />
          </div>
          <div className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground/85">
            <Waves className="mt-[2px] h-3.5 w-3.5 shrink-0" />
            <span>
              全部关闭时链路为纯直通，适合排查设备与增益问题。
              {mode !== "vc" ? "当前为监听模式，输出降噪不参与链路。" : ""}
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
