import { cn } from "@/lib/utils";
import { AudioLines, Circle, Disc3, Gauge, Headphones, Radio, Waves, SlidersHorizontal } from "lucide-react";
import { Segmented } from "@/components/ui/segmented";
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
  { id: "performance", label: "性能", hint: "缓冲几何、预算与省电", icon: Gauge },
];

const THEMES: { value: ThemeMode; label: string }[] = [
  { value: "system", label: "跟随设备" },
  { value: "light", label: "亮色" },
  { value: "dark", label: "暗色" },
];

function stem(path: string | undefined): string {
  if (!path) return "未选择";
  const file = path.split("/").pop() ?? path;
  return file.replace(/\.[^.]+$/, "");
}

/** Secondary line of each nav item: the live value it currently holds. */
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
      return active > 0 ? `${active} 项开启` : "全部关闭";
    }
    case "general":
      return `${config.pitch > 0 ? "+" : ""}${config.pitch.toFixed(0)} 半音`;
    case "performance": {
      const budget = Math.round(config.block_time * 1000);
      if (status.metrics.inference_sleeping) return `休眠 · 预算 ${budget} ms`;
      return status.metrics.infer_time_ms > 0
        ? `${status.metrics.infer_time_ms} / ${budget} ms`
        : `预算 ${budget} ms`;
    }
    default:
      return null;
  }
}

function badgeTone(id: SectionId, status: StatusResponse | null): "over" | "ok" | null {
  if (id !== "performance" || !status?.running) return null;
  if (status.metrics.inference_sleeping) return null;
  return status.metrics.infer_time_ms > status.config.block_time * 1000 ? "over" : "ok";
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
  return (
    <aside className="flex w-full shrink-0 flex-col gap-4 border-b border-border bg-card px-3 py-4 md:h-full md:w-[232px] md:border-b-0 md:border-r">
      <div className="flex items-center gap-2.5 px-1.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-violet-50 text-primary dark:bg-violet-500/15">
          <AudioLines className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0">
          <div className="truncate text-[15px] font-bold tracking-tight text-foreground">
            RVC 控制台
          </div>
          <div className="truncate font-mono text-[9.5px] text-slate-500 dark:text-slate-400">
            ROCm · VBAN{status?.vban.recv_port ? ` · ${status.vban.recv_port}/UDP` : ""}
          </div>
        </div>
      </div>

      <nav className="flex flex-row gap-1 overflow-x-auto pb-1 md:flex-col md:overflow-visible md:pb-0">
        {SECTIONS.map((item) => {
          const Icon = item.icon;
          const active = item.id === section;
          const badge = navBadge(item.id, status);
          const tone = badgeTone(item.id, status);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "group relative flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left transition-colors",
                active
                  ? "border border-violet-200 bg-violet-50/90 dark:border-violet-500/30 dark:bg-violet-500/15"
                  : "border border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/50",
              )}
            >
              {active ? (
                <span className="absolute -left-px top-1.5 bottom-1.5 w-[3px] rounded-full bg-primary" />
              ) : null}
              <span
                className={cn(
                  "grid h-5 w-5 shrink-0 place-items-center rounded-[5px]",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-slate-200/80 text-slate-500 dark:bg-slate-700/70 dark:text-slate-400",
                )}
              >
                <Icon className="h-3 w-3" />
              </span>
              <span className="flex min-w-0 flex-col">
                <span
                  className={cn(
                    "whitespace-nowrap text-[12.5px] leading-tight",
                    active
                      ? "font-semibold text-violet-700 dark:text-violet-300"
                      : "font-medium text-slate-700 dark:text-slate-300",
                  )}
                >
                  {item.label}
                </span>
                <span
                  className={cn(
                    "hidden truncate text-[8.5px] leading-tight md:block",
                    active ? "text-violet-600/90 dark:text-violet-400/90" : "text-slate-400 dark:text-slate-500",
                  )}
                >
                  {item.hint}
                </span>
              </span>
              {badge ? (
                <span
                  className={cn(
                    "ml-auto hidden max-w-[5.5rem] shrink-0 truncate rounded-full px-1.5 py-[1px] font-mono text-[9px] tabular-nums md:inline-block",
                    tone === "over"
                      ? "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
                      : active
                        ? "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300"
                        : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400",
                  )}
                  title={badge}
                >
                  {badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="mt-auto hidden space-y-3 md:block">
        <div className="space-y-1.5">
          <div className="px-1.5 text-[9.5px] text-slate-500 dark:text-slate-400">主题</div>
          <Segmented
            className="w-full"
            size="xs"
            value={themeMode}
            options={THEMES.map((item) => ({ value: item.value, label: item.label }))}
            onChange={onTheme}
          />
        </div>
        <div className="space-y-1 border-t border-border/70 px-1.5 pt-2.5 text-[9.5px] leading-relaxed text-slate-400 dark:text-slate-500">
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
