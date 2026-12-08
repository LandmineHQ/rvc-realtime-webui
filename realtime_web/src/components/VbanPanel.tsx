import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { ParamTag, SelectField, type SelectOption } from "@/components/fields";
import { VbanMonitorView } from "@/components/VbanMonitorView";
import { api, ApiError } from "@/lib/client";
import type { ApiState } from "@/hooks/useRealtimeApi";
import type {
  VbanCheckStatus,
  VbanConfig,
  VbanResponse,
  VbanUpdateResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Loader2,
  Network,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Stethoscope,
  XCircle,
} from "lucide-react";

const FORMAT_OPTIONS: SelectOption[] = [
  { value: "S16LE", label: "S16LE · 16 位整数" },
  { value: "S24LE", label: "S24LE · 24 位整数" },
  { value: "F32LE", label: "F32LE · 32 位浮点" },
];

const SAMPLE_RATE_OPTIONS: SelectOption[] = [
  { value: "44100", label: "44100 Hz" },
  { value: "48000", label: "48000 Hz" },
  { value: "96000", label: "96000 Hz" },
];

const CHANNEL_OPTIONS: SelectOption[] = [
  { value: "1", label: "1 · 单声道" },
  { value: "2", label: "2 · 立体声" },
];

type FormState = Record<keyof VbanConfig, string>;

/* ------------------------------------------------------------------ *
 * Net Quality presets
 *
 * Voicemeeter's "Net Quality" is the depth of the *receive* jitter buffer
 * on the VBAN side: 512 / 1024 / 2048 / 4096 / 8192 samples. It is not a
 * transmit burst period. PipeWire maps it onto `sess.latency.msec`, so the
 * millisecond value follows the stream sample rate.
 *
 * The transmit side is bounded independently: `vban.h` fixes the payload at
 * VBAN_PROTOCOL_MAX_SIZE = 1464 B and module-vban clamps one packet to
 * min(256, floor(mtu / stride)) samples, where mtu defaults to 1500. With
 * 48 kHz stereo S16LE that is always 256 samples / 5.33 ms / 187.5 pps, so
 * every preset pins the transmit window to the smallest range that still
 * yields a full 256-sample packet.
 * ------------------------------------------------------------------ */
type NetQualityId = "optimal" | "fast" | "medium" | "slow" | "very_slow";
type NetQualitySelection = NetQualityId | "custom";

const PRESET_SEND_MIN_PTIME = 2;
const PRESET_SEND_MAX_PTIME = 6;
const PIPEWIRE_VBAN_MTU = 1500;
const VBAN_MAX_SAMPLES = 256;

const FORMAT_BYTES: Record<string, number> = { S16LE: 2, S24LE: 3, F32LE: 4 };

interface NetQualityPreset {
  id: NetQualityId;
  name: string;
  zhLabel: string;
  samples: number;
  scenario: string;
  recommended?: boolean;
}

const NET_QUALITY_PRESETS: NetQualityPreset[] = [
  {
    id: "optimal",
    name: "Optimal",
    zhLabel: "极速",
    samples: 512,
    scenario: "万兆有线直连，追求最低往返延迟",
  },
  {
    id: "fast",
    name: "Fast",
    zhLabel: "快速",
    samples: 1024,
    scenario: "千兆有线局域网，日常首选",
    recommended: true,
  },
  {
    id: "medium",
    name: "Medium",
    zhLabel: "均衡",
    samples: 2048,
    scenario: "混合交换机或轻度无线抖动",
  },
  {
    id: "slow",
    name: "Slow",
    zhLabel: "稳定",
    samples: 4096,
    scenario: "Wi-Fi 拥塞或长路径路由",
  },
  {
    id: "very_slow",
    name: "Very Slow",
    zhLabel: "最高容错",
    samples: 8192,
    scenario: "严重抖动，牺牲延迟换稳定",
  },
];

/** 512 samples @48 kHz = 10.67 ms；后端校验域为 5–200 ms。 */
function presetRecvMs(samples: number, sampleRate: number): number {
  const rate = sampleRate > 0 ? sampleRate : 48000;
  return Math.min(200, Math.max(5, Math.round((samples * 1000) / rate)));
}

