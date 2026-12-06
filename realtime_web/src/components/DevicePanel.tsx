import { useEffect, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { SelectField, SwitchField } from "@/components/fields";
import type { ApiState } from "@/hooks/useRealtimeApi";
import type { AudioDevice } from "@/lib/types";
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
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div className="space-y-1">
            <CardTitle>音频设备</CardTitle>
            <CardDescription>
              PulseAudio 主机 API 下选择 <span className="font-mono">rvc_vban_in.monitor</span> 与{" "}
              <span className="font-mono">rvc_vban_out</span> 即构成 VBAN 回路。
            </CardDescription>
          </div>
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
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label="主机 API"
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
              <Label className="text-xs font-medium text-muted-foreground">采样率来源</Label>
              <RadioGroup
                className="flex gap-4 pt-1.5"
                value={config?.sr_type ?? "sr_model"}
                disabled={api.busy}
                onValueChange={(next) =>
                  void api.apply({ sr_type: next as "sr_model" | "sr_device" })
                }
              >
                <div className="flex items-center gap-2">
                  <RadioGroupItem id="sr-model" value="sr_model" />
                  <Label htmlFor="sr-model" className="text-xs">
                    模型采样率
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem id="sr-device" value="sr_device" />
                  <Label htmlFor="sr-device" className="text-xs">
                    设备采样率
                  </Label>
                </div>
              </RadioGroup>
              <p className="text-[11px] leading-relaxed text-muted-foreground/70">
                当前流：{status?.metrics.samplerate ? `${status.metrics.samplerate} Hz` : "未启动"}
                {status?.metrics.channels ? ` · ${status.metrics.channels} 声道` : ""}
                {status?.running && config?.sr_type === "sr_device"
                  ? "（设备为 48 kHz，模型输出将二次重采样）"
                  : ""}
              </p>
            </div>
          </div>

          <SelectField
            label="输入设备（采集）"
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
            hint="仅 Windows/WASAPI 主机 API 生效，Linux 下无效。"
            checked={Boolean(config?.sg_wasapi_exclusive)}
            disabled={api.busy || !hostapi.includes("WASAPI")}
            onChange={(checked) => void api.apply({ sg_wasapi_exclusive: checked })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div className="space-y-1">
            <CardTitle>VBAN 链路</CardTitle>
            <CardDescription>
              当前 VBAN 链路摘要；修改 IP、端口、Stream 频道或查看诊断请前往 VBAN 页面。
            </CardDescription>
          </div>
          {onOpenVban ? (
            <Button variant="outline" size="sm" onClick={onOpenVban}>
              <RadioTower />
              管理 VBAN
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-3 text-[11px] sm:grid-cols-4">
            {[
              { label: "目标主机", value: status?.vban.voicemeeter_ip || "—" },
              { label: "接收端口", value: status?.vban.recv_port || "—" },
              { label: "发送端口", value: status?.vban.send_port || "—" },
              { label: "流名", value: status?.vban.send_stream || "—" },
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
            采集侧走 <span className="font-mono">rvc_vban_in</span> 的 monitor 源，回送侧写入{" "}
            <span className="font-mono">rvc_vban_out</span>；路由助手把 <span className="font-mono">vban_session.*</span>{" "}
            的播放流自动接到虚拟输入，无需手工 <span className="font-mono">pw-link</span>。
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
