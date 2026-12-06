import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeConfig } from "@/lib/types";

/**
 * Hot parameters (pitch, formant, index rate, threshold, …) reach the audio
 * callback without a restart. Edits are debounced per key so that dragging a
 * slider yields one PATCH, and the local value is held until the server echoes
 * it back — otherwise the 1.5 s status poll would snap the thumb to the old
 * value mid-drag.
 */
export function useHotParams(
  config: RealtimeConfig | undefined,
  commit: (updates: Partial<RealtimeConfig>) => Promise<unknown>,
) {
  const [draft, setDraft] = useState<Partial<RealtimeConfig>>({});
  const timers = useRef<Partial<Record<keyof RealtimeConfig, number>>>({});
  const queue = useRef<Partial<RealtimeConfig>>({});

  useEffect(
    () => () => {
      Object.values(timers.current).forEach((id) => {
        if (id !== undefined) window.clearTimeout(id);
      });
    },
    [],
  );

  const flush = useCallback(async () => {
    const payload = queue.current;
    queue.current = {};
    if (Object.keys(payload).length === 0) return;
    await commit(payload);
    setDraft((current) => {
      const next = { ...current };
      (Object.keys(payload) as (keyof RealtimeConfig)[]).forEach((key) => {
        if (Object.is(next[key], payload[key])) delete next[key];
      });
      return next;
    });
  }, [commit]);

  const set = useCallback(
    <K extends keyof RealtimeConfig>(key: K, value: RealtimeConfig[K]) => {
      setDraft((current) => ({ ...current, [key]: value }));
      queue.current = { ...queue.current, [key]: value };
      const existing = timers.current[key];
      if (existing !== undefined) window.clearTimeout(existing);
      timers.current[key] = window.setTimeout(() => {
        delete timers.current[key];
        void flush();
      }, 200);
    },
    [flush],
  );

  const pick = useCallback(
    <K extends keyof RealtimeConfig>(key: K): RealtimeConfig[K] | undefined =>
      key in draft ? (draft[key] as RealtimeConfig[K]) : config?.[key],
    [config, draft],
  );

  return { pick, set };
}
