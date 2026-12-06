"""Out-of-band telemetry for the RVC realtime control console.

Two samplers live here.  Both are standard library only and both are silent:
the PortAudio callback shares the interpreter with them, so nothing on this
path may block on a log write.

* ``GpuSampler`` reads the amdgpu sysfs attributes.  On this APU the dedicated
  VRAM carve-out holds only ~70 MiB while the real allocation sits in GTT, so
  the panel has to report both and choose GTT as the meaningful figure whenever
  it exceeds VRAM and matches ``torch.cuda.mem_get_info``.
* ``VbanMonitor`` keeps a one-second heartbeat of the VBAN link to
  Voicemeeter: ICMP round trip, UDP send/receive rate, kernel UDP drops and
  audio ring drops.  It runs on a daemon thread at one sample per second.
"""

from __future__ import annotations

import re
import select
import socket
import statistics
import struct
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Callable, Deque, Dict, List, Optional, Set

__all__ = ["GpuSampler", "VbanMonitor"]

MIB = 1024.0 * 1024.0
_DRM_ROOT = Path("/sys/class/drm")
_CARD_RE = re.compile(r"^card(\d+)$")
_SCLK_RE = re.compile(r"(\d+)\s*Mhz", re.IGNORECASE)
_ICMP_ECHO_REQUEST = 8
_ICMP_ECHO_REPLY = 0


# --------------------------------------------------------------------- helpers
def _read_text(path: Path) -> Optional[str]:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None


def _read_int(path: Path) -> Optional[int]:
    text = _read_text(path)
    if text is None:
        return None
    try:
        return int(text)
    except ValueError:
        return None


def _mib(value: Optional[int]) -> Optional[float]:
    if value is None:
        return None
    return round(value / MIB, 1)


def _percentile(values: List[float], quantile: float) -> Optional[float]:
    """Linear-interpolated percentile, i.e. the numpy default definition."""
    if not values:
        return None
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    position = (len(ordered) - 1) * max(0.0, min(1.0, quantile))
    low = int(position)
    high = min(low + 1, len(ordered) - 1)
    weight = position - low
    return ordered[low] * (1.0 - weight) + ordered[high] * weight


def _round(value: Optional[float], digits: int = 2) -> Optional[float]:
    if value is None:
        return None
    return round(float(value), digits)


