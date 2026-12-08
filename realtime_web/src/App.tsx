import { useEffect, useState } from "react";
import { ControlBar } from "@/components/ControlBar";
import { DenoisePanel } from "@/components/DenoisePanel";
import { DevicePanel } from "@/components/DevicePanel";
import { ModelPanel } from "@/components/ModelPanel";
import { PerformancePanel } from "@/components/PerformancePanel";
import { Sidebar, SECTIONS, type SectionId } from "@/components/Sidebar";
import { VbanPanel } from "@/components/VbanPanel";
import { VoicePanel } from "@/components/VoicePanel";
import { useRealtimeApi } from "@/hooks/useRealtimeApi";
import { useTheme } from "@/hooks/useTheme";
import { cn } from "@/lib/utils";

const SECTION_KEY = "rvc-section";

const SAT_GREEN = "#00D26A";
const SAT_RED = "#FF1E38";

function readSection(): SectionId {
  try {
    const stored = localStorage.getItem(SECTION_KEY);
    if (SECTIONS.some((item) => item.id === stored)) return stored as SectionId;
  } catch {
    /* ignore */
  }
  return "model";
}

export default function App() {
  const api = useRealtimeApi();
  const { mode, setMode } = useTheme();
  const [section, setSection] = useState<SectionId>(readSection);
  const status = api.status;

  const select = (id: SectionId) => {
    setSection(id);
    try {
      localStorage.setItem(SECTION_KEY, id);
    } catch {
      /* session-only selection */
    }
  };

  const voiceName = status?.config.pth_path.split("/").pop()?.replace(/\.[^.]+$/, "");

  useEffect(() => {
    const label = SECTIONS.find((item) => item.id === section)?.label ?? "控制台";
    document.title = voiceName ? `RVC 控制台 · ${label} · ${voiceName}` : "RVC 实时变声控制台";
  }, [section, voiceName]);

  const active = SECTIONS.find((item) => item.id === section);

  /* Footer link summary mirrors the strip at the bottom of overview-console.svg. */
  const health = status?.vban_health;
  const light = health?.traffic_light ?? "idle";
  const sleeping = Boolean(status?.running && status.metrics.inference_sleeping);
  const bottom1 = health?.bottom1_ms;
  const lost = health?.lost_count ?? 0;

  return (
    <div className="flex h-full min-h-full flex-col md:flex-row">
      <Sidebar
        section={section}
        onSelect={select}
        status={status}
        themeMode={mode}
        onTheme={setMode}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <ControlBar api={api} />

        <main className="flex-1 overflow-y-auto px-4 py-4 md:px-6 md:py-5">
          <div className="mx-auto w-full max-w-5xl">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[17px] font-semibold tracking-tight text-foreground">
                {active?.label}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">{active?.hint}</p>
            </div>

            {section === "model" ? <ModelPanel api={api} /> : null}
            {section === "device" ? <DevicePanel api={api} onOpenVban={() => select("vban")} /> : null}
            {section === "vban" ? <VbanPanel api={api} /> : null}
            {section === "denoise" ? <DenoisePanel api={api} /> : null}
            {section === "general" ? <VoicePanel api={api} /> : null}
            {section === "performance" ? <PerformancePanel api={api} /> : null}

            <footer className="mt-6 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-[11px]">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span
                  aria-hidden
                  className="h-[7px] w-[7px] shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      light === "green" ? SAT_GREEN : light === "red" ? SAT_RED : "hsl(var(--muted-foreground))",
                  }}
                />
                <span className="font-medium text-foreground">
                  VBAN {status?.vban.send_stream ?? "Stream1"}
                </span>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  · Bottom 1% {bottom1 !== undefined && bottom1 !== null ? `${bottom1.toFixed(1)} ms` : "—"}
                </span>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  · 丢包 {lost}
                </span>
                <span
                  className={cn(
                    "rounded-full px-2 py-[1px] text-[10px] font-medium",
                    light === "green"
                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                      : light === "red"
                        ? "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                        : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400",
                  )}
                >
                  {light === "green" ? "链路稳定" : light === "red" ? "链路异常" : "等待采样"}
                </span>
                {sleeping ? (
                  <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-[1px] text-[10px] font-medium text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/15 dark:text-sky-300">
                    静音休眠中
                  </span>
                ) : null}
              </div>
              <span className="shrink-0 font-mono text-[10px] text-slate-400 dark:text-slate-500">
                面板每 1.5 s 轮询 /api/status
              </span>
            </footer>
          </div>
        </main>
      </div>
    </div>
  );
}
