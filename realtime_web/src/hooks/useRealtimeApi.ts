import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client";
import type {
  DevicesResponse,
  ModelsResponse,
  PatchResult,
  RealtimeConfig,
  StatusResponse,
} from "@/lib/types";

const POLL_MS = 1500;

export interface ApiState {
  status: StatusResponse | null;
  models: ModelsResponse | null;
  devices: DevicesResponse | null;
  busy: boolean;
  error: string | null;
  notice: string | null;
  refreshStatus: () => Promise<void>;
  refreshModels: () => Promise<void>;
  loadDevices: (hostapi?: string) => Promise<void>;
  reloadDevices: () => Promise<void>;
  /** Hot parameters: no busy flag, no restart. */
  patch: (updates: Partial<RealtimeConfig>) => Promise<PatchResult | null>;
  /** Structural parameters: patch, then restart when the engine asks for it. */
  apply: (updates: Partial<RealtimeConfig>) => Promise<PatchResult | null>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  restart: () => Promise<void>;
  clearError: () => void;
  clearNotice: () => void;
}

function describe(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function useRealtimeApi(): ApiState {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [devices, setDevices] = useState<DevicesResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const onlineRef = useRef(false);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await api.status();
      setStatus(next);
      onlineRef.current = true;
    } catch (err) {
      if (onlineRef.current) {
        setError(`无法连接服务：${describe(err)}`);
        onlineRef.current = false;
      }
    }
  }, []);

  const refreshModels = useCallback(async () => {
    try {
      setModels(await api.models());
    } catch (err) {
      setError(`读取模型列表失败：${describe(err)}`);
    }
  }, []);

  const loadDevices = useCallback(async (hostapi?: string) => {
    try {
      setDevices(await api.devices(hostapi));
    } catch (err) {
      setError(`读取设备列表失败：${describe(err)}`);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    void refreshModels();
    void loadDevices();
    const timer = window.setInterval(() => void refreshStatus(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [refreshStatus, refreshModels, loadDevices]);

  const runBusy = useCallback(
    async <T,>(task: () => Promise<T>): Promise<T> => {
      setBusy(true);
      try {
        return await task();
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const patch = useCallback(async (updates: Partial<RealtimeConfig>) => {
    try {
      const result = await api.patch(updates);
      setStatus(result.status);
      return result;
    } catch (err) {
      setError(describe(err));
      void refreshStatus();
      return null;
    }
  }, [refreshStatus]);

  const apply = useCallback(
    (updates: Partial<RealtimeConfig>) =>
      runBusy<PatchResult | null>(async () => {
        try {
          const result = await api.patch(updates);
          let next = result.status;
          if (next.running && result.cold.length > 0) {
            setNotice("正在按新配置重启音频流…");
            next = await api.restart();
            setNotice("已按新配置重启");
          }
          setStatus(next);
          return result;
        } catch (err) {
          setError(describe(err));
          await refreshStatus();
          return null;
        }
      }),
    [refreshStatus, runBusy],
  );

  const reloadDevices = useCallback(
    () =>
      runBusy(async () => {
        try {
          const next = await api.reloadDevices();
          setDevices(next);
          setNotice("设备列表已重新扫描");
          await refreshStatus();
        } catch (err) {
          setError(describe(err));
        }
      }),
    [refreshStatus, runBusy],
  );

  const start = useCallback(
    () =>
      runBusy(async () => {
        setNotice("正在加载模型并打开音频流；首次预热约需十余秒…");
        try {
          const next = await api.start();
          setStatus(next);
          setNotice("音频转换已启动");
          await loadDevices(next.config.sg_hostapi);
        } catch (err) {
          setError(describe(err));
          setNotice(null);
          await refreshStatus();
        }
      }),
    [loadDevices, refreshStatus, runBusy],
  );

  const stop = useCallback(
    () =>
      runBusy(async () => {
        try {
          setStatus(await api.stop());
          setNotice("音频转换已停止");
        } catch (err) {
          setError(describe(err));
        }
      }),
    [runBusy],
  );

  const restart = useCallback(
    () =>
      runBusy(async () => {
        setNotice("正在按新配置重启音频流…");
        try {
          setStatus(await api.restart());
          setNotice("已按新配置重启");
        } catch (err) {
          setError(describe(err));
          setNotice(null);
          await refreshStatus();
        }
      }),
    [refreshStatus, runBusy],
  );

  const clearError = useCallback(() => setError(null), []);
  const clearNotice = useCallback(() => setNotice(null), []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return {
    status,
    models,
    devices,
    busy,
    error,
    notice,
    refreshStatus,
    refreshModels,
    loadDevices,
    reloadDevices,
    patch,
    apply,
    start,
    stop,
    restart,
    clearError,
    clearNotice,
  };
}
