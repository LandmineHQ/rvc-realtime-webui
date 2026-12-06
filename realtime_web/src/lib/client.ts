import type {
  DevicesResponse,
  ModelsResponse,
  PatchResult,
  RealtimeConfig,
  StatusResponse,
  VbanConfig,
  VbanMonitorResponse,
  VbanResponse,
  VbanUpdateResponse,
} from "./types";

// Relative base so the bundle works when served from "/" or any subdirectory.
const API_BASE = "./api";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    const detail =
      typeof payload === "object" && payload !== null && "detail" in payload
        ? String((payload as { detail: unknown }).detail)
        : `请求失败 (${response.status})`;
    throw new ApiError(detail, response.status);
  }
  return payload as T;
}

export const api = {
  status: () => request<StatusResponse>("/status"),

  models: () => request<ModelsResponse>("/models"),

  devices: (hostapi?: string) =>
    request<DevicesResponse>(
      hostapi ? `/devices?hostapi=${encodeURIComponent(hostapi)}` : "/devices",
    ),

  reloadDevices: () => request<DevicesResponse>("/devices/reload", { method: "POST" }),

  patch: (updates: Partial<RealtimeConfig>) =>
    request<PatchResult>("/params", {
      method: "PATCH",
      body: JSON.stringify(updates),
    }),

  start: (overrides?: Partial<RealtimeConfig>) =>
    request<StatusResponse>("/start", {
      method: "POST",
      body: JSON.stringify(overrides ? { overrides } : {}),
    }),

  stop: () => request<StatusResponse>("/stop", { method: "POST" }),

  restart: () => request<StatusResponse>("/restart", { method: "POST" }),

  vban: () => request<VbanResponse>("/vban"),

  updateVban: (payload: Partial<VbanConfig>) =>
    request<VbanUpdateResponse>("/vban", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  diagnoseVban: () => request<VbanResponse>("/vban/diagnose", { method: "POST" }),

  vbanMonitor: (windowSec = 60) =>
    request<VbanMonitorResponse>(`/vban/monitor?window=${windowSec}`),

  resetVbanMonitor: () =>
    request<VbanMonitorResponse>("/vban/monitor/reset", { method: "POST" }),
};
