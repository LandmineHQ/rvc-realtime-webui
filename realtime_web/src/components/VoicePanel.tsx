import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { ParamTag, SliderField } from "@/components/fields";
import type { ApiState } from "@/hooks/useRealtimeApi";
import { useHotParams } from "@/hooks/useHotParams";
import type { F0Method, FunctionMode } from "@/lib/types";
import { cn } from "@/lib/utils";

const F0_OPTIONS: { value: F0Method; label: string; hint: string }[] = [
  { value: "rmvpe", label: "rmvpe", hint: "推荐，精度与速度平衡" },
  { value: "fcpe", label: "fcpe", hint: "更快，低音区略粗糙" },
  { value: "pm", label: "pm", hint: "最省算力，噪声下易错" },
];

const MODES: { value: FunctionMode; label: string; hint: string }[] = [
  { value: "vc", label: "变声输出", hint: "经模型转换后回送" },
  { value: "im", label: "仅监听输入", hint: "跳过推理直接直通" },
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
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            工作模式
            <ParamTag name="function" />
          </CardTitle>
          <CardDescription>
            变声模式下音频经模型推理；监听模式跳过推理，把输入直接送到输出，用于对照检查链路与增益。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-2 sm:grid-cols-2">
            {MODES.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => set("function", item.value)}
                className={cn(
                  "rounded-lg border px-3 py-2.5 text-left transition-colors",
                  mode === item.value
                    ? "border-primary/50 bg-primary/10"
                    : "border-border/60 bg-secondary/30 hover:bg-secondary/60",
                )}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      mode === item.value ? "bg-primary" : "bg-muted-foreground/40",
                    )}
                  />
                  <span className="text-xs font-medium text-foreground">{item.label}</span>
                  <span className="ml-auto font-mono text-[10px] text-muted-foreground/70">
                    {item.value}
                  </span>
                </div>
                <p className="mt-1 pl-3.5 text-[11px] leading-relaxed text-muted-foreground/80">
                  {item.hint}
                </p>
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>常规</CardTitle>
          <CardDescription>以下参数运行中实时生效，不会中断音频流。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <SliderField
            label="音调设置"
            tag="pitch"
            value={pitch}
            min={-16}
            max={16}
            step={1}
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
            format={(value) => value.toFixed(2)}
            hint="0 完全跟随输入包络，1 保留模型自身动态。"
            onChange={(value) => set("rms_mix_rate", value)}
          />

          <Separator />

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Label className="text-xs font-medium text-muted-foreground">音高算法</Label>
              <ParamTag name="f0method" />
            </div>
            <RadioGroup
              className="grid gap-2 sm:grid-cols-3"
              value={f0method}
              onValueChange={(next) => set("f0method", next as F0Method)}
            >
              {F0_OPTIONS.map((option) => (
                <label
                  key={option.value}
                  htmlFor={`f0-${option.value}`}
                  className="flex cursor-pointer items-start gap-2 rounded-lg border border-border/60 bg-secondary/30 px-3 py-2.5 transition-colors hover:bg-secondary/60"
                >
                  <RadioGroupItem id={`f0-${option.value}`} value={option.value} className="mt-0.5" />
                  <span className="space-y-0.5">
                    <span className="block font-mono text-xs text-foreground">{option.label}</span>
                    <span className="block text-[11px] leading-relaxed text-muted-foreground/80">
                      {option.hint}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