# ------------------------------------------------------------------ GPU sysfs
class GpuSampler:
    """amdgpu sysfs reader: no subprocess, no GPU context, no allocations."""

    CACHE_S = 0.5

    def __init__(self, root: Path = _DRM_ROOT) -> None:
        self._root = root
        self._device: Optional[Path] = None
        self._device_name = ""
        self._lock = threading.Lock()
        self._sampled_at = 0.0
        self._cached: Dict[str, Any] = self._blank()

    # ---------------------------------------------------------------- layout
    @staticmethod
    def _blank() -> Dict[str, Any]:
        return {
            "available": False,
            "card": "",
            "driver": "",
            "pci_id": "",
            "util_pct": None,
            "vram_used_mb": None,
            "vram_total_mb": None,
            "gtt_used_mb": None,
            "gtt_total_mb": None,
            "unified": False,
            "mem_used_mb": None,
            "mem_total_mb": None,
            "mem_pct": None,
            "sclk_mhz": None,
        }

    def _locate(self) -> Optional[Path]:
        try:
            entries = sorted(self._root.glob("card*"))
        except OSError:
            return None
        best: Optional[Path] = None
        for entry in entries:
            if not _CARD_RE.match(entry.name):
                continue
            device = entry / "device"
            if (device / "gpu_busy_percent").is_file() and (
                device / "mem_info_vram_total"
            ).is_file():
                # Prefer a card that also exposes GTT, which carries the real
                # allocation on a unified-memory APU.
                if (device / "mem_info_gtt_total").is_file():
                    self._device_name = entry.name
                    return device
                best = best or device
                self._device_name = entry.name
        return best

    def _read_sclk(self, path: Path) -> Optional[int]:
        text = _read_text(path)
        if not text:
            return None
        fallback: Optional[int] = None
        for line in text.splitlines():
            match = _SCLK_RE.search(line)
            if match is None:
                continue
            value = int(match.group(1))
            if line.rstrip().endswith("*"):
                return value
            fallback = value if fallback is None else fallback
        return fallback

    def _read_uevent(self, path: Path) -> Dict[str, str]:
        text = _read_text(path)
        if not text:
            return {}
        values: Dict[str, str] = {}
        for line in text.splitlines():
            key, _, value = line.partition("=")
            values[key.strip()] = value.strip()
        return values

    # ------------------------------------------------------------------ read
    def _read(self, device: Path) -> Dict[str, Any]:
        payload = self._blank()
        uevent = self._read_uevent(device / "uevent")
        payload["available"] = True
        payload["card"] = self._device_name
        payload["driver"] = uevent.get("DRIVER", "")
        payload["pci_id"] = uevent.get("PCI_ID", "")
        payload["util_pct"] = _read_int(device / "gpu_busy_percent")

        vram_used = _read_int(device / "mem_info_vram_used")
        vram_total = _read_int(device / "mem_info_vram_total")
        gtt_used = _read_int(device / "mem_info_gtt_used")
        gtt_total = _read_int(device / "mem_info_gtt_total")
        payload["vram_used_mb"] = _mib(vram_used)
        payload["vram_total_mb"] = _mib(vram_total)
        payload["gtt_used_mb"] = _mib(gtt_used)
        payload["gtt_total_mb"] = _mib(gtt_total)
        payload["sclk_mhz"] = self._read_sclk(device / "pp_dpm_sclk")

        unified = bool(
            gtt_total is not None and gtt_used is not None and gtt_used > (vram_used or 0)
        )
        payload["unified"] = unified
        used = gtt_used if unified else vram_used
        total = gtt_total if unified else vram_total
        payload["mem_used_mb"] = _mib(used)
        payload["mem_total_mb"] = _mib(total)
        if used is not None and total:
            payload["mem_pct"] = round(min(100.0, 100.0 * used / total), 1)
        return payload

    def sample(self) -> Dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            if now - self._sampled_at < self.CACHE_S:
                return dict(self._cached)
            device = self._device
            if device is None or not device.is_dir():
                device = self._locate()
                self._device = device
            try:
                payload = self._read(device) if device is not None else self._blank()
            except OSError:
                payload = self._blank()
            self._cached = payload
            self._sampled_at = now
            return dict(payload)


# ---------------------------------------------------------------- ICMP probe
def _icmp_checksum(payload: bytes) -> int:
    if len(payload) % 2:
        payload += b"\x00"
    total = 0
    for index in range(0, len(payload), 2):
        total += (payload[index] << 8) | payload[index + 1]
    total = (total >> 16) + (total & 0xFFFF)
    total += total >> 16
    return (~total) & 0xFFFF


def _build_echo(ident: int, sequence: int) -> bytes:
    sequence &= 0xFFFF
    header = struct.pack("!BBHHH", _ICMP_ECHO_REQUEST, 0, 0, ident, sequence)
    payload = struct.pack("!d", time.monotonic())
    checksum = _icmp_checksum(header + payload)
    return struct.pack("!BBHHH", _ICMP_ECHO_REQUEST, 0, checksum, ident, sequence) + payload


class IcmpUnavailable(RuntimeError):
    """The kernel refused a datagram ICMP socket, so probing is impossible."""


def icmp_round_trip(address: str, sequence: int, timeout_s: float = 0.4) -> Optional[float]:
    """One ICMP echo on an unprivileged datagram socket.

    ``/proc/sys/net/ipv4/ping_group_range`` admits every group on this host, so
    ``SOCK_DGRAM`` + ``IPPROTO_ICMP`` works without root and without forking
    ``ping`` once per second.  Returns the round trip in milliseconds, ``None``
    when the probe timed out, and raises :class:`IcmpUnavailable` when the
    socket itself cannot be created or bound -- a permissions problem, which
    must not be reported as packet loss.
    """
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_ICMP)
    except OSError as exc:
        raise IcmpUnavailable(str(exc)) from exc
    try:
        try:
            sock.bind(("", 0))
        except OSError as exc:
            raise IcmpUnavailable(str(exc)) from exc
        sock.setblocking(False)
        ident = sock.getsockname()[1] & 0xFFFF
        packet = _build_echo(ident, sequence)
        started = time.monotonic()
        deadline = started + max(0.05, timeout_s)
        sock.sendto(packet, (address, 0))
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return None
            try:
                ready, _, _ = select.select([sock], [], [], remaining)
            except OSError:
                return None
            if not ready:
                return None
            try:
                data, _peer = sock.recvfrom(2048)
            except OSError:
                return None
            if not data:
                continue
            offset = (data[0] & 0x0F) * 4 if data[0] >> 4 == 4 else 0
            if len(data) < offset + 8:
                continue
            icmp_type, _code, _sum, _ident, icmp_seq = struct.unpack(
                "!BBHHH", data[offset : offset + 8]
            )
            # The kernel owns the identifier on a datagram ICMP socket, so the
            # only field that can be matched back is the sequence number.
            if icmp_type != _ICMP_ECHO_REPLY or icmp_seq != (sequence & 0xFFFF):
                continue
            return (time.monotonic() - started) * 1000.0
    except IcmpUnavailable:
        raise
    except OSError:
        return None
    finally:
        try:
            sock.close()
        except OSError:
            pass


