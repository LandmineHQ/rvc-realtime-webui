export type F0Method = "pm" | "rmvpe" | "fcpe";
export type FunctionMode = "vc" | "im";
export type SampleRateType = "sr_model" | "sr_device";

export interface RealtimeConfig {
  pth_path: string;
  index_path: string;
  sg_hostapi: string;
  sg_wasapi_exclusive: boolean;
  sg_input_device: string;
  sg_output_device: string;
  sr_type: SampleRateType;
  threhold: number;
  pitch: number;
  formant: number;
  index_rate: number;
  rms_mix_rate: number;
  f0method: F0Method;
  block_time: number;
  crossfade_length: number;
  extra_time: number;
  I_noise_reduce: boolean;
  O_noise_reduce: boolean;
  function: FunctionMode;
  silence_skip: boolean;
  silence_threshold: number;
  silence_hold: number;
}

export interface Metrics {
  infer_time_ms: number;
  sola_offset: number;
  callback_count: number;
  last_callback_ts: number;
  samplerate: number;
  channels: number;
  delay_time_ms: number;
  device: string;
  is_half: boolean;
  gpu_name: string;
  input_rms_db?: number;
  output_rms_db?: number;
  output_underruns?: number;
  input_overruns?: number;
  io_block_frame?: number;
  inference_sleeping?: boolean;
  sleep_skipped_blocks?: number;
  sleep_wake_count?: number;
  input_peak_db?: number;
}

/** amdgpu sysfs sample. `unified` marks an APU, where gtt_* carries the real
 * allocation while vram_* only holds the carve-out. */
export interface GpuStats {
  available: boolean;
  card: string;
  driver: string;
  pci_id: string;
  util_pct: number | null;
  vram_used_mb: number | null;
  vram_total_mb: number | null;
  gtt_used_mb: number | null;
  gtt_total_mb: number | null;
  unified: boolean;
  mem_used_mb: number | null;
  mem_total_mb: number | null;
  mem_pct: number | null;
  sclk_mhz: number | null;
}

export type VbanTrafficLight = "green" | "red" | "idle";

export interface VbanHealthSummary {
  window: number;
  samples: number;
  top1_ms: number | null;
  avg_ms: number | null;
  bottom1_ms: number | null;
  min_ms: number | null;
  max_ms: number | null;
  jitter_ms: number | null;
  current_rtt_ms: number | null;
  loss_pct: number;
  lost_count: number;
  uptime_pct: number;
  audio_drops: number;
  udp_drops: number;
  vban_tx_pps: number;
  avg_vban_tx_pps: number;
  avg_udp_tx_pps: number;
  avg_udp_rx_pps: number;
  threshold_ms: number;
  traffic_light: VbanTrafficLight;
  unstable_reason: string;
  running: boolean;
  interval_ms: number;
  target_ip: string;
  probe_error: string | null;
  tick_error: string | null;
}

export interface VbanHeartbeatPoint {
  t: number;
  rtt_ms: number | null;
  lost: boolean;
  jitter_ms: number | null;
  vban_tx_pps: number;
  udp_tx_pps: number;
  udp_rx_pps: number;
  udp_drops: number;
  audio_drops: number;
  running: boolean;
  status: "up" | "down";
  reason: string;
}

export interface VbanMonitorEvent {
  t: number;
  status: "up" | "down";
  text: string;
}

export interface VbanMonitorResponse {
  config: VbanConfig;
  threshold_ms: number;
  summary: VbanHealthSummary;
  points: VbanHeartbeatPoint[];
  events: VbanMonitorEvent[];
  probe_error: string | null;
  tick_error: string | null;
  interval_ms: number;
  sampled_at: number;
  started_at: number;
  window: number;
}

export interface VbanInfo {
  voicemeeter_ip: string;
  recv_port: string;
  send_port: string;
  recv_stream: string;
  send_stream: string;
}

export interface StatusResponse {
  running: boolean;
  loading: boolean;
  restart_required: boolean;
  last_error: string | null;
  config: RealtimeConfig;
  metrics: Metrics;
  vban: VbanInfo;
  hostapis: string[];
  gpu?: GpuStats;
  vban_health?: VbanHealthSummary;
}

export interface ModelsResponse {
  weights: string[];
  indices: string[];
}

export interface AudioDevice {
  name: string;
  index: number;
  hostapi: string;
  default_samplerate: number;
  max_input_channels: number;
  max_output_channels: number;
}

export interface DevicesResponse {
  hostapis: string[];
  selected_hostapi: string;
  input_devices: AudioDevice[];
  output_devices: AudioDevice[];
}

export interface PatchResult {
  changed: boolean;
  hot: string[];
  cold: string[];
  status: StatusResponse;
}

export type VbanFormat = "S16LE" | "S24LE" | "F32LE";

export interface VbanConfig {
  voicemeeter_ip: string;
  local_ip: string;
  allow_ip: string;
  recv_port: number;
  send_port: number;
  recv_stream: string;
  send_stream: string;
  sample_rate: number;
  channels: number;
  format: VbanFormat;
  recv_latency_ms: number;
  send_min_ptime: number;
  send_max_ptime: number;
}

export interface NetworkInterface {
  name: string;
  address: string;
  prefix: number;
  virtual: boolean;
  loopback: boolean;
}

export interface VbanListener {
  local: string;
  process: string;
  raw: string;
}

export interface VbanServiceState {
  active: string;
  enabled: string;
}

export interface VbanNodeInfo {
  kind: "sink" | "source";
  driver: string;
  format: string;
  state: string;
}

export interface VbanSession {
  node: string;
  stream: string;
  peer_ip: string;
  peer_port: string;
  state: string;
  routed: boolean;
}

export interface VbanPing {
  reachable: boolean;
  rtt_ms: number | null;
  elapsed_ms: number;
}

export type VbanCheckStatus = "ok" | "warn" | "error";

export interface VbanDiagnosticItem {
  id: string;
  label: string;
  status: VbanCheckStatus;
  detail: string;
}

export interface VbanDiagnostics {
  checks: VbanDiagnosticItem[];
  errors: number;
  warnings: number;
  ok: boolean;
  tested_peer: boolean;
  generated_at: number;
}

export interface VbanSelfInfo {
  hostname: string;
  interfaces: NetworkInterface[];
  lan_addresses: string[];
  listen_port: number;
  listeners: VbanListener[];
  listening: boolean;
  services: Record<string, VbanServiceState>;
  dropin_path: string;
  dropin_present: boolean;
  env_path: string;
}

export interface VbanConnections {
  nodes: Record<string, VbanNodeInfo>;
  sessions: VbanSession[];
  route_log: string[];
  ping: VbanPing | null;
}

export interface VbanResponse {
  config: VbanConfig;
  self_info: VbanSelfInfo;
  connections: VbanConnections;
  diagnostics: VbanDiagnostics;
}

export interface VbanUpdateResponse extends VbanResponse {
  applied: boolean;
  systemctl_ok: boolean;
  systemctl_output: string;
  was_running: boolean;
  restored: boolean;
  restore_error: string | null;
}
