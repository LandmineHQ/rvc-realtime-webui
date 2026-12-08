import { useEffect, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { SelectField, SwitchField, ParamTag } from "@/components/fields";
import {
  Card,
  CardContent,
  PanelHeader,
  StructuralBadge,
} from "@/components/panel";
import type { ApiState } from "@/hooks/useRealtimeApi";
import type { AudioDevice, SampleRateType } from "@/lib/types";
import { RadioTower, RefreshCw } from "lucide-react";

const VBAN_INPUT = "rvc_vban_in.monitor";
const VBAN_OUTPUT = "rvc_vban_out";

function deviceLabel(device: AudioDevice): string {
  const channels =
    device.max_input_channels > 0
      ? `in ${device.max_input_channels}`
      : `out ${device.max_output_channels}`;
  const rate = device.default_samplerate
    ? `${(device.default_samplerate / 1000).toFixed(1)}k`
    : "?";
  return `${device.name} · ${channels} · ${rate}`;
}

function highlight(name: string | undefined): string | null {
  if (name === VBAN_INPUT) return "VBAN 输入（Voicemeeter 送出）";
  if (name === VBAN_OUTPUT) return "VBAN 输出（回送 Voicemeeter）";
  return null;
}

export function DevicePanel({
  api,
  onOpenVban,
}: {
  api: ApiState;
  onOpenVban?: () => void;
}) {
  const status = api.status;
  const config = status?.config;
  const devices = api.devices;
  const running = Boolean(status?.running);

  const hostapi = devices?.selected_hostapi ?? config?.sg_hostapi ?? "";
  const inputs = devices?.input_devices ?? [];
  const outputs = devices?.output_devices ?? [];

  // Keep the enumeration in sync with the host API the engine is using; without
  // this the lists are still those of PulseAudio after a host-API switch.
  const loadDevices = api.loadDevices;
  useEffect(() => {
    if (config?.sg_hostapi && devices && devices.selected_hostapi !== config.sg_hostapi) {
      void loadDevices(config.sg_hostapi);
    }
  }, [loadDevices, config?.sg_hostapi, devices]);

  const inputOptions = useMemo(
    () => inputs.map((device) => ({ value: device.name, label: deviceLabel(device) })),
    [inputs],
  );
  const outputOptions = useMemo(
    () => outputs.map((device) => ({ value: device.name, label: deviceLabel(device) })),
    [outputs],
  );

  const inputNote = highlight(config?.sg_input_device);
  const outputNote = highlight(config?.sg_output_device);

  const handleHostapi = (next: string) => {
    void api.loadDevices(next);
    void api.apply({ sg_hostapi: next });
  };

  return (
    <div className="space-y-5">
      <Card>
        <PanelHeader
          title="音频设备"
          tags={["sg_hostapi", "sg_input_device", "sg_output_device"]}
          badge={<StructuralBadge />}
          aside={
            <Button
              variant="outline"
              size="sm"
              disabled={api.busy || running}
              title={running ? "运行中无法重新扫描，请先停止转换" : undefined}
              onClick={() => void api.reloadDevices()}
            >
              <RefreshCw />
              重新扫描
            </Button>
          }
        >
          PulseAudio 主机 API 下选择 <span className="font-mono">rvc_vban_in.monitor</span> 与{" "}
          <span className="font-mono">rvc_vban_out</span> 即构成 VBAN 回路。
        </PanelHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label="主机 API"
              tag="sg_hostapi"
              value={hostapi}
              options={(devices?.hostapis ?? status?.hostapis ?? []).map((name) => ({
                value: name,
                label: name,
              }))}
              disabled={api.busy}
              onValueChange={handleHostapi}
              note="切换后设备列表按新主机 API 重新枚举。"
            />
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Label className="text-[12.5px] font-medium text-slate-600 dark:text-slate-300">
                  采样率来源
                </Label>
                <ParamTag name="sr_type" />
              </div>
              <Segmented<SampleRateType>
                className="w-full"
                value={config?.sr_type ?? "sr_model"}
                disabled={api.busy}
                options={[
                  { value: "sr_model", label: "模型采样率" },
                  { value: "sr_device", label: "设备采样率" },
                ]}
                onChange={(next) => void api.apply({ sr_type: next })}
              />
              <p className="text-[11px] leading-relaxed text-muted-foreground/85">
                当前流：
                {status?.metrics.samplerate ? `${status.metrics.samplerate} Hz` : "未启动"}
                {status?.metrics.channels ? ` · ${status.metrics.channels} 声道` : ""}
                {status?.running && config?.sr_type === "sr_device"
                  ? "（设备为 48 kHz，模型输出将二次重采样）"
                  : ""}
              </p>
            </div>
          </div>

          <SelectField
            label="输入设备（采集）"
            tag="sg_input_device"
            value={config?.sg_input_device ?? ""}
            options={inputOptions}
            placeholder="无可用输入设备"
            disabled={api.busy}
            onValueChange={(next) => void api.apply({ sg_input_device: next })}
            note={
              inputNote ? (
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <RadioTower className="h-3 w-3" />
                  {inputNote}
                </span>
              ) : (
                `推荐 ${VBAN_INPUT}`
              )
            }
          />

          <SelectField
            label="输出设备（回送）"
            tag="sg_output_device"
            value={config?.sg_output_device ?? ""}
            options={outputOptions}
            placeholder="无可用输出设备"
            disabled={api.busy}
            onValueChange={(next) => void api.apply({ sg_output_device: next })}
            note={
              outputNote ? (
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <RadioTower className="h-3 w-3" />
                  {outputNote}
                </span>
              ) : (
                `推荐 ${VBAN_OUTPUT}`
              )
            }
          />

          <SwitchField
            label="WASAPI 独占模式"
            tag="sg_wasapi_exclusive"
            hint="仅 Windows/WASAPI 主机 API 生效，Linux 下无效。"
            checked={Boolean(config?.sg_wasapi_exclusive)}
            disabled={api.busy || !hostapi.includes("WASAPI")}
            onChange={(checked) => void api.apply({ sg_wasapi_exclusive: checked })}
          />
        </CardContent>
      </Card>

      <Card>
        <PanelHeader
          title="VBAN 链路"
          aside={
            onOpenVban ? (
              <Button variant="outline" size="sm" onClick={onOpenVban}>
                <RadioTower />
                管理 VBAN
              </Button>
            ) : null
          }
        >
          当前 VBAN 链路摘要；修改 IP、端口、Stream 频道或查看诊断请前往 VBAN 页面。
        </PanelHeader>
        <CardContent className="space-y-3">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: "目标主机", value: status?.vban.voicemeeter_ip || "—" },
              { label: "接收端口", value: status?.vban.recv_port || "—" },
              { label: "发送端口", value: status?.vban.send_port || "—" },
              { label: "流名", value: status?.vban.send_stream || "—" },
            ].map((item) => (
              <div key={item.label} className="min-w-0 space-y-0.5">
                <dt className="text-[10px] text-slate-500 dark:text-slate-400">{item.label}</dt>
                <dd className="truncate font-mono text-[11.5px] text-foreground">{item.value}</dd>
              </div>
            ))}
          </dl>
          <div className="h-px w-full bg-border/70" />
          <p className="text-[11px] leading-relaxed text-muted-foreground/85">
            采集侧走 <span className="font-mono">rvc_vban_in</span> 的 monitor 源，回送侧写入{" "}
            <span className="font-mono">rvc_vban_out</span>；路由助手把{" "}
            <span className="font-mono">vban_session.*</span> 的播放流自动接到虚拟输入，无需手工{" "}
            <span className="font-mono">pw-link</span>。
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