# -------------------------------------------------------------- /proc readers
def _read_udp_snmp() -> Dict[str, int]:
    text = _read_text(Path("/proc/net/snmp"))
    if not text:
        return {}
    headers: List[str] = []
    values: Dict[str, int] = {}
    for line in text.splitlines():
        name, _, rest = line.partition(":")
        if name.strip() != "Udp":
            continue
        fields = rest.split()
        if not fields:
            continue
        if not headers:
            headers = fields
            continue
        for key, raw in zip(headers, fields):
            try:
                values[key] = int(raw)
            except ValueError:
                continue
        break
    return values


def _hex_port(field: str) -> int:
    _address, _, port = field.partition(":")
    try:
        return int(port, 16)
    except ValueError:
        return -1


def _read_udp_socket_drops(ports: Set[int]) -> int:
    """Sum of the per-socket ``drops`` column for sockets touching ``ports``.

    ``/proc/net/udp`` reports drops per socket, so both the receiving socket
    (local port 6980) and the sending socket (remote port 6980, ephemeral
    local port) have to be matched by either end of the tuple.
    """
    text = _read_text(Path("/proc/net/udp"))
    if not text:
        return 0
    total = 0
    for line in text.splitlines()[1:]:
        fields = line.split()
        if len(fields) < 13:
            continue
        if _hex_port(fields[1]) not in ports and _hex_port(fields[2]) not in ports:
            continue
        try:
            total += int(fields[-1])
        except ValueError:
            continue
    return total


