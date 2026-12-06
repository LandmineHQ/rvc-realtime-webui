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

const SECTION_KEY = "rvc-section";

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
          <div className="mx-auto w-full max-w-4xl">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold tracking-tight">
                {SECTIONS.find((item) => item.id === section)?.label}
              </h2>
              <p className="text-[11px] text-muted-foreground">
                {SECTIONS.find((item) => item.id === section)?.hint}
              </p>
            </div>

            {section === "model" ? <ModelPanel api={api} /> : null}
            {section === "device" ? <DevicePanel api={api} onOpenVban={() => select("vban")} /> : null}
            {section === "vban" ? <VbanPanel api={api} /> : null}
            {section === "denoise" ? <DenoisePanel api={api} /> : null}
            {section === "general" ? <VoicePanel api={api} /> : null}
            {section === "performance" ? <PerformancePanel api={api} /> : null}

            <footer className="mt-6 border-t border-border/60 pt-3 text-[11px] leading-relaxed text-muted-foreground/70">
              面板每 1.5 s 轮询 <span className="font-mono">/api/status</span>。热参数（模式、音调、共振峰、索引率、响度、门限、算法、降噪）即时下发；
              结构性参数（模型、设备、采样率来源、缓冲几何）会触发音频流自动重启。
            </footer>
          </div>
        </main>
      </div>
    </div>
  );
}
