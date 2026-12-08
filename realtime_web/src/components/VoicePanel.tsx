import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { ParamTag, SliderField } from "@/components/fields";
import {
  Card,
  CardContent,
  HotBadge,
  PanelHeader,
} from "@/components/panel";
import type { ApiState } from "@/hooks/useRealtimeApi";
import { useHotParams } from "@/hooks/useHotParams";
import type { F0Method, FunctionMode } from "@/lib/types";

const F0_OPTIONS: { value: F0Method; label: string; hint: string }[] = [
  { value: "rmvpe", label: "rmvpe · 推荐", hint: "精度与速度平衡" },
  { value: "fcpe", label: "fcpe · 更快", hint: "低音区略粗糙" },
  { value: "pm", label: "pm · 最省算力", hint: "噪声下易错" },
];

export function VoicePanel({ api }: { api: ApiState }) {
  const config = api.status?.config;
  const { pick, set } = useHotParams(config, api.patch);

  const pitch = pick("pitch") ?? 0;
  const formant = pick("formant") ?? 0;
  const indexRate = pick("index_rate") ?? 0;
  const rmsMixRate = pick("rms_mix_rate") ?? 0.5;
  const f0method = pick("f0method") ?? "rmvpe";
  const mode = pick("function") ?? "vc";

  return (
    <div className="space-y-5">
      <Card>
        <PanelHeader title="工作模式" tags={["function"]} badge={<HotBadge />}>
          变声模式下音频经模型推理；监听模式跳过推理，把输入直接送到输出，用于对照检查链路与增益。
        </PanelHeader>
        <CardContent>
          <Segmented<FunctionMode>
            tone="solid"
            className="w-full sm:w-auto"
            value={mode}
            options={[
              { value: "vc", label: "变声输出" },
              { value: "im", label: "仅监听输入" },
            ]}
            onChange={(next) => set("function", next)}
          />
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground/85">
            {mode === "vc"
              ? "输入经声码器重建后回送，端到端引入模型推理延迟。"
              : "输入直通输出，延迟仅剩缓冲与 SOLA，用于判断故障出在设备还是模型。"}
          </p>
        </CardContent>
      </Card>

      <Card>
        <PanelHeader title="常规" badge={<HotBadge />}>
          以下参数运行中实时生效，不会中断音频流。
        </PanelHeader>
        <CardContent className="space-y-5">
          <SliderField
            label="音调设置"
            tag="pitch"
            value={pitch}
            min={-16}
            max={16}
            step={1}
            minLabel="-16"
            maxLabel="+16"
            format={(value) => `${value > 0 ? "+" : ""}${value.toFixed(0)} 半音`}
            hint="男声转女声通常取 +12；变调只改音高基频，不改变共振峰。"
            onChange={(value) => set("pitch", value)}
          />
          <SliderField
            label="性别因子 / 声线粗细"
            tag="formant"
            value={formant}
            min={-2}
            max={2}
            step={0.05}
            minLabel="-2.0"
            maxLabel="+2.0"
            format={(value) => `${value > 0 ? "+" : ""}${value.toFixed(2)}`}
            hint="整体缩放共振峰频率；负值更浑厚，正值更明亮。"
            onChange={(value) => set("formant", value)}
          />
          <SliderField
            label="索引率"
            tag="index_rate"
            value={indexRate}
            min={0}
            max={1}
            step={0.01}
            minLabel="0.00"
            maxLabel="1.00"
            format={(value) => value.toFixed(2)}
            disabled={!config?.index_path}
            hint={
              config?.index_path
                ? "向检索到的训练集特征靠拢，过高会带入训练集语调；0 表示完全依赖模型自身。"
                : "未选择索引文件；先在「音色模型」中指定 .index 才能启用。"
            }
            onChange={(value) => set("index_rate", value)}
          />
          <SliderField
            label="响度因子"
            tag="rms_mix_rate"
            value={rmsMixRate}
            min={0}
            max={1}
            step={0.01}
            minLabel="0.00"
            maxLabel="1.00"
            format={(value) => value.toFixed(2)}
            hint="0 完全跟随输入包络，1 保留模型自身动态。"
            onChange={(value) => set("rms_mix_rate", value)}
          />

          <div className="h-px w-full bg-border/70" />

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Label className="text-[12.5px] font-medium text-slate-600 dark:text-slate-300">
                音高算法
              </Label>
              <ParamTag name="f0method" />
            </div>
            <Segmented<F0Method>
              className="w-full"
              value={f0method}
              options={F0_OPTIONS.map((option) => ({
                value: option.value,
                label: option.label,
                title: option.hint,
              }))}
              onChange={(next) => set("f0method", next)}
            />
            <p className="text-[11px] leading-relaxed text-muted-foreground/85">
              {F0_OPTIONS.find((option) => option.value === f0method)?.hint}。切换只影响基频提取，
              不重建缓冲。
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