function detectNetQuality(config: VbanConfig): NetQualitySelection {
  if (
    config.send_min_ptime !== PRESET_SEND_MIN_PTIME ||
    config.send_max_ptime !== PRESET_SEND_MAX_PTIME
  ) {
    return "custom";
  }
  for (const preset of NET_QUALITY_PRESETS) {
    if (config.recv_latency_ms === presetRecvMs(preset.samples, config.sample_rate)) {
      return preset.id;
    }
  }
  return "custom";
}

interface EffectivePacket {
  valid: boolean;
  /** Samples per UDP packet the module will actually emit. */
  psamples: number;
  packetMs: number;
  pps: number;
  /** Hard ceiling imposed by min(256, floor(mtu / stride)). */
  capSamples: number;
  capMs: number;
  /** The packet is smaller than the ceiling because max-ptime is too short. */
  shortWindow: boolean;
  /** max-ptime exceeds the ceiling, so PipeWire will silently clamp it. */
  overCap: boolean;
  /** Smallest max-ptime (ms, 0.1 ms resolution) that reaches the ceiling. */
  requiredMaxPtimeMs: number;
}

/** Mirrors `setup_stream()` in src/modules/module-vban/stream.c. */
function computeEffectivePacket(
  minPtime: number,
  maxPtime: number,
  sampleRate: number,
  channels: number,
  format: string,
): EffectivePacket {
  const rate = sampleRate > 0 ? sampleRate : 48000;
  const ch = channels > 0 ? channels : 2;
  const stride = ch * (FORMAT_BYTES[format] ?? 2);
  const mtuByStride = Math.floor(PIPEWIRE_VBAN_MTU / stride);
  const capSamples = Math.min(VBAN_MAX_SAMPLES, mtuByStride);
  const ok = minPtime >= 1 && minPtime <= 50 && maxPtime >= minPtime && maxPtime <= 50;

  const minSamples = Math.floor((minPtime * rate) / 1000);
  const maxSamples = Math.min(VBAN_MAX_SAMPLES, Math.floor((maxPtime * rate) / 1000));
  const rawPsamples = Math.min(
    Math.max(mtuByStride, minSamples > 0 ? minSamples : 1),
    maxSamples > 0 ? maxSamples : 1,
  );
  const psamples = Math.min(capSamples, rawPsamples);
  const shortWindow = psamples < capSamples;
  const capMs = (capSamples * 1000) / rate;
  const overCap = maxPtime > Math.ceil(capMs);

  return {
    valid: ok,
    psamples,
    packetMs: (psamples * 1000) / rate,
    pps: rate / psamples,
    capSamples,
    capMs,
    shortWindow,
    overCap,
    requiredMaxPtimeMs: Math.ceil(capMs * 10) / 10,
  };
}

function toForm(config: VbanConfig): FormState {
  return {
    voicemeeter_ip: config.voicemeeter_ip,
    local_ip: config.local_ip,
    allow_ip: config.allow_ip,
    recv_port: String(config.recv_port),
    send_port: String(config.send_port),
    recv_stream: config.recv_stream,
    send_stream: config.send_stream,
    sample_rate: String(config.sample_rate),
    channels: String(config.channels),
    format: config.format,
    recv_latency_ms: String(config.recv_latency_ms),
    send_min_ptime: String(config.send_min_ptime),
    send_max_ptime: String(config.send_max_ptime),
  };
}

function toPayload(form: FormState): Partial<VbanConfig> {
  const num = (value: string) => Number.parseInt(value.trim(), 10);
  return {
    voicemeeter_ip: form.voicemeeter_ip.trim(),
    local_ip: form.local_ip.trim(),
    allow_ip: form.allow_ip.trim(),
    recv_port: num(form.recv_port),
    send_port: num(form.send_port),
    recv_stream: form.recv_stream.trim(),
    send_stream: form.send_stream.trim(),
    sample_rate: num(form.sample_rate),
    channels: num(form.channels),
    format: form.format as VbanConfig["format"],
    recv_latency_ms: num(form.recv_latency_ms),
    send_min_ptime: num(form.send_min_ptime),
    send_max_ptime: num(form.send_max_ptime),
  };
}