# ------------------------------------------------------------------- monitor
class VbanMonitor:
    """One-second heartbeat of the VBAN link plus the local audio rings."""

    INTERVAL_S = 1.0
    CONFIG_REFRESH_S = 5.0
    PROBE_TIMEOUT_S = 0.4
    DROP_MEMORY_S = 10.0
    # Measured with pw-top for this deployment: 48 kHz, S16LE, stereo, and the
    # vban_session node quantised at 256 frames.  Scaled linearly if the user
    # changes the VBAN sample rate.
    FRAMES_PER_PACKET_48K = 256.0
    SNMP_ERROR_KEYS = ("InErrors", "RcvbufErrors", "SndbufErrors", "InCsumErrors")

    def __init__(
        self,
        env_path: Path,
        audio_counters: Callable[[], Dict[str, Any]],
        max_points: int = 180,
        interval_s: float = 1.0,
    ) -> None:
        self._env_path = Path(env_path)
        self._audio_counters = audio_counters
        self._max_points = max(20, int(max_points))
        self._interval = max(0.2, float(interval_s))

        self._lock = threading.Lock()
        self._points: Deque[Dict[str, Any]] = deque(maxlen=self._max_points)
        self._events: Deque[Dict[str, Any]] = deque(maxlen=30)
        self._thread: Optional[threading.Thread] = None
        self._stop = threading.Event()
        self._started_at = 0.0
        self._state = "idle"
        self._probe_error: Optional[str] = None
        self._sequence = 0
        self._tick_error: Optional[str] = None

        self._config: Dict[str, Any] = {}
        self._target = ""
        self._ports: Set[int] = set()
        self._threshold = 20.0
        self._frames_per_packet = self.FRAMES_PER_PACKET_48K
        self._config_at = 0.0
        self._prev: Optional[Dict[str, Any]] = None
        self._refresh_config(force=True)

    # ---------------------------------------------------------------- config
    def _load_env(self) -> Dict[str, str]:
        values: Dict[str, str] = {}
        try:
            text = self._env_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return values
        for raw in text.splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key = key.strip()
            if key.startswith("export "):
                key = key[len("export ") :].strip()
            values[key] = value.strip().strip('"').strip("'")
        return values

    @staticmethod
    def _as_int(value: Optional[str], fallback: int) -> int:
        try:
            return int(str(value).strip())
        except (TypeError, ValueError):
            return fallback

    def _refresh_config(self, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._config_at < self.CONFIG_REFRESH_S:
            return
        self._config_at = now
        env = self._load_env()
        sample_rate = max(8000, self._as_int(env.get("VBAN_SAMPLE_RATE"), 48000))
        recv_port = self._as_int(env.get("VBAN_RECV_PORT"), 6980)
        send_port = self._as_int(env.get("VBAN_SEND_PORT"), 6980)
        latency = self._as_int(env.get("VBAN_RECV_LATENCY_MS"), 20)
        target = (env.get("VOICEMEETER_IP") or "192.168.31.43").strip()
        config = {
            "voicemeeter_ip": target,
            "recv_port": recv_port,
            "send_port": send_port,
            "recv_stream": env.get("VBAN_RECV_STREAM") or "Stream1",
            "send_stream": env.get("VBAN_SEND_STREAM") or "Stream1",
            "sample_rate": sample_rate,
            "channels": self._as_int(env.get("VBAN_CHANNELS"), 2),
            "format": env.get("VBAN_FORMAT") or "S16LE",
        }
        with self._lock:
            self._config = config
            self._target = target
            self._ports = {recv_port, send_port}
            self._threshold = max(20.0, float(latency))
            self._frames_per_packet = max(
                1.0, round(sample_rate * self.FRAMES_PER_PACKET_48K / 48000.0)
            )

    def notify_config_changed(self) -> None:
        """Force the next tick to re-read vban.env (called after PUT /api/vban)."""
        self._config_at = 0.0

    # ------------------------------------------------------------------ tick
    def _audio(self) -> Dict[str, Any]:
        try:
            return dict(self._audio_counters() or {})
        except Exception:  # noqa: BLE001 - telemetry must never break the server
            return {}

    def _tick(self) -> None:
        started = time.monotonic()
        self._refresh_config()
        audio = self._audio()
        snmp = _read_udp_snmp()
        with self._lock:
            ports = set(self._ports)
            target = self._target
            frames_per_packet = self._frames_per_packet
            threshold = self._threshold
        socket_drops = _read_udp_socket_drops(ports)

        self._sequence = (self._sequence + 1) & 0xFFFF
        rtt: Optional[float] = None
        if target:
            try:
                rtt = icmp_round_trip(target, self._sequence, self.PROBE_TIMEOUT_S)
                self._probe_error = None
            except IcmpUnavailable as exc:
                # A refused socket is a permissions problem, not packet loss;
                # surfacing it separately keeps the uptime figure honest.
                self._probe_error = f"ICMP socket unavailable: {exc}"
                rtt = None
        lost = rtt is None

        prev = self._prev
        dt = self._interval
        if prev is not None:
            dt = started - float(prev["at"])
            if dt <= 0.05:
                dt = self._interval

        def delta(key: str, current: float, floor: float = 0.0) -> float:
            if prev is None:
                return floor
            return max(floor, current - float(prev.get(key, 0.0)))

        frames = float(audio.get("frames_out_total") or 0.0)
        frames_delta = delta("frames", frames)
        snmp_errors = 0
        for key in self.SNMP_ERROR_KEYS:
            snmp_errors += int(delta(f"snmp_{key}", float(snmp.get(key, 0)), 0))
        udp_drops = int(delta("socket_drops", float(socket_drops), 0)) + snmp_errors

        underruns = float(audio.get("output_underruns") or 0.0)
        overruns = float(audio.get("input_overruns") or 0.0)
        audio_drops = int(delta("underruns", underruns, 0)) + int(delta("overruns", overruns, 0))

        udp_tx = delta("snmp_OutDatagrams", float(snmp.get("OutDatagrams", 0)))
        udp_rx = delta("snmp_InDatagrams", float(snmp.get("InDatagrams", 0)))
        vban_tx_pps = frames_delta / frames_per_packet / dt

        previous_rtt: Optional[float] = None
        if prev is not None:
            previous_rtt = prev.get("rtt")
        jitter = abs(rtt - previous_rtt) if (rtt is not None and previous_rtt is not None) else None

        running = bool(audio.get("running"))
        reasons: List[str] = []
        if lost and self._probe_error:
            reasons.append("ICMP 探测不可用")
        elif lost:
            reasons.append("ICMP 探测超时")
        elif rtt is not None and rtt >= threshold:
            reasons.append(f"延迟过高 {rtt:.1f} ms")
        if udp_drops > 0:
            reasons.append(f"UDP 丢包 +{udp_drops}")
        if audio_drops > 0:
            reasons.append(f"音频环丢帧 +{audio_drops}")
        status = "down" if reasons else "up"

        now_wall = time.time()
        point = {
            "t": round(now_wall, 3),
            "rtt_ms": _round(rtt),
            "lost": lost,
            "jitter_ms": _round(jitter),
            "vban_tx_pps": round(vban_tx_pps, 1),
            "udp_tx_pps": round(udp_tx / dt, 1),
            "udp_rx_pps": round(udp_rx / dt, 1),
            "udp_drops": udp_drops,
            "audio_drops": audio_drops,
            "running": running,
            "status": status,
            "reason": "；".join(reasons),
        }

        self._prev = {
            "at": started,
            "frames": frames,
            "underruns": underruns,
            "overruns": overruns,
            "socket_drops": float(socket_drops),
            "rtt": rtt,
            "snmp_OutDatagrams": float(snmp.get("OutDatagrams", 0)),
            "snmp_InDatagrams": float(snmp.get("InDatagrams", 0)),
            **{
                f"snmp_{key}": float(snmp.get(key, 0))
                for key in self.SNMP_ERROR_KEYS
            },
        }

        with self._lock:
            self._points.append(point)
            if status != self._state:
                recovered = status == "up" and self._state == "down"
                self._state = status
                self._events.append(
                    {
                        "t": point["t"],
                        "status": status,
                        "text": "链路恢复" if recovered else (
                            "开始监控" if not reasons else f"链路异常：{point['reason']}"
                        ),
                    }
                )

    def _run(self) -> None:
        while not self._stop.is_set():
            started = time.monotonic()
            try:
                self._tick()
                self._tick_error = None
            except Exception as exc:  # noqa: BLE001 - never kill the sampler
                self._tick_error = f"{type(exc).__name__}: {exc}"
            elapsed = time.monotonic() - started
            self._stop.wait(max(0.05, self._interval - elapsed))

    # ------------------------------------------------------------- lifecycle
    def start(self) -> None:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop.clear()
            if self._started_at == 0.0:
                self._started_at = time.time()
            thread = threading.Thread(target=self._run, name="rvc-vban-mon", daemon=True)
            self._thread = thread
        thread.start()

    def ensure_started(self) -> None:
        self.start()

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        self._thread = None
        if thread is not None:
            thread.join(timeout=2.0)

    def reset(self) -> None:
        with self._lock:
            self._points.clear()
            self._events.clear()
            self._state = "idle"
            self._started_at = time.time()
            self._prev = None

    # --------------------------------------------------------------- reading
    def summary(self, window: int = 60) -> Dict[str, Any]:
        with self._lock:
            points = list(self._points)[-max(1, int(window)) :]
            threshold = self._threshold
            config = dict(self._config)
            interval_ms = round(self._interval * 1000)
            probe_error = self._probe_error
            tick_error = self._tick_error

        empty: Dict[str, Any] = {
            "window": int(window),
            "samples": 0,
            "top1_ms": None,
            "avg_ms": None,
            "bottom1_ms": None,
            "min_ms": None,
            "max_ms": None,
            "jitter_ms": None,
            "current_rtt_ms": None,
            "loss_pct": 0.0,
            "lost_count": 0,
            "uptime_pct": 0.0,
            "audio_drops": 0,
            "udp_drops": 0,
            "vban_tx_pps": 0.0,
            "avg_vban_tx_pps": 0.0,
            "avg_udp_tx_pps": 0.0,
            "avg_udp_rx_pps": 0.0,
            "threshold_ms": round(threshold, 1),
            "traffic_light": "idle",
            "unstable_reason": "等待首个采样",
            "running": False,
            "interval_ms": interval_ms,
            "target_ip": config.get("voicemeeter_ip", ""),
            "probe_error": probe_error,
            "tick_error": tick_error,
        }
        if not points:
            return empty

        rtts = [float(p["rtt_ms"]) for p in points if p["rtt_ms"] is not None]
        jitters = [float(p["jitter_ms"]) for p in points if p["jitter_ms"] is not None]
        latest = points[-1]
        lost_count = sum(1 for p in points if p["lost"])
        up_count = sum(1 for p in points if p["status"] == "up")
        total = len(points)

        top1 = _percentile(rtts, 0.01)
        avg = statistics.fmean(rtts) if rtts else None
        bottom1 = _percentile(rtts, 0.99)
        loss_pct = 100.0 * lost_count / total

        audio_drops = sum(int(p["audio_drops"]) for p in points)
        udp_drops = sum(int(p["udp_drops"]) for p in points)
        recent_cut = float(latest["t"]) - self.DROP_MEMORY_S
        recent_audio = sum(int(p["audio_drops"]) for p in points if p["t"] >= recent_cut)
        recent_udp = sum(int(p["udp_drops"]) for p in points if p["t"] >= recent_cut)

        reasons: List[str] = []
        if latest["lost"]:
            reasons.append("最新一次探测丢包")
        if bottom1 is None:
            reasons.append("暂无有效 RTT 采样")
        elif bottom1 >= threshold:
            reasons.append(f"Bottom 1% {bottom1:.1f} ms ≥ {threshold:.0f} ms")
        elif avg is not None and bottom1 - avg >= 15.0:
            reasons.append(f"尾部抖动 {bottom1 - avg:.1f} ms")
        if loss_pct > 2.0:
            reasons.append(f"探测丢包 {loss_pct:.1f}%")
        if recent_audio > 0:
            reasons.append(f"音频环丢帧 {recent_audio}")
        if recent_udp > 0:
            reasons.append(f"UDP 丢包 {recent_udp}")

        running = bool(latest["running"])
        if not config.get("voicemeeter_ip"):
            light = "idle"
        elif reasons:
            light = "red"
        else:
            light = "green"

        return {
            "window": int(window),
            "samples": total,
            "top1_ms": _round(top1),
            "avg_ms": _round(avg),
            "bottom1_ms": _round(bottom1),
            "min_ms": _round(min(rtts)) if rtts else None,
            "max_ms": _round(max(rtts)) if rtts else None,
            "jitter_ms": _round(statistics.fmean(jitters)) if jitters else None,
            "current_rtt_ms": _round(latest["rtt_ms"]),
            "loss_pct": round(loss_pct, 2),
            "lost_count": lost_count,
            "uptime_pct": round(100.0 * up_count / total, 2),
            "audio_drops": audio_drops,
            "udp_drops": udp_drops,
            "vban_tx_pps": round(float(latest["vban_tx_pps"]), 1),
            "avg_vban_tx_pps": round(
                statistics.fmean(float(p["vban_tx_pps"]) for p in points), 1
            ),
            "avg_udp_tx_pps": round(
                statistics.fmean(float(p["udp_tx_pps"]) for p in points), 1
            ),
            "avg_udp_rx_pps": round(
                statistics.fmean(float(p["udp_rx_pps"]) for p in points), 1
            ),
            "threshold_ms": round(threshold, 1),
            "traffic_light": light,
            "unstable_reason": "；".join(reasons),
            "running": running,
            "interval_ms": interval_ms,
            "target_ip": config.get("voicemeeter_ip", ""),
            "probe_error": probe_error,
            "tick_error": tick_error,
        }

    def snapshot(self, window: int = 60) -> Dict[str, Any]:
        span = max(1, int(window))
        with self._lock:
            config = dict(self._config)
            threshold = self._threshold
            points = list(self._points)[-span:]
            events = list(self._events)[-12:]
            interval_ms = round(self._interval * 1000)
            started_at = self._started_at
            probe_error = self._probe_error
            tick_error = self._tick_error
        return {
            "config": config,
            "threshold_ms": round(threshold, 1),
            "summary": self.summary(span),
            "points": points,
            "events": list(reversed(events)),
            "probe_error": probe_error,
            "tick_error": tick_error,
            "interval_ms": interval_ms,
            "sampled_at": points[-1]["t"] if points else time.time(),
            "started_at": started_at,
            "window": span,
        }
