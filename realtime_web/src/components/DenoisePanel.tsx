import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { SliderField, SwitchField } from "@/components/fields";
import type { ApiState } from "@/hooks/useRealtimeApi";
import { useHotParams } from "@/hooks/useHotParams";
import { Waves } from "lucide-react";

export function DenoisePanel({ api }: { api: ApiState }) {
  const config = api.status?.config;
  const { pick, set } = useHotParams(config, api.patch);

  const threhold = pick("threhold") ?? -60;
  const inputOn = Boolean(pick("I_noise_reduce"));
  const outputOn = Boolean(pick("O_noise_reduce"));
  const gateOff = threhold <= -60;

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle>降噪</CardTitle>
          <CardDescription>
            噪声门在推理前屏蔽静音帧，输入/输出降噪为谱门限滤波。三者均为热参数，调整不中断音频流。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <SliderField
            label="响应阈值（噪声门）"
            value={threhold}
            min={-60}
            max={0}
            step={1}
            format={(value) => (value <= -60 ? "关闭" : `${value.toFixed(0)} dB`)}
            hint="低于该门限的 10 ms 帧被置零，可抑制底噪被模型放大；−60 dB 表示不启用。"
            onChange={(value) => set("threhold", value)}
          />

          <Separator />

          <div className="grid gap-3 sm:grid-cols-2">
            <SwitchField
              label="输入降噪"
              hint="对采集信号做谱门限降噪，可减少把环境噪声送进模型；启用后算法延迟增加至多 40 ms。"
              checked={inputOn}
              onChange={(checked) => set("I_noise_reduce", checked)}
            />
            <SwitchField
              label="输出降噪"
              hint="对推理结果再滤一次，抑制合成器底噪与齿音毛刺；不影响延迟。"
              checked={outputOn}
              onChange={(checked) => set("O_noise_reduce", checked)}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>当前组合</CardTitle>
          <CardDescription>三项串联后的处理顺序与生效状态。</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="space-y-2 text-[11px] leading-relaxed text-muted-foreground">
            <li className="flex items-start gap-2">
              <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-secondary text-[9px] font-medium text-foreground">
                1
              </span>
              <span>
                噪声门 <span className="font-mono text-foreground">{gateOff ? "关闭" : `${threhold.toFixed(0)} dB`}</span>
                ：逐帧判定，仅在门限以上才继续送入后续环节。
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-secondary text-[9px] font-medium text-foreground">
                2
              </span>
              <span>
                输入降噪{" "}
                <span className="font-mono text-foreground">{inputOn ? "开启" : "关闭"}</span>
                ：作用于 48 kHz 采集缓冲，交叉淡化窗口避免块边界突变。
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-secondary text-[9px] font-medium text-foreground">
                3
              </span>
              <span>
                输出降噪{" "}
                <span className="font-mono text-foreground">{outputOn ? "开启" : "关闭"}</span>
                ：仅 VC 模式生效，IM 模式直通。
              </span>
            </li>
          </ol>
          <div className="mt-3 flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
            <Waves className="h-3.5 w-3.5" />
            <span>
              全部关闭时链路为纯直通，适合排查设备与增益问题。
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
