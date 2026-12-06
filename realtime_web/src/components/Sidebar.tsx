import { cn } from "@/lib/utils";
import { AudioLines, Circle, Disc3, Gauge, Headphones, Monitor, Moon, Radio, Sun, Waves, SlidersHorizontal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import type { ThemeMode } from "@/hooks/useTheme";
import type { StatusResponse } from "@/lib/types";

export type SectionId = "model" | "device" | "vban" | "denoise" | "general" | "performance";

const SECTIONS: {
  id: SectionId;
  label: string;
  hint: string;
  icon: typeof Disc3;
}[] = [
  { id: "model", label: "音色模型", hint: "权重与检索索引", icon: Disc3 },
  { id: "device", label: "音频设备", hint: "主机 API 与收发设备", icon: Headphones },
  { id: "vban", label: "VBAN", hint: "网络流、频道与诊断", icon: Radio },
  { id: "denoise", label: "降噪", hint: "噪声门与双向降噪", icon: Waves },
  { id: "general", label: "常规", hint: "变调、共振峰、算法", icon: SlidersHorizontal },
  { id: "performance", label: "性能", hint: "缓冲几何与推理预算", icon: Gauge },
];

const THEMES: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "跟随设备", icon: Monitor },
  { value: "light", label: "亮色", icon: Sun },
  { value: "dark", label: "暗色", icon: Moon },
];

function stem(path: string | undefined): string {
  if (!path) return "未选择";
  const file = path.split("/").pop() ?? path;
  return file.replace(/\.[^.]+$/, "");
}

function navBadge(id: SectionId, status: StatusResponse | null): string | null {
  if (!status) return null;
  const config = status.config;
  switch (id) {
    case "model":
      return stem(config.pth_path);
    case "device":
      return config.sg_hostapi;
    case "vban":
      return status.vban.voicemeeter_ip || "未配置";
    case "denoise": {
      const active = Number(config.I_noise_reduce) + Number(config.O_noise_reduce);
      return active > 0 ? `${active} 项开启` : null;
    }
    case "general":
      return `${config.pitch > 0 ? "+" : ""}${config.pitch.toFixed(0)} st`;
    case "performance":
      return status.metrics.infer_time_ms > 0
        ? `${status.metrics.infer_time_ms} / ${Math.round(config.block_time * 1000)} ms`
        : null;
    default:
      return null;
  }
}

function badgeTone(id: SectionId, status: StatusResponse | null): "default" | "warning" {
  if (id === "performance" && status && status.running) {
    const over = status.metrics.infer_time_ms > status.config.block_time * 1000;
    return over ? "warning" : "default";
  }
  return "default";
}

export function Sidebar({
  section,
  onSelect,
  status,
  themeMode,
  onTheme,
}: {
  section: SectionId;
  onSelect: (id: SectionId) => void;
  status: StatusResponse | null;
  themeMode: ThemeMode;
  onTheme: (mode: ThemeMode) => void;
}) {
  const running = Boolean(status?.running);
  const loading = Boolean(status?.loading);

  return (
    <aside className="flex w-full shrink-0 flex-col gap-4 border-b bg-card px-3 py-4 md:h-full md:w-60 md:border-b-0 md:border-r">
      <div className="flex items-center gap-2.5 px-1.5">
        <span className="grid h-9 w-9 place-items-center rounded-lg bg-primary/15 text-primary">
          <AudioLines className="h-4.5 w-4.5" />
        </span>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold tracking-tight">RVC 控制台</div>
          <div className="truncate text-[11px] text-muted-foreground">
            ROCm · VBAN {status?.vban.recv_port ? `· ${status.vban.recv_port}/UDP` : ""}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-secondary/40 px-2.5 py-1.5 text-[11px]">
        <span
          className={cn(
            "h-1.5 w-1.5 rounded-full",
            loading ? "bg-amber-500" : running ? "bg-emerald-500" : "bg-muted-foreground/50",
          )}
        />
        <span className="text-muted-foreground">
          {loading ? "加载中" : running ? "运行中" : "已停止"}
        </span>
        <span className="ml-auto truncate font-mono text-muted-foreground/70">
          {status?.metrics.delay_time_ms ? `${status.metrics.delay_time_ms} ms` : "—"}
        </span>
      </div>

      <nav className="flex flex-row gap-1 overflow-x-auto md:flex-col md:overflow-visible">
        {SECTIONS.map((item) => {
          const Icon = item.icon;
          const active = item.id === section;
          const badge = navBadge(item.id, status);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "group flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                active
                  ? "bg-primary/12 text-foreground"
                  : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
              )}
            >
              <Icon
                className={cn(
                  "h-4 w-4 shrink-0",
                  active ? "text-primary" : "text-muted-foreground/70",
                )}
              />
              <span className="flex min-w-0 flex-col">
                <span className="whitespace-nowrap text-xs font-medium">{item.label}</span>
                <span className="hidden truncate text-[10px] text-muted-foreground/70 md:block">
                  {item.hint}
                </span>
              </span>
              {badge ? (
                <Badge
                  variant={active ? badgeTone(item.id, status) : "outline"}
                  className="ml-auto hidden max-w-[5.5rem] truncate text-[10px] md:inline-flex"
                >
                  {badge}
                </Badge>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="mt-auto hidden space-y-3 md:block">
        <Separator />
        <div className="space-y-1.5">
          <div className="px-1.5 text-[10px] uppercase tracking-wider text-muted-foreground/70">
            外观
          </div>
          <div className="flex rounded-lg border border-border/60 p-0.5">
            {THEMES.map((item) => {
              const Icon = item.icon;
              const active = themeMode === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  title={item.label}
                  onClick={() => onTheme(item.value)}
                  className={cn(
                    "flex flex-1 items-center justify-center gap-1 rounded-md py-1.5 text-[10px] transition-colors",
                    active
                      ? "bg-primary/15 font-medium text-primary"
                      : "text-muted-foreground hover:bg-secondary/60",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              );
            })}
          </div>
          <div className="px-1 text-center text-[10px] text-muted-foreground/60">
            {THEMES.find((item) => item.value === themeMode)?.label}
          </div>
        </div>
        <Separator />
        <div className="space-y-1 px-1.5 text-[10px] leading-relaxed text-muted-foreground/70">
          <div className="flex items-center gap-1.5">
            <Circle className="h-1.5 w-1.5 fill-current" />
            <span className="truncate">{status?.metrics.gpu_name ?? "检测中"}</span>
          </div>
          <div className="truncate font-mono">
            {status?.metrics.device ?? "—"} · {status?.metrics.is_half ? "fp16" : "fp32"}
          </div>
        </div>
      </div>
    </aside>
  );
}

export { SECTIONS };