function describe(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

/** navigator.clipboard is unavailable over plain http on a LAN address. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const holder = document.createElement("textarea");
    holder.value = text;
    holder.setAttribute("readonly", "");
    holder.style.position = "fixed";
    holder.style.opacity = "0";
    document.body.appendChild(holder);
    holder.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(holder);
    return ok;
  } catch {
    return false;
  }
}

const CHECK_TONE: Record<VbanCheckStatus, { icon: typeof CheckCircle2; className: string }> = {
  ok: { icon: CheckCircle2, className: "text-emerald-600 dark:text-emerald-400" },
  warn: { icon: AlertTriangle, className: "text-amber-600 dark:text-amber-400" },
  error: { icon: XCircle, className: "text-destructive" },
};

type VbanTab = "status" | "config";

function ServiceRow({ name, state }: { name: string; state: { active: string; enabled: string } }) {
  const active = state.active === "active";
  return (
    <div className="flex items-center gap-2 text-[11px]">
      <span
        className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          active ? "bg-emerald-500" : "bg-destructive",
        )}
      />
      <span className="truncate font-mono text-muted-foreground">
        {name.replace(".service", "")}
      </span>
      <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground/70">
        {state.active}
        {state.enabled !== "enabled" ? ` · ${state.enabled}` : ""}
      </span>
    </div>
  );
}

function Field({
  label,
  tag,
  hint,
  children,
}: {
  label: string;
  tag?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
        {tag ? <ParamTag name={tag} /> : null}
      </div>
      {children}
      {hint ? <p className="text-[11px] leading-relaxed text-muted-foreground/70">{hint}</p> : null}
    </div>
  );
}

export function VbanPanel({ api: state }: { api: ApiState }) {
  const [tab, setTab] = useState<VbanTab>("status");
  const [snapshot, setSnapshot] = useState<VbanResponse | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [netQuality, setNetQuality] = useState<NetQualitySelection>("fast");

  const load = useCallback(async (options?: { keepDraft?: boolean }) => {
    setLoading(true);
    try {
      const next = await api.vban();
      setSnapshot(next);
      if (!options?.keepDraft) {
        setForm(toForm(next.config));
        setNetQuality(detectNetQuality(next.config));
        setDirty(false);
      }
      setError(null);
    } catch (err) {
      setError(`读取 VBAN 状态失败：${describe(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const update = (key: keyof VbanConfig, value: string) => {
    setForm((current) => (current ? { ...current, [key]: value } : current));
    setDirty(true);
  };

  /** Selecting a preset only writes the three numeric fields, then flags dirty. */
  const handleSelectNetQuality = (next: NetQualitySelection) => {
    if (next === "custom") {
      setNetQuality("custom");
      return;
    }
    const preset = NET_QUALITY_PRESETS.find((item) => item.id === next);
    if (!preset) return;
    const rate = Number.parseInt(form?.sample_rate ?? "48000", 10) || 48000;
    const nextRecv = String(presetRecvMs(preset.samples, rate));
    const nextMin = String(PRESET_SEND_MIN_PTIME);
    const nextMax = String(PRESET_SEND_MAX_PTIME);
    setNetQuality(next);
    if (!form) return;
    if (
      form.recv_latency_ms === nextRecv &&
      form.send_min_ptime === nextMin &&
      form.send_max_ptime === nextMax
    ) {
      return;
    }
    setForm((current) =>
      current
        ? {
            ...current,
            recv_latency_ms: nextRecv,
            send_min_ptime: nextMin,
            send_max_ptime: nextMax,
          }
        : current,
    );
    setDirty(true);
  };

  /** The buffer depth is expressed in samples, so the ms value tracks the rate. */
  const handleSampleRateChange = (next: string) => {
    const rate = Number.parseInt(next, 10) || 48000;
    setForm((current) => {
      if (!current) return current;
      const updated = { ...current, sample_rate: next };
      if (netQuality !== "custom") {
        const preset = NET_QUALITY_PRESETS.find((item) => item.id === netQuality);
        if (preset) updated.recv_latency_ms = String(presetRecvMs(preset.samples, rate));
      }
      return updated;
    });
    setDirty(true);
  };

  const sampleRateNum = Number.parseInt(form?.sample_rate ?? "48000", 10) || 48000;
  const channelsNum = Number.parseInt(form?.channels ?? "2", 10) || 2;
  const effective = useMemo(
    () =>
      computeEffectivePacket(
        Number.parseInt(form?.send_min_ptime ?? "0", 10) || 0,
        Number.parseInt(form?.send_max_ptime ?? "0", 10) || 0,
        sampleRateNum,
        channelsNum,
        form?.format ?? "S16LE",
      ),
    [form?.send_min_ptime, form?.send_max_ptime, sampleRateNum, channelsNum, form?.format],
  );
  const recvMsNum = Number.parseInt(form?.recv_latency_ms ?? "0", 10) || 0;
  const recvValid = recvMsNum >= 5 && recvMsNum <= 200;


  const self = snapshot?.self_info;
  const connections = snapshot?.connections;
  const diagnostics = snapshot?.diagnostics;
  const config = snapshot?.config;

  // The status tab carries a saturated health dot fed by the 1 s sampler.
  const health = state.status?.vban_health;
  const healthLight = health?.traffic_light ?? "idle";
  const healthDot =
    healthLight === "green"
      ? "bg-[#00D26A]"
      : healthLight === "red"
        ? "bg-[#FF1E38]"
        : "bg-muted-foreground/40";

  const lanAddresses = self?.lan_addresses ?? [];
  const primaryAddress = lanAddresses[0] ?? "";
  const endpoint = primaryAddress ? `${primaryAddress}:${config?.recv_port ?? 6980}` : "";

  const localIpOptions = useMemo<SelectOption[]>(() => {
    const options: SelectOption[] = [{ value: "0.0.0.0", label: "0.0.0.0 · 所有网卡" }];
    for (const item of self?.interfaces ?? []) {
      if (item.loopback) continue;
      options.push({
        value: item.address,
        label: `${item.address}/${item.prefix} · ${item.name}`,
      });
    }
    return options;
  }, [self?.interfaces]);

  const nodes = Object.entries(connections?.nodes ?? {});
  const sinks = nodes.filter(([name]) => !name.endsWith(".monitor"));
  const sessions = connections?.sessions ?? [];
  const checks = diagnostics?.checks ?? [];
  const routeLog = connections?.route_log ?? [];

  const handleCopy = async (text: string, label: string) => {
    const ok = await copyText(text);
    setCopied(ok ? label : null);
    if (!ok) setError("浏览器拒绝了剪贴板访问，请手工复制。");
  };

  const handleReset = () => {
    if (!config) return;
    setForm(toForm(config));
    setNetQuality(detectNetQuality(config));
    setDirty(false);
    setNotice("已恢复为当前生效值");
  };

  const handleSave = async () => {
    if (!form) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result: VbanUpdateResponse = await api.updateVban(toPayload(form));
      setSnapshot(result);
      setForm(toForm(result.config));
      setNetQuality(detectNetQuality(result.config));
      setDirty(false);
      const parts = ["VBAN 配置已写入并重载 PipeWire"];
      if (result.was_running) {
        parts.push(result.restored ? "变声流已自动恢复" : "变声流未能自动恢复，请在顶部重新启动");
      }
      if (!result.systemctl_ok) parts.push("systemd 重载返回非零退出码");
      setNotice(parts.join("；"));
      if (result.restore_error) setError(`恢复音频流失败：${result.restore_error}`);
      if (result.systemctl_output) setError(result.systemctl_output);
      await state.refreshStatus();
      await state.loadDevices();
    } catch (err) {
      setError(describe(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDiagnose = async () => {
    setDiagnosing(true);
    setError(null);
    try {
      const next = await api.diagnoseVban();
      setSnapshot((current) =>
        current ? { ...next, config: current.config } : next,
      );
      if (form && !dirty) {
        setForm(toForm(next.config));
        setNetQuality(detectNetQuality(next.config));
      }
      const issues = next.diagnostics.errors + next.diagnostics.warnings;
      setNotice(
        issues === 0
          ? "诊断完成：全部检查通过"
          : `诊断完成：${next.diagnostics.errors} 项错误、${next.diagnostics.warnings} 项警告`,
      );
    } catch (err) {
      setError(`诊断失败：${describe(err)}`);
    } finally {
      setDiagnosing(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Tabs mirror `feature-vban-monitor.svg`: violet pill for the selected
          panel, saturated health dot and the live uptime figure inline. */}
      <div className="flex items-center gap-2 border-b border-border">
        <button
          type="button"
          onClick={() => setTab("status")}
          className={cn(
            "-mb-px flex items-center gap-2 rounded-t-lg border border-b-0 px-3.5 py-2 text-[12px] font-medium transition-colors",
            tab === "status"
              ? "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-300"
              : "border-transparent text-slate-500 hover:text-foreground dark:text-slate-400",
          )}
        >
          <span className={cn("h-[7px] w-[7px] rounded-full", healthDot)} />
          <span className={tab === "status" ? "font-semibold" : undefined}>状态监控</span>
          <span
            className={cn(
              "font-mono text-[10px] tabular-nums",
              tab === "status" ? "text-emerald-700 dark:text-emerald-400" : "text-slate-400",
            )}
          >
            {health ? `${health.uptime_pct.toFixed(1)}%` : "—"}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setTab("config")}
          className={cn(
            "-mb-px rounded-t-lg border border-b-0 px-3.5 py-2 text-[12px] font-medium transition-colors",
            tab === "config"
              ? "border-violet-200 bg-violet-50 font-semibold text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-300"
              : "border-transparent text-slate-500 hover:text-foreground dark:text-slate-400",
          )}
        >
          配置与诊断
        </button>
      </div>

      {tab === "status" ? <VbanMonitorView api={state} /> : null}

      {tab === "config" ? (
        <>
      {error ? (
        <div className="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-[11px] leading-relaxed text-destructive whitespace-pre-wrap">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-[11px] leading-relaxed text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      ) : null}

      {/* ------------------------------------------------ 卡片 1：本机与连接信息 */}
      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div className="space-y-1">
            <CardTitle>本机与连接</CardTitle>
            <CardDescription>
              本机地址、UDP 监听、虚拟音频节点与当前 VBAN 来流。
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void load({ keepDraft: dirty })}
          >
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            刷新
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-0.5">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
                主机名
              </div>
              <div className="truncate font-mono text-xs">{self?.hostname ?? "—"}</div>
            </div>
            <div className="space-y-0.5">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
                局域网地址
              </div>
              <div className="flex items-center gap-1.5">
                <span className="truncate font-mono text-xs">
                  {lanAddresses.length > 0 ? lanAddresses.join(", ") : "未检测到"}
                </span>
                {endpoint ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5"
                    title={`复制 ${endpoint}`}
                    onClick={() => void handleCopy(endpoint, endpoint)}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                ) : null}
              </div>
              {copied ? (
                <div className="text-[10px] text-emerald-600 dark:text-emerald-400">
                  已复制 {copied}
                </div>
              ) : null}
            </div>
            <div className="space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
                UDP 监听
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant={self?.listening ? "success" : "destructive"}>
                  {self?.listening ? "监听中" : "未监听"}
                </Badge>
                <span className="font-mono text-[11px] text-muted-foreground">
                  :{config?.recv_port ?? "—"}
                </span>
              </div>
              <div className="truncate font-mono text-[10px] text-muted-foreground/70">
                {(self?.listeners ?? []).map((item) => item.process || item.local).join(", ") ||
                  "无进程"}
              </div>
            </div>
          </div>

          <Separator />

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground/70">
                <Network className="h-3 w-3" />
                虚拟音频节点
              </div>
              {sinks.length === 0 ? (
                <p className="text-[11px] text-muted-foreground/70">未检测到 rvc_vban 节点</p>
              ) : (
                <div className="space-y-1.5">
                  {sinks.map(([name, node]) => (
                    <div key={name} className="flex items-center gap-2 text-[11px]">
                      <span className="truncate font-mono">{name}</span>
                      <Badge variant="outline" className="shrink-0 text-[10px]">
                        {node.kind}
                      </Badge>
                      <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground/70">
                        {node.format} · {node.state}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
                用户级服务
              </div>
              <div className="space-y-1">
                {Object.entries(self?.services ?? {}).map(([name, item]) => (
                  <ServiceRow key={name} name={name} state={item} />
                ))}
              </div>
            </div>
          </div>

          <Separator />

          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground/70">
              <Radio className="h-3 w-3" />
              活跃来流
            </div>
            {sessions.length === 0 ? (
              <p className="text-[11px] leading-relaxed text-muted-foreground/70">
                尚未收到来自 {config?.voicemeeter_ip ?? "Voicemeeter"} 的 VBAN 流；请在
                Voicemeeter 的 Stream Out 中将目标指向 {endpoint || "本机 IP:端口"}，频道名
                <span className="font-mono"> {config?.recv_stream ?? "Stream1"}</span>。
              </p>
            ) : (
              <div className="space-y-1.5">
                {sessions.map((item) => (
                  <div
                    key={item.node}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-secondary/40 px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="font-mono">{item.stream}</span>
                    <span className="text-muted-foreground">←</span>
                    <span className="font-mono text-muted-foreground">
                      {item.peer_ip}:{item.peer_port}
                    </span>
                    <Badge variant="outline" className="text-[10px]">
                      {item.state}
                    </Badge>
                    <Badge
                      variant={item.routed ? "success" : "warning"}
                      className="ml-auto text-[10px]"
                    >
                      {item.routed ? "已路由" : "未路由"}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* ------------------------------------------------------ 卡片 2：VBAN 配置 */}
      <Card>
        <CardHeader>
          <CardTitle>VBAN 配置</CardTitle>
          <CardDescription>
            写入 <span className="font-mono">vban.env</span> 与用户级 PipeWire drop-in（
            <span className="font-mono">~/.config/pipewire/pipewire.conf.d/</span>
            ），保存后立即重载。应用时会短暂重启 PipeWire，运行中的变声流会自动恢复。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Voicemeeter IP" hint="VBAN 发送目标，即 Voicemeeter 所在主机。">
              <Input
                value={form?.voicemeeter_ip ?? ""}
                disabled={!form || saving}
                placeholder="192.0.2.10"
                onChange={(event) => update("voicemeeter_ip", event.target.value)}
              />
            </Field>
            <Field label="允许来源 IP" hint="留空表示接受任意来源；填写后仅接受该地址的来流。">
              <Input
                value={form?.allow_ip ?? ""}
                disabled={!form || saving}
                placeholder="留空 = 不限"
                onChange={(event) => update("allow_ip", event.target.value)}
              />
            </Field>
          </div>

          <SelectField
            label="本机监听 IP"
            value={form?.local_ip ?? "0.0.0.0"}
            options={localIpOptions}
            disabled={!form || saving}
            onValueChange={(next) => update("local_ip", next)}
            note="0.0.0.0 监听所有网卡；绑定具体网卡可避免多网卡环境下来流落到错误接口。"
          />

          <Separator />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="接收 Stream 名" hint="须与 Voicemeeter Stream Out 的频道名一致，1–16 个字符。">
              <Input
                value={form?.recv_stream ?? ""}
                disabled={!form || saving}
                placeholder="Stream1"
                onChange={(event) => update("recv_stream", event.target.value)}
              />
            </Field>
            <Field label="接收端口" hint="UDP 1024–65535。">
              <Input
                value={form?.recv_port ?? ""}
                disabled={!form || saving}
                inputMode="numeric"
                onChange={(event) => update("recv_port", event.target.value)}
              />
            </Field>
            <Field label="发送 Stream 名" hint="回送 Voicemeeter 时使用的频道名。">
              <Input
                value={form?.send_stream ?? ""}
                disabled={!form || saving}
                placeholder="Stream1"
                onChange={(event) => update("send_stream", event.target.value)}
              />
            </Field>
            <Field label="发送端口" hint="Voicemeeter Stream In 的监听端口。">
              <Input
                value={form?.send_port ?? ""}
                disabled={!form || saving}
                inputMode="numeric"
                onChange={(event) => update("send_port", event.target.value)}
              />
            </Field>
          </div>

          <Separator />

          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label="采样率"
              value={form?.sample_rate ?? "48000"}
              options={SAMPLE_RATE_OPTIONS}
              disabled={!form || saving}
              onValueChange={handleSampleRateChange}
              note="须与 Voicemeeter 引擎采样率一致，否则会出现变调或重采样抖动。"
            />
            <SelectField
              label="声道数"
              value={form?.channels ?? "2"}
              options={CHANNEL_OPTIONS}
              disabled={!form || saving}
              onValueChange={(next) => update("channels", next)}
            />
          </div>

          <SelectField
            label="发送音频格式"
            value={form?.format ?? "S16LE"}
            options={FORMAT_OPTIONS}
            disabled={!form || saving}
            onValueChange={(next) => update("format", next)}
            note="S16LE 兼容性最好；F32LE 动态范围更大但带宽翻倍。"
          />

          <Separator />

          {/* ------------------------------------- 网络质量：Voicemeeter Net Quality 预设 */}
          <div className="space-y-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">网络质量预设</span>
                <ParamTag name="sess.latency.msec" />
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground/70">
                与 Voicemeeter 的 Net Quality 五档一一对应：档位决定接收端抖动缓冲的采样数（512 / 1024 / 2048 / 4096 / 8192），
                换算为毫秒后写入 <span className="font-mono">sess.latency.msec</span>。发送侧受单包上限（≤ 256 samples，且受 MTU 约束）
                限制，预设统一固定发送窗口为 2–6 ms，故五档仅切换接收缓冲。
              </p>
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              {NET_QUALITY_PRESETS.map((preset) => {
                const active = netQuality === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={!form || saving}
                    onClick={() => handleSelectNetQuality(preset.id)}
                    className={cn(
                      "rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-50",
                      active
                        ? "border-primary bg-primary/5"
                        : "border-border/60 hover:border-border hover:bg-secondary/40",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium">{preset.name}</span>
                      <span className="text-[10px] text-muted-foreground">{preset.zhLabel}</span>
                      {preset.recommended ? (
                        <Badge variant="secondary" className="ml-auto px-1 py-0 text-[9px] leading-tight">
                          推荐
                        </Badge>
                      ) : null}
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] tabular-nums text-muted-foreground/80">
                      {presetRecvMs(preset.samples, sampleRateNum)} ms · {preset.samples} smp
                    </div>
                    <div className="mt-1 text-[10px] leading-snug text-muted-foreground/60">
                      {preset.scenario}
                    </div>
                  </button>
                );
              })}
              <button
                type="button"
                disabled={!form || saving}
                onClick={() => handleSelectNetQuality("custom")}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-50",
                  netQuality === "custom"
                    ? "border-primary bg-primary/5"
                    : "border-border/60 hover:border-border hover:bg-secondary/40",
                )}
              >
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium">自定义</span>
                  <span className="text-[10px] text-muted-foreground">Custom</span>
                </div>
                <div className="mt-0.5 font-mono text-[10px] tabular-nums text-muted-foreground/80">
                  逐项填写
                </div>
                <div className="mt-1 text-[10px] leading-snug text-muted-foreground/60">
                  展开 3 项高级数值参数
                </div>
              </button>
            </div>

            <div className="rounded-lg border border-border/60 bg-secondary/35 px-3 py-2 text-[11px] leading-relaxed">
              {recvValid && effective.valid ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-muted-foreground">
                  <span>
                    接收缓冲 <span className="text-foreground">{recvMsNum} ms</span>
                    {" "}≈ {Math.round((recvMsNum * sampleRateNum) / 1000)} smp
                  </span>
                  <span className="text-muted-foreground/40">|</span>
                  <span>
                    单包 <span className="text-foreground">{effective.psamples} smp</span>
                    {" · "}
                    {effective.packetMs.toFixed(2)} ms · {effective.pps.toFixed(1)} pps
                  </span>
                  <span className="text-muted-foreground/40">|</span>
                  <span>
                    配置窗口 {form?.send_min_ptime ?? "—"}–{form?.send_max_ptime ?? "—"} ms
                  </span>
                </div>
              ) : (
                <span className="text-muted-foreground/70">
                  请输入有效的缓冲与封包数值（接收缓冲 5–200 ms，封包间隔 1–50 ms）。
                </span>
              )}
              {recvValid && effective.valid && effective.shortWindow ? (
                <div className="mt-1 text-amber-600 dark:text-amber-400">
                  最大封包间隔偏短：单包仅 {effective.psamples} smp（{effective.packetMs.toFixed(2)} ms），
                  需 ≥ {effective.requiredMaxPtimeMs} ms 才能达到 {effective.capSamples} smp 上限，此时包速率会升高。
                </div>
              ) : null}
              {recvValid && effective.valid && !effective.shortWindow && effective.overCap && netQuality === "custom" ? (
                <div className="mt-1 text-amber-600 dark:text-amber-400">
                  当前最大封包间隔超出单包上限：PipeWire 仍会将单包钳制在 {effective.capSamples} smp
                  （{effective.capMs.toFixed(2)} ms），调大该值不会延长发包间隔。
                </div>
              ) : null}
              {recvValid && effective.valid ? (
                <div className="mt-1 text-muted-foreground/60">
                  实际上限 min(256 smp, ⌊1500 B ÷ {channelsNum * (FORMAT_BYTES[form?.format ?? "S16LE"] ?? 2)} B⌋) = {effective.capSamples} smp。
                </div>
              ) : null}
            </div>
          </div>

          {netQuality === "custom" ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field
                label="接收缓冲 (ms)"
                tag="sess.latency.msec"
                hint="5–200。对应 Voicemeeter 接收端 Net Quality，有线局域网 20–45 ms 通常足够。"
              >
                <Input
                  value={form?.recv_latency_ms ?? ""}
                  disabled={!form || saving}
                  inputMode="numeric"
                  onChange={(event) => update("recv_latency_ms", event.target.value)}
                />
              </Field>
              <Field
                label="最小封包间隔 (ms)"
                tag="sess.min-ptime"
                hint="1–50。常规设为 2 ms。"
              >
                <Input
                  value={form?.send_min_ptime ?? ""}
                  disabled={!form || saving}
                  inputMode="numeric"
                  onChange={(event) => update("send_min_ptime", event.target.value)}
                />
              </Field>
              <Field
                label="最大封包间隔 (ms)"
                tag="sess.max-ptime"
                hint="1–50，且不小于最小值。高于单包上限（如 48 kHz 2ch S16LE 的 5.33 ms）时将被 PipeWire 钳制为满包。"
              >
                <Input
                  value={form?.send_max_ptime ?? ""}
                  disabled={!form || saving}
                  inputMode="numeric"
                  onChange={(event) => update("send_max_ptime", event.target.value)}
                />
              </Field>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={!form || !dirty || saving} onClick={() => void handleSave()}>
              {saving ? <Loader2 className="animate-spin" /> : <Save />}
              保存并应用
            </Button>
            <Button variant="outline" disabled={!form || saving || !dirty} onClick={handleReset}>
              <RotateCcw />
              重置
            </Button>
            <span className="text-[11px] text-muted-foreground/70">
              {dirty ? "存在未保存的修改" : "当前表单与生效配置一致"}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* ---------------------------------------------- 卡片 3：诊断与路由日志 */}
      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div className="space-y-1">
            <CardTitle>VBAN 诊断</CardTitle>
            <CardDescription>
              检查音频栈、监听端口、虚拟节点、来流路由与对端连通性。
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {diagnostics ? (
              <Badge
                variant={
                  diagnostics.errors > 0 ? "destructive" : diagnostics.warnings > 0 ? "warning" : "success"
                }
              >
                {diagnostics.errors > 0
                  ? `${diagnostics.errors} 错误`
                  : diagnostics.warnings > 0
                    ? `${diagnostics.warnings} 警告`
                    : "全部通过"}
              </Badge>
            ) : null}
            <Button variant="outline" size="sm" disabled={diagnosing} onClick={() => void handleDiagnose()}>
              {diagnosing ? <Loader2 className="animate-spin" /> : <Stethoscope />}
              立即诊断
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            {checks.length === 0 ? (
              <p className="text-[11px] text-muted-foreground/70">尚未执行诊断</p>
            ) : (
              checks.map((item) => {
                const tone = CHECK_TONE[item.status];
                const Icon = tone.icon;
                return (
                  <div key={item.id} className="flex items-start gap-2 rounded-lg border border-border/50 px-2.5 py-2">
                    <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", tone.className)} />
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[11px] font-medium">{item.label}</div>
                      <div className="break-words font-mono text-[10px] leading-relaxed text-muted-foreground/80">
                        {item.detail}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {connections?.ping ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
              <span className="text-muted-foreground">ICMP 探测</span>
              <span className="font-mono">
                {config?.voicemeeter_ip} {connections.ping.reachable ? "可达" : "不可达"}
              </span>
              <span className="font-mono text-muted-foreground">
                RTT {connections.ping.rtt_ms !== null ? `${connections.ping.rtt_ms.toFixed(2)} ms` : "—"}
              </span>
              <span className="font-mono text-muted-foreground">
                用时 {connections.ping.elapsed_ms} ms
              </span>
            </div>
          ) : null}

          <Separator />

          <div className="space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
              路由日志（最新 15 行）
            </div>
            <pre className="max-h-48 overflow-auto rounded-lg border border-border/60 bg-secondary/40 p-2.5 font-mono text-[10px] leading-relaxed text-muted-foreground">
{routeLog.length > 0 ? routeLog.join("\n") : "暂无日志"}
            </pre>
            <p className="text-[11px] text-muted-foreground/70">
              配置已随控制台保存，重启后由 <span className="font-mono">rvc-vban-route.service</span> 自动重建路由。
            </p>
          </div>
        </CardContent>
      </Card>
        </>
      ) : null}
    </div>
  );
}
