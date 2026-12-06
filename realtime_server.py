#!/usr/bin/env python3
"""Headless realtime RVC service with a FastAPI control interface.

The audio path mirrors realtime_gui.py: sounddevice stream -> optional gate ->
RVC inference -> optional loudness mixing -> SOLA crossfade -> output device.
Configuration is persisted to configs/config.json in the same schema the
desktop GUI uses, so both front ends share one state.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import signal
import statistics
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Dict, List, Optional

# The audio callback is multithreaded through PortAudio; keep BLAS single
# threaded exactly as the desktop GUI does, and cap OpenMP for the same reason.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "4")

NOW_DIR = Path(__file__).resolve().parent
os.chdir(NOW_DIR)
if str(NOW_DIR) not in sys.path:
    sys.path.insert(0, str(NOW_DIR))

import librosa  # noqa: E402
import numpy as np  # noqa: E402
import sounddevice as sd  # noqa: E402
import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402
import torchaudio.transforms as tat  # noqa: E402
from fastapi import FastAPI, HTTPException, Query  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from pydantic import BaseModel  # noqa: E402

# configs/config.py is a singleton that calls argparse.parse_args() both at
# import time and in __init__, and rejects any flag it does not know.  Parse our
# own CLI first, then blank argv so the library always sees a bare command.
def _parse_cli() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Headless RVC realtime service")
    parser.add_argument("--host", default=os.environ.get("RVC_WEB_HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("RVC_WEB_PORT", "8765")))
    parser.add_argument(
        "--autostart-vc",
        action="store_true",
        default=os.environ.get("RVC_AUTOSTART_VC", "0") == "1",
        help="start audio conversion immediately on service start",
    )
    return parser.parse_args()


CLI = _parse_cli()
sys.argv = [sys.argv[0]]

from configs.config import Config  # noqa: E402

from infer import rtrvc as rvc_for_realtime  # noqa: E402
from tools.cuda_graph import run_cuda_graph  # noqa: E402
from tools.torchgate import TorchGate  # noqa: E402
import vban_manager  # noqa: E402
import telemetry  # noqa: E402

CONFIG_PATH = NOW_DIR / "configs" / "config.json"
WEIGHTS_DIR = NOW_DIR / "assets" / "weights"
INDICES_DIR = NOW_DIR / "assets" / "indices"
VBAN_ENV_PATH = NOW_DIR / "vban.env"
WEB_DIST = NOW_DIR / "realtime_web" / "dist"
# The control panel runs as the PipeWire user, so the drop-in lives in the home
# directory and can be rewritten plus reloaded without sudo.
VBAN_DROPIN_PATH = Path.home() / ".config" / "pipewire" / "pipewire.conf.d" / "99-rvc-vban.conf"
ROUTE_LOG_PATH = Path("/var/log/rvc-vban/route.log")

F0_METHODS = ("pm", "rmvpe", "fcpe")
FUNCTIONS = ("vc", "im")
SR_TYPES = ("sr_model", "sr_device")

DEFAULT_CONFIG: Dict[str, Any] = {
    "pth_path": "assets/weights/kikiV1.pth",
    "index_path": "assets/indices/kikiV1.index",
    "sg_hostapi": "PulseAudio",
    "sg_wasapi_exclusive": False,
    "sg_input_device": "rvc_vban_in.monitor",
    "sg_output_device": "rvc_vban_out",
    "sr_type": "sr_model",
    "threhold": -60.0,
    "pitch": 0.0,
    "formant": 0.0,
    "index_rate": 0.0,
    "rms_mix_rate": 0.5,
    "f0method": "rmvpe",
    "block_time": 0.28,
    "crossfade_length": 0.08,
    "extra_time": 2.0,
    "I_noise_reduce": False,
    "O_noise_reduce": False,
    "function": "vc",
    # Idle gating: once the input has been genuinely silent for `silence_hold`
    # seconds the GPU stops running empty inference blocks, and the wake path
    # rebuilds a blank context instead of splicing onto stale hidden state.
    "silence_skip": True,
    "silence_threshold": -55.0,
    "silence_hold": 1.5,
}

# Parameters that feed the buffers allocated in _rebuild_buffers/start_stream.
STRUCTURAL_KEYS = {
    "pth_path",
    "index_path",
    "sg_hostapi",
    "sg_wasapi_exclusive",
    "sg_input_device",
    "sg_output_device",
    "sr_type",
    "block_time",
    "crossfade_length",
    "extra_time",
}

# Parameters the audio callback reads every block; they need no restart.
HOT_KEYS = {
    "threhold",
    "pitch",
    "formant",
    "index_rate",
    "rms_mix_rate",
    "f0method",
    "I_noise_reduce",
    "O_noise_reduce",
    "function",
    "silence_skip",
    "silence_threshold",
    "silence_hold",
}

RANGES = {
    "threhold": (-60.0, 0.0),
    "pitch": (-16.0, 16.0),
    "formant": (-2.0, 2.0),
    "index_rate": (0.0, 1.0),
    "rms_mix_rate": (0.0, 1.0),
    "block_time": (0.02, 1.5),
    "crossfade_length": (0.01, 0.15),
    "extra_time": (0.05, 5.0),
    "silence_threshold": (-90.0, -20.0),
    "silence_hold": (0.2, 10.0),
}


def log(message: str, *args: Any) -> None:
    text = message % args if args else message
    print(f"[realtime] {text}", flush=True)


def read_vban_env() -> Dict[str, str]:
    values: Dict[str, str] = {}
    try:
        for raw in VBAN_ENV_PATH.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key = key.strip()
            if key.startswith("export "):
                key = key[len("export ") :].strip()
            values[key] = value.strip().strip('"').strip("'")
    except OSError:
        pass
    return values


def load_config() -> Dict[str, Any]:
    data = dict(DEFAULT_CONFIG)
    if CONFIG_PATH.is_file():
        try:
            stored = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(stored, dict):
                data.update({k: v for k, v in stored.items() if k in DEFAULT_CONFIG})
        except (OSError, json.JSONDecodeError) as exc:
            log("config.json is unreadable (%s); using defaults", exc)
    data.setdefault("function", "vc")
    if data.get("f0method") not in F0_METHODS:
        data["f0method"] = "rmvpe"
    if data.get("function") not in FUNCTIONS:
        data["function"] = "vc"
    if data.get("sr_type") not in SR_TYPES:
        data["sr_type"] = "sr_model"
    return data


def save_config(data: Dict[str, Any]) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary = CONFIG_PATH.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, CONFIG_PATH)


def _dbfs(samples: np.ndarray) -> float:
    """RMS level in dBFS, -120 floor so a silent stream still reports a number."""
    if samples.size == 0:
        return -120.0
    mean_square = float(np.mean(np.square(samples, dtype=np.float64)))
    if not math.isfinite(mean_square) or mean_square <= 1e-12:
        return -120.0
    return 10.0 * math.log10(mean_square)


def _max_frame_dbfs(samples: np.ndarray, frame_size: int) -> float:
    """Peak short-frame RMS in dBFS, one frame per zc (10 ms).

    The block RMS is the wrong statistic for an idle gate: a 400 ms block whose
    last 10 ms carries a consonant onset averages out to far below the
    threshold and the syllable would be swallowed.  Peaking over 10 ms frames
    keeps the attack, which is what the wake decision needs.
    """
    if samples.size == 0:
        return -120.0
    step = max(1, int(frame_size))
    usable = (samples.size // step) * step
    mean_sq = 0.0
    if usable > 0:
        frames = samples[:usable].reshape(-1, step)
        mean_sq = float(np.mean(np.square(frames, dtype=np.float64), axis=1).max())
    if usable < samples.size:
        tail = samples[usable:]
        mean_sq = max(mean_sq, float(np.mean(np.square(tail, dtype=np.float64))))
    if not math.isfinite(mean_sq) or mean_sq <= 1e-12:
        return -120.0
    return 10.0 * math.log10(mean_sq)


def rms_envelope_gpu(wav: torch.Tensor, frame_length: int, hop_length: int) -> torch.Tensor:
    """librosa.feature.rms on the GPU, without the host round trip.

    librosa uses center=True with zero padding, then frames the signal at
    hop_length and takes the root mean square of every frame.  A zero-padded
    average pool over the squared signal is the same operation; measured against
    librosa.feature.rms on 780M it agrees to 8e-8 absolute (rel 1e-6).
    """
    pad = frame_length // 2
    padded = torch.nn.functional.pad(wav.reshape(1, 1, -1), (pad, pad), mode="constant", value=0.0)
    power = torch.nn.functional.avg_pool1d(
        padded.square(), kernel_size=frame_length, stride=hop_length
    )
    # Keep the (1, frames) shape librosa returns; the caller slices [0, 0, :-1].
    return power.sqrt().reshape(1, -1)


def resolve_project_path(value: Optional[str]) -> Optional[Path]:
    if not value:
        return None
    candidate = Path(value)
    if not candidate.is_absolute():
        candidate = NOW_DIR / candidate
    return candidate.resolve()


def relative_to_project(path: Path) -> str:
    try:
        return str(path.resolve().relative_to(NOW_DIR))
    except ValueError:
        return str(path)


class _AudioRing:
    """Fixed-capacity interleaved float32 ring.

    PortAudio's PulseAudio path cannot accept a callback block larger than one
    PulseAudio shared memory block (65472 bytes, i.e. 8184 stereo float32 frames
    at 48 kHz).  The callbacks therefore run at a small block size and hand the
    samples to the inference thread through these rings, so block_time stays
    free to be whatever the model needs.  Bounded on purpose: on overflow the
    oldest frames are dropped so latency cannot creep up.
    """

    __slots__ = ("_buf", "_capacity", "_channels", "_read", "_size")

    def __init__(self, capacity: int, channels: int) -> None:
        self._capacity = max(1, int(capacity))
        self._channels = max(1, int(channels))
        self._buf = np.zeros((self._capacity, self._channels), dtype=np.float32)
        self._read = 0
        self._size = 0

    @property
    def available(self) -> int:
        return self._size

    def clear(self) -> None:
        self._read = 0
        self._size = 0

    def write(self, data: np.ndarray) -> int:
        frames = int(data.shape[0])
        if frames <= 0:
            return 0
        if frames > self._capacity:
            data = data[-self._capacity :]
            frames = self._capacity
        drop = self._size + frames - self._capacity
        if drop > 0:
            self._read = (self._read + drop) % self._capacity
            self._size -= drop
        start = (self._read + self._size) % self._capacity
        first = min(frames, self._capacity - start)
        self._buf[start : start + first] = data[:first]
        if first < frames:
            self._buf[: frames - first] = data[first:]
        self._size += frames
        return frames

    def drop(self, frames: int) -> int:
        frames = min(max(0, int(frames)), self._size)
        if frames:
            self._read = (self._read + frames) % self._capacity
            self._size -= frames
        return frames

    def read(self, frames: int) -> np.ndarray:
        frames = min(max(0, int(frames)), self._size)
        out = np.zeros((frames, self._channels), dtype=np.float32)
        self.read_into(out)
        return out

    def read_into(self, dst: np.ndarray) -> int:
        frames = min(int(dst.shape[0]), self._size)
        if frames <= 0:
            return 0
        first = min(frames, self._capacity - self._read)
        dst[:first] = self._buf[self._read : self._read + first]
        if first < frames:
            dst[first:frames] = self._buf[: frames - first]
        self._read = (self._read + frames) % self._capacity
        self._size -= frames
        return frames


class EngineState:
    """Everything that belongs to one running audio stream."""

    def __init__(self) -> None:
        self.rvc: Optional[rvc_for_realtime.RVC] = None
        self.stream: Optional[sd.Stream] = None
        self.samplerate = 0
        self.channels = 0
        self.zc = 0
        self.block_frame = 0
        # Frames per PortAudio callback.  Kept independent of block_frame, which
        # is the RVC inference block and can be far larger than one PulseAudio
        # shared memory block.
        self.io_block_frame = 0
        self.block_frame_16k = 0
        self.crossfade_frame = 0
        self.sola_buffer_frame = 0
        self.sola_search_frame = 0
        self.extra_frame = 0
        self.skip_head = 0
        self.return_length = 0
        self.delay_time = 0.0


class RealtimeEngine:
    def __init__(self) -> None:
        self.config = Config()
        self.lock = threading.RLock()
        self.config_path_lock = threading.Lock()
        self.params: Dict[str, Any] = load_config()
        self.state = EngineState()
        self.running = False
        self.loading = False
        self.restart_required = False
        self.last_error: Optional[str] = None
        self.metrics: Dict[str, Any] = {
            "infer_time_ms": 0,
            "sola_offset": 0,
            "callback_count": 0,
            "last_callback_ts": 0.0,
            "samplerate": 0,
            "channels": 0,
            "delay_time_ms": 0,
            "device": str(self.config.device),
            "is_half": bool(self.config.is_half),
            "gpu_name": self._gpu_name(),
            "input_rms_db": -120.0,
            "output_rms_db": -120.0,
            "output_underruns": 0,
            "io_block_frame": 0,
            "input_overruns": 0,
            "inference_sleeping": False,
            "sleep_skipped_blocks": 0,
            "sleep_wake_count": 0,
            "input_peak_db": -120.0,
        }

        # PortAudio callbacks and the inference thread meet at these two rings
        # and are otherwise independent.  See _AudioRing for why.
        self._io_lock = threading.Lock()
        self._in_cond = threading.Condition(self._io_lock)
        self._in_ring: Optional[_AudioRing] = None
        self._out_ring: Optional[_AudioRing] = None
        self._out_primed = False
        self._output_underruns = 0
        self._frames_out_total = 0
        self._input_overruns = 0
        self._worker_stop = threading.Event()
        self._worker: Optional[threading.Thread] = None

        # Idle gate.  `_silent_frames` counts frames already flushed through a
        # real inference pass, so the switch to sleep can never truncate the
        # tail of the block that preceded it.  `_sleep_preroll` keeps the last
        # crossfade+search window of input while asleep so the wake block joins
        # the blank context on a 90 ms ramp instead of a hard edge.
        self._sleeping = False
        self._silent_frames = 0
        self._sleep_preroll: Optional[np.ndarray] = None

        # Buffers reused by the callback; reallocated when the stream restarts.
        self.input_wav: Optional[torch.Tensor] = None
        self.input_wav_denoise: Optional[torch.Tensor] = None
        self.input_wav_res: Optional[torch.Tensor] = None
        self.rms_buffer = np.zeros(4, dtype="float32")
        self.sola_buffer: Optional[torch.Tensor] = None
        self.sola_den_kernel: Optional[torch.Tensor] = None
        self.nr_buffer: Optional[torch.Tensor] = None
        self.output_buffer: Optional[torch.Tensor] = None
        self.fade_in_window: Optional[torch.Tensor] = None
        self.fade_out_window: Optional[torch.Tensor] = None
        self.resampler = None
        self.resampler2 = None
        self.tg: Optional[TorchGate] = None

        self._hostapis: List[str] = []
        self._devices: List[Dict[str, Any]] = []

        # On-demand profiler.  It stays idle (zero barriers, zero allocations)
        # until /api/profile arms it, because a device-wide synchronise per stage
        # is exactly what must not happen on the steady-state path.
        self._profile_lock = threading.Lock()
        self._profile_remaining = 0
        self._profile_samples: List[Dict[str, float]] = []
        self._profile_meta: Dict[str, Any] = {}
        self._profile_done = threading.Event()
        self._profile_done.set()

        self.refresh_devices(reload=True)
        self.normalize_device_selection()

    # ------------------------------------------------------------------ device helpers
    def _gpu_name(self) -> str:
        try:
            if torch.cuda.is_available():
                return torch.cuda.get_device_name(0)
        except Exception:
            pass
        return "CPU"

    def refresh_devices(self, reload: bool = False) -> None:
        if reload:
            try:
                sd._terminate()
                sd._initialize()
            except Exception as exc:  # PortAudio can be strict after hot-plugging
                log("PortAudio re-initialise failed: %s", exc)
        devices = sd.query_devices()
        hostapis = sd.query_hostapis()
        for hostapi in hostapis:
            for index in hostapi["devices"]:
                devices[index]["hostapi_name"] = hostapi["name"]
        self._devices = [dict(device) for device in devices]
        self._hostapis = [hostapi["name"] for hostapi in hostapis]

    @property
    def hostapis(self) -> List[str]:
        return list(self._hostapis)

    def _devices_for(self, hostapi: str, direction: str) -> List[Dict[str, Any]]:
        key = "max_input_channels" if direction == "input" else "max_output_channels"
        return [
            {
                "name": device["name"],
                "index": device["index"],
                "hostapi": device.get("hostapi_name", ""),
                "default_samplerate": float(device.get("default_samplerate", 0.0)),
                "max_input_channels": int(device.get("max_input_channels", 0)),
                "max_output_channels": int(device.get("max_output_channels", 0)),
            }
            for device in self._devices
            if device.get(key, 0) > 0 and device.get("hostapi_name") == hostapi
        ]

    def list_devices(self, hostapi: Optional[str] = None) -> Dict[str, Any]:
        selected = hostapi if hostapi in self._hostapis else None
        if selected is None:
            selected = self.params.get("sg_hostapi")
        if selected not in self._hostapis:
            selected = "PulseAudio" if "PulseAudio" in self._hostapis else (self._hostapis[0] if self._hostapis else "")
        return {
            "hostapis": self.hostapis,
            "selected_hostapi": selected,
            "input_devices": self._devices_for(selected, "input") if selected else [],
            "output_devices": self._devices_for(selected, "output") if selected else [],
        }

    def _pick_device(self, hostapi: str, direction: str, preferred: str) -> str:
        devices = self._devices_for(hostapi, direction)
        names = [device["name"] for device in devices]
        if preferred in names:
            return preferred
        for favourite in ("rvc_vban_in.monitor", "rvc_vban_out"):
            if favourite in names:
                return favourite
        if direction == "input":
            default_index = sd.default.device[0]
        else:
            default_index = sd.default.device[1]
        for device in devices:
            if device["index"] == default_index:
                return device["name"]
        return names[0] if names else ""

    def normalize_device_selection(self) -> bool:
        """Make sure the stored host API and devices exist on this machine."""
        changed = False
        hostapi = self.params.get("sg_hostapi")
        if hostapi not in self._hostapis:
            for candidate in ("PulseAudio", "ALSA"):
                if candidate in self._hostapis:
                    hostapi = candidate
                    break
            else:
                hostapi = self._hostapis[0] if self._hostapis else ""
            self.params["sg_hostapi"] = hostapi
            changed = True
        if hostapi:
            for direction, key, preferred in (
                ("input", "sg_input_device", self.params.get("sg_input_device", "")),
                ("output", "sg_output_device", self.params.get("sg_output_device", "")),
            ):
                chosen = self._pick_device(hostapi, direction, preferred or "")
                if chosen != self.params.get(key):
                    self.params[key] = chosen
                    changed = True
        if changed:
            self._persist()
        return changed

    # ------------------------------------------------------------------ persistence
    def _persist(self) -> None:
        with self.config_path_lock:
            save_config(self.params)

    # ------------------------------------------------------------------ model helpers
    def list_models(self) -> Dict[str, List[str]]:
        weights = sorted(relative_to_project(path) for path in WEIGHTS_DIR.glob("*.pth"))
        indices = sorted(relative_to_project(path) for path in INDICES_DIR.glob("*.index"))
        return {"weights": weights, "indices": indices}

    def _validate_model_paths(self, params: Dict[str, Any]) -> None:
        model_path = resolve_project_path(params.get("pth_path"))
        if model_path is None or not model_path.is_file():
            raise ValueError(f"pth file not found: {params.get('pth_path')}")
        index_rate = float(params.get("index_rate", 0.0))
        index_path = resolve_project_path(params.get("index_path"))
        if index_path is not None and not index_path.is_file() and index_rate > 0:
            raise ValueError(f"index file not found: {params.get('index_path')}")
        if index_rate > 0 and index_path is None:
            raise ValueError("index_rate > 0 requires an index file")

    def _device_indices(self) -> tuple[int, int]:
        hostapi = self.params["sg_hostapi"]
        inputs = self._devices_for(hostapi, "input")
        outputs = self._devices_for(hostapi, "output")
        input_index = next(
            (device["index"] for device in inputs if device["name"] == self.params["sg_input_device"]),
            None,
        )
        output_index = next(
            (device["index"] for device in outputs if device["name"] == self.params["sg_output_device"]),
            None,
        )
        if input_index is None:
            raise ValueError(f"input device not found in {hostapi}: {self.params['sg_input_device']}")
        if output_index is None:
            raise ValueError(f"output device not found in {hostapi}: {self.params['sg_output_device']}")
        return int(input_index), int(output_index)

    def _device_samplerate(self, device_index: int) -> int:
        return int(round(float(sd.query_devices(device_index)["default_samplerate"])))

    def _device_channels(self, input_index: int, output_index: int) -> int:
        max_in = int(sd.query_devices(input_index)["max_input_channels"])
        max_out = int(sd.query_devices(output_index)["max_output_channels"])
        return max(1, min(max_in, max_out, 2))

    # ------------------------------------------------------------------ audio setup
    def _rebuild_buffers(self) -> None:
        state = self.state
        device = self.config.device
        state.zc = state.samplerate // 100
        state.block_frame = int(round(self.params["block_time"] * state.samplerate / state.zc)) * state.zc
        state.block_frame_16k = 160 * state.block_frame // state.zc
        state.crossfade_frame = int(round(self.params["crossfade_length"] * state.samplerate / state.zc)) * state.zc
        state.sola_buffer_frame = min(state.crossfade_frame, 4 * state.zc)
        state.sola_search_frame = state.zc
        state.extra_frame = int(round(self.params["extra_time"] * state.samplerate / state.zc)) * state.zc

        total = state.extra_frame + state.crossfade_frame + state.sola_search_frame + state.block_frame
        self.input_wav = torch.zeros(total, device=device, dtype=torch.float32)
        self.input_wav_denoise = self.input_wav.clone()
        self.input_wav_res = torch.zeros(160 * total // state.zc, device=device, dtype=torch.float32)
        self.rms_buffer = np.zeros(4 * state.zc, dtype="float32")
        self.sola_buffer = torch.zeros(state.sola_buffer_frame, device=device, dtype=torch.float32)
        self.sola_den_kernel = torch.ones(
            1, 1, state.sola_buffer_frame, device=device, dtype=torch.float32
        )
        self.nr_buffer = self.sola_buffer.clone()
        self.output_buffer = self.input_wav.clone()
        state.skip_head = state.extra_frame // state.zc
        state.return_length = (state.block_frame + state.sola_buffer_frame + state.sola_search_frame) // state.zc
        self.fade_in_window = (
            torch.sin(
                0.5
                * np.pi
                * torch.linspace(
                    0.0,
                    1.0,
                    steps=state.sola_buffer_frame,
                    device=device,
                    dtype=torch.float32,
                )
            )
            ** 2
        )
        self.fade_out_window = 1 - self.fade_in_window
        self.resampler = tat.Resample(
            orig_freq=state.samplerate, new_freq=16000, dtype=torch.float32
        ).to(device)
        if self.state.rvc.tgt_sr != state.samplerate:
            self.resampler2 = tat.Resample(
                orig_freq=self.state.rvc.tgt_sr, new_freq=state.samplerate, dtype=torch.float32
            ).to(device)
        else:
            self.resampler2 = None
        self.tg = TorchGate(sr=state.samplerate, n_fft=4 * state.zc, prop_decrease=0.9).to(device)

        # PortAudio's PulseAudio backend writes into one shared memory block per
        # pa_stream_begin_write() call, and that block tops out at 65472 bytes
        # (pa_mempool_block_size_max).  At 48 kHz stereo float32 that is 8184
        # frames, so a callback block derived from block_time (0.35 s = 16800
        # frames = 134400 bytes) can never be written: libpulse rejects the
        # over-long write and libportaudio ignores the error, which produced a
        # digital silence with no diagnostic anywhere.  20 ms fits with margin
        # and matches PipeWire-Pulse's own 7680 byte minreq.
        max_safe_frames = max(256, 32768 // max(1, state.channels * 4))
        state.io_block_frame = max(
            1, min(state.block_frame, max(state.zc, min(2 * state.zc, max_safe_frames)))
        )
        ring_cap = max(state.block_frame * 3, state.io_block_frame * 8)
        self._in_ring = _AudioRing(ring_cap, state.channels)
        self._out_ring = _AudioRing(ring_cap, state.channels)
        self._out_primed = False
        self._output_underruns = 0
        self._frames_out_total = 0
        self._input_overruns = 0
        self._sleeping = False
        self._silent_frames = 0
        self._sleep_preroll = np.zeros(
            state.crossfade_frame + state.sola_search_frame, dtype=np.float32
        )

    def _append_sleep_preroll(self, mono: np.ndarray) -> None:
        """Shift the last preroll_len input frames right and append `mono`.

        Runs while the engine sleeps, i.e. deliberately without touching a
        single torch tensor, so an idle stream costs one memset per block.
        """
        preroll = self._sleep_preroll
        if preroll is None or preroll.size == 0:
            return
        take = min(mono.shape[0], preroll.size)
        if take <= 0:
            return
        if take < preroll.size:
            preroll[:-take] = preroll[take:]
        preroll[-take:] = mono[-take:]

    # ------------------------------------------------------------------ start / stop
    def start(self, overrides: Optional[Dict[str, Any]] = None) -> None:
        with self.lock:
            if self.running:
                raise RuntimeError("already running")
            if overrides:
                self._apply_params_locked(overrides, persist=True)
            self._validate_model_paths(self.params)
            self.loading = True
            self.last_error = None
        try:
            self._start_locked()
        except Exception as exc:
            with self.lock:
                self.loading = False
                self.last_error = f"{type(exc).__name__}: {exc}"
                self._teardown_locked()
            log("start failed: %s", traceback.format_exc())
            raise
        with self.lock:
            self.loading = False
            self.running = True
            self.restart_required = False
        log("stream started: %d Hz, %d ch, delay %.0f ms", self.state.samplerate,
            self.state.channels, self.state.delay_time * 1000)

    def _start_locked(self) -> None:
        torch.cuda.empty_cache()
        previous = self.state.rvc if self.state.rvc is not None else None
        rvc = rvc_for_realtime.RVC(
            self.params["pitch"],
            self.params["formant"],
            self.params["pth_path"],
            self.params["index_path"],
            self.params["index_rate"],
            self.config,
            previous,
        )
        # RVC swallows exceptions internally; without net_g the load failed.
        if getattr(rvc, "net_g", None) is None:
            raise RuntimeError("failed to load the RVC voice model; see service log")
        self.state.rvc = rvc

        input_index, output_index = self._device_indices()
        if self.params["sr_type"] == "sr_model":
            self.state.samplerate = int(rvc.tgt_sr)
        else:
            self.state.samplerate = self._device_samplerate(input_index)
        self.state.channels = self._device_channels(input_index, output_index)
        self._rebuild_buffers()

        extra_settings = None
        if "WASAPI" in self.params["sg_hostapi"] and self.params.get("sg_wasapi_exclusive"):
            extra_settings = sd.WasapiSettings(exclusive=True)

        # Compile the ROCm/MIOpen kernels before the stream is opened; the first
        # inference costs about 11 s on gfx1103 and would otherwise starve the
        # PortAudio callback thread.
        self._prewarm()

        # The inference thread owns all DSP work from here on; the PortAudio
        # callback only moves samples between the rings above and never touches
        # a torch tensor, so a 120 ms inference block cannot starve the audio
        # device and a 20 ms device block cannot overflow PulseAudio.
        self._worker_stop.clear()
        worker = threading.Thread(target=self._infer_loop, name="rvc-infer", daemon=True)
        self._worker = worker
        worker.start()

        stream = sd.Stream(
            callback=self.audio_callback,
            blocksize=self.state.io_block_frame,
            samplerate=self.state.samplerate,
            channels=self.state.channels,
            dtype="float32",
            device=(input_index, output_index),
            extra_settings=extra_settings,
        )
        stream.start()
        self.state.stream = stream
        latency = stream.latency[-1] if stream.latency else 0.0
        # Report the algorithmic latency the user actually hears: one inference
        # block plus the cushion the output ring holds before it starts playing.
        cushion_sec = min(self.state.block_frame, 2 * self.state.io_block_frame) / float(
            self.state.samplerate
        )
        delay = (
            latency
            + self.params["block_time"]
            + self.params["crossfade_length"]
            + 0.01
            + cushion_sec
        )
        if self.params["I_noise_reduce"]:
            delay += min(self.params["crossfade_length"], 0.04)
        self.state.delay_time = delay
        self.metrics.update(
            samplerate=self.state.samplerate,
            channels=self.state.channels,
            delay_time_ms=round(delay * 1000),
            infer_time_ms=0,
            sola_offset=0,
            callback_count=0,
            last_callback_ts=0.0,
            input_rms_db=-120.0,
            output_rms_db=-120.0,
            output_underruns=0,
            io_block_frame=self.state.io_block_frame,
            input_overruns=0,
            inference_sleeping=False,
            sleep_skipped_blocks=0,
            sleep_wake_count=0,
            input_peak_db=-120.0,
        )

    def _prewarm(self) -> None:
        """Run one full inference so kernel autotuning happens outside the callback."""
        if self.state.rvc is None or self.input_wav_res is None:
            return
        started = time.perf_counter()
        try:
            samples = self.input_wav_res.shape[0]
            phase = torch.arange(samples, device=self.config.device, dtype=torch.float32)
            probe = 0.05 * torch.sin(2 * np.pi * 220.0 * phase / 16000.0)
            self.input_wav_res.copy_(probe)
            self.state.rvc.infer(
                self.input_wav_res,
                self.state.block_frame_16k,
                self.state.skip_head,
                self.state.return_length,
                self.params["f0method"],
            )
            torch.cuda.synchronize(self.config.device)
            log("prewarm finished in %.0f ms", (time.perf_counter() - started) * 1000)
        except Exception:
            log("prewarm failed: %s", traceback.format_exc())
        finally:
            for tensor in (self.input_wav, self.input_wav_denoise, self.input_wav_res,
                           self.output_buffer, self.sola_buffer, self.nr_buffer):
                if tensor is not None:
                    tensor.zero_()
            if self.state.rvc is not None:
                self.state.rvc.cache_pitch.zero_()
                self.state.rvc.cache_pitchf.zero_()

    def _teardown_locked(self) -> None:
        stream = self.state.stream
        self.state.stream = None
        if stream is not None:
            # A clean stop drains the PulseAudio stream; abort() was what made
            # libpulse raise the pa_memblock refcount assertion on restart.
            try:
                stream.stop()
            except Exception:
                try:
                    stream.abort()
                except Exception:
                    pass
            try:
                stream.close()
            except Exception:
                pass
        worker = self._worker
        self._worker = None
        self._worker_stop.set()
        with self._io_lock:
            self._in_cond.notify_all()
        if worker is not None:
            # _infer_loop never takes self.lock, so joining here cannot deadlock.
            worker.join(timeout=5.0)
            if worker.is_alive():
                log("inference thread did not stop within 5 s")
        with self._io_lock:
            if self._in_ring is not None:
                self._in_ring.clear()
            if self._out_ring is not None:
                self._out_ring.clear()
            self._out_primed = False
        self.running = False

    def stop(self) -> None:
        with self.lock:
            self._teardown_locked()
        log("stream stopped")

    def restart(self) -> None:
        with self.lock:
            was_running = self.running
        self.stop()
        if was_running:
            self.start()

    # ------------------------------------------------------------------ parameters
    def _coerce(self, key: str, value: Any) -> Any:
        if key in RANGES:
            number = float(value)
            low, high = RANGES[key]
            return max(low, min(high, number))
        if key in ("sg_wasapi_exclusive", "I_noise_reduce", "O_noise_reduce", "silence_skip"):
            return bool(value)
        if key == "f0method":
            if value not in F0_METHODS:
                raise ValueError(f"unsupported f0method: {value}")
            return value
        if key == "function":
            if value not in FUNCTIONS:
                raise ValueError(f"unsupported function: {value}")
            return value
        if key == "sr_type":
            if value not in SR_TYPES:
                raise ValueError(f"unsupported sr_type: {value}")
            return value
        return value

    def _apply_params_locked(self, updates: Dict[str, Any], persist: bool) -> Dict[str, Any]:
        applied_hot: List[str] = []
        applied_cold: List[str] = []
        for key, raw in updates.items():
            if key not in DEFAULT_CONFIG:
                continue
            value = self._coerce(key, raw)
            if self.params.get(key) == value:
                continue
            self.params[key] = value
            if key in STRUCTURAL_KEYS:
                applied_cold.append(key)
            else:
                applied_hot.append(key)
        if applied_hot:
            self._apply_hot_locked(applied_hot)
        if applied_cold and self.running:
            self.restart_required = True
        if persist:
            self._persist()
        return {"hot": applied_hot, "cold": applied_cold}

    def _apply_hot_locked(self, keys: List[str]) -> None:
        rvc = self.state.rvc
        if rvc is not None:
            if "pitch" in keys:
                rvc.change_key(self.params["pitch"])
            if "formant" in keys:
                rvc.change_formant(self.params["formant"])
            if "index_rate" in keys:
                try:
                    rvc.change_index_rate(self.params["index_rate"])
                except Exception as exc:
                    self.last_error = f"index switch failed: {exc}"
        if "I_noise_reduce" in keys and self.state.stream is not None:
            delta = min(self.params["crossfade_length"], 0.04)
            self.state.delay_time += delta if self.params["I_noise_reduce"] else -delta
            self.metrics["delay_time_ms"] = round(self.state.delay_time * 1000)

    def update_params(self, updates: Dict[str, Any]) -> Dict[str, Any]:
        with self.lock:
            result = self._apply_params_locked(updates, persist=True)
        return result

    # ------------------------------------------------------------------ callback
    def audio_callback(self, indata, outdata, frames, times, status) -> None:
        """PortAudio callback: memcpy only, no torch, no allocation beyond a view.

        Runs once per io_block_frame (20 ms), so it has to stay far below the
        PulseAudio block deadline; all inference happens on the worker thread.
        """
        state = self.state
        with self._io_lock:
            in_ring = self._in_ring
            out_ring = self._out_ring
            if in_ring is None or out_ring is None:
                outdata.fill(0)
                return
            in_ring.write(indata)
            if in_ring.available >= state.block_frame:
                self._in_cond.notify()
            if not self._out_primed:
                outdata.fill(0)
                return
            got = out_ring.read_into(outdata)
            if got > 0:
                self._frames_out_total += got
            if got < frames:
                outdata[got:].fill(0)
                self._output_underruns += 1
            self.metrics["output_underruns"] = self._output_underruns

    def audio_counters(self) -> Dict[str, Any]:
        """Counters for the out-of-band monitor; never blocks the callback.

        ``frames_out_total`` is what turns into the VBAN packet rate once
        divided by the 256 frames per packet the vban_session node uses, and
        ``input_overruns`` counts the frames the worker had to drop because
        inference fell behind.
        """
        with self._io_lock:
            return {
                "running": self.running,
                "samplerate": int(self.state.samplerate),
                "frames_out_total": self._frames_out_total,
                "output_underruns": self._output_underruns,
                "input_overruns": self._input_overruns,
            }

    # ------------------------------------------------------------------ worker
    def _infer_loop(self) -> None:
        """Consume whole block_time slices from the input ring, forever.

        Kept off the PortAudio callback so a slow block only fills the output
        ring late instead of missing a device deadline.
        """
        state = self.state
        while not self._worker_stop.is_set():
            with self._io_lock:
                in_ring = self._in_ring
                if in_ring is None:
                    self._in_cond.wait(timeout=0.05)
                    continue
                if in_ring.available < state.block_frame:
                    self._in_cond.wait(timeout=0.05)
                    continue
                # Only drop when inference has genuinely fallen behind
                # (a whole extra block queued up).  Dropping a partial remainder
                # would break sample conservation: 16800 is not a multiple of the
                # 960-frame callback, so 480 frames are normal, not backlog.
                if in_ring.available >= state.block_frame * 2:
                    in_ring.drop(in_ring.available - state.block_frame)
                    self._input_overruns += 1
                block_in = in_ring.read(state.block_frame)
            if block_in.shape[0] < state.block_frame:
                continue
            block_out = self._process_block(block_in)
            if self._worker_stop.is_set():
                break
            with self._io_lock:
                out_ring = self._out_ring
                if out_ring is None:
                    continue
                if not self._out_primed:
                    # A short silence cushion absorbs callback jitter before the
                    # first real block lands; it is the same amount delay_time_ms
                    # already accounts for.
                    cushion = min(state.block_frame, 2 * state.io_block_frame)
                    out_ring.write(np.zeros((cushion, state.channels), dtype=np.float32))
                    self._out_primed = True
                else:
                    max_keep = state.block_frame + 4 * state.io_block_frame
                    if out_ring.available > max_keep:
                        out_ring.drop(out_ring.available - (state.block_frame + 2 * state.io_block_frame))
                out_ring.write(block_out)
                self.metrics["output_underruns"] = self._output_underruns
                self.metrics["input_overruns"] = self._input_overruns

    def _sleep_metrics(self, peak_frame_db: float, in_rms_db: float, out_db: float) -> None:
        """Per-block bookkeeping shared by the sleeping and shutdown paths."""
        self.metrics["infer_time_ms"] = 0
        self.metrics["sola_offset"] = 0
        self.metrics["callback_count"] = int(self.metrics["callback_count"]) + 1
        self.metrics["last_callback_ts"] = time.time()
        self.metrics["input_rms_db"] = round(in_rms_db, 1)
        self.metrics["input_peak_db"] = round(peak_frame_db, 1)
        self.metrics["output_rms_db"] = round(out_db, 1)
        self.metrics["inference_sleeping"] = True
        self.metrics["sleep_skipped_blocks"] = int(self.metrics["sleep_skipped_blocks"]) + 1

    def _sleep_output(self, peak_frame_db: float, in_rms_db: float) -> np.ndarray:
        """Emit one block of true silence without touching the GPU."""
        state = self.state
        out = np.zeros((state.block_frame, state.channels), dtype=np.float32)
        self._sleep_metrics(peak_frame_db, in_rms_db, -120.0)
        return out

    def _enter_sleep(
        self, indata: np.ndarray, peak_frame_db: float, in_rms_db: float
    ) -> np.ndarray:
        """Active -> idle: fade the pending SOLA tail out, then stop queueing work.

        `sola_buffer` holds the last crossfade window the previous block left
        behind.  Playing it through `fade_out_window` makes the transition
        C1-continuous instead of cutting the tail mid-cycle, which is the
        difference between a soft decay and a click on the VBAN stream.
        """
        state = self.state
        out = np.zeros((state.block_frame, state.channels), dtype=np.float32)
        if self.sola_buffer is not None and self.fade_out_window is not None:
            tail = (self.sola_buffer * self.fade_out_window).detach().cpu().numpy()
            np.nan_to_num(tail, copy=False, nan=0.0, posinf=1.0, neginf=-1.0)
            n = min(tail.shape[0], state.block_frame)
            if n > 0:
                out[:n, :] = tail[:n, None]
            self.sola_buffer.zero_()
        if self._sleep_preroll is not None:
            self._sleep_preroll.fill(0.0)
        self._append_sleep_preroll(indata)
        self._sleeping = True
        self._silent_frames = 0
        self._sleep_metrics(peak_frame_db, in_rms_db, _dbfs(out))
        return out

    def _process_block(self, indata: np.ndarray) -> np.ndarray:
        """Run the full realtime pipeline on one block_time slice."""
        start_time = time.perf_counter()
        state = self.state
        # A device-wide barrier per stage is only acceptable while profiling.
        # When the profiler is idle this costs one integer comparison.
        profiling = self._profile_remaining > 0
        profile: Dict[str, Any] = {}
        gpu_device = torch.device(self.config.device) if str(self.config.device).startswith("cuda") else None
        if profiling and gpu_device is not None:
            torch.cuda.synchronize(gpu_device)
        rvc_timings: Dict[str, Any] = {}
        stage_start = [start_time]

        def mark(name: str) -> None:
            if not profiling:
                return
            # config.device is the string "cuda:0", not a torch.device, so the
            # type has to be read from the prefix.
            if gpu_device is not None:
                torch.cuda.synchronize(gpu_device)
            now = time.perf_counter()
            profile[name] = round((now - stage_start[0]) * 1000.0, 3)
            stage_start[0] = now

        try:
            rvc = state.rvc
            if rvc is None or self.input_wav is None:
                return np.zeros((state.block_frame, state.channels), dtype=np.float32)
            zc = state.zc
            params = self.params
            mark("accumulated_start")
            indata = librosa.to_mono(indata.T)
            if float(params["threhold"]) > -60:
                indata = np.append(self.rms_buffer, indata)
                rms = librosa.feature.rms(y=indata, frame_length=4 * zc, hop_length=zc)[:, 2:]
                self.rms_buffer[:] = indata[-4 * zc :]
                indata = indata[2 * zc - zc // 2 :]
                db_threhold = librosa.amplitude_to_db(rms, ref=1.0)[0] < float(params["threhold"])
                for i in range(db_threhold.shape[0]):
                    if db_threhold[i]:
                        indata[i * zc : (i + 1) * zc] = 0
                indata = indata[zc // 2 :]

            # ------------------------------------------------------ idle gate
            # The decision uses the peak 10 ms frame level, not the block RMS:
            # a 400 ms block holding one syllable onset averages far below the
            # threshold, and gating on it would swallow the attack.
            peak_frame_db = _max_frame_dbfs(indata, zc)
            in_rms_db = _dbfs(indata)
            skip_enabled = (
                bool(params.get("silence_skip", True))
                and params["function"] == "vc"
                # The profiler samples every block; sleeping would starve it.
                and not profiling
            )
            silent_block = skip_enabled and peak_frame_db < float(
                params.get("silence_threshold", -55.0)
            )
            woke_from_sleep = False
            if silent_block:
                if self._sleeping:
                    self._append_sleep_preroll(indata)
                    return self._sleep_output(peak_frame_db, in_rms_db)
                # Everything the last real block produced must reach the output
                # before inference stops: the SOLA window plus the search frame
                # are still in flight, and the input denoiser holds another
                # crossfade of its own.  `_silent_frames` only counts frames
                # already flushed through a full pass, so a block_time longer
                # than silence_hold cannot cut the preceding tail short.
                nr_extra = state.sola_buffer_frame if params["I_noise_reduce"] else 0
                min_drain = (
                    state.crossfade_frame
                    + state.sola_search_frame
                    + state.sola_buffer_frame
                    + nr_extra
                )
                hold_frames = max(
                    min_drain,
                    int(round(float(params.get("silence_hold", 1.5)) * state.samplerate)),
                )
                if self._out_primed and self._silent_frames >= hold_frames:
                    return self._enter_sleep(indata, peak_frame_db, in_rms_db)
                self._silent_frames += state.block_frame
            else:
                self._silent_frames = 0
                if self._sleeping:
                    self._sleeping = False
                    woke_from_sleep = True
                    self.metrics["sleep_wake_count"] = (
                        int(self.metrics["sleep_wake_count"]) + 1
                    )

            if woke_from_sleep:
                # The transformer context *is* input_wav: every block is attended
                # to through this ring.  Splicing new audio onto state that was
                # frozen before the pause would condition on an arbitrary point
                # of a different sentence, so the context is rebuilt as true
                # silence and the new block joins it across the preroll ramp.
                self.input_wav.zero_()
                if self.input_wav_denoise is not None:
                    self.input_wav_denoise.zero_()
                self.input_wav_res.zero_()
                self.sola_buffer.zero_()
                if self.nr_buffer is not None:
                    self.nr_buffer.zero_()
                self.output_buffer.zero_()
                if rvc is not None:
                    # get_f0_post maps unvoiced frames to coarse 1 / continuous 0,
                    # so the pitch cache carries that same "silence" code.
                    rvc.cache_pitch.fill_(1)
                    rvc.cache_pitchf.zero_()
                preroll = self._sleep_preroll
                if preroll is not None and preroll.size:
                    n = min(preroll.size, self.input_wav.shape[0] - indata.shape[0])
                    if n > 0:
                        ramp = torch.from_numpy(preroll[-n:].copy()).to(self.config.device)
                        self.input_wav[-indata.shape[0] - n : -indata.shape[0]] = ramp
                        if self.input_wav_denoise is not None:
                            self.input_wav_denoise[-indata.shape[0] - n : -indata.shape[0]] = ramp
                    preroll.fill(0.0)
            else:
                self.input_wav[: -state.block_frame] = self.input_wav[state.block_frame :].clone()
            self.input_wav[-indata.shape[0] :] = torch.from_numpy(indata).to(self.config.device)
            if not woke_from_sleep:
                self.input_wav_res[: -state.block_frame_16k] = self.input_wav_res[
                    state.block_frame_16k :
                ].clone()
            mark("capture_ms")

            if params["I_noise_reduce"]:
                if not woke_from_sleep:
                    self.input_wav_denoise[: -state.block_frame] = self.input_wav_denoise[
                        state.block_frame :
                    ].clone()
                input_wav = self.input_wav[-state.sola_buffer_frame - state.block_frame :]
                input_wav = self.tg(input_wav.unsqueeze(0), self.input_wav.unsqueeze(0)).squeeze(0)
                input_wav[: state.sola_buffer_frame] *= self.fade_in_window
                input_wav[: state.sola_buffer_frame] += self.nr_buffer * self.fade_out_window
                self.input_wav_denoise[-state.block_frame :] = input_wav[: state.block_frame]
                self.nr_buffer[:] = input_wav[state.block_frame :]
                if woke_from_sleep:
                    # Resample the whole crossfade window as well, not just the
                    # block, so the model sees the ramp rather than a step.
                    tail_len = state.crossfade_frame + state.sola_search_frame + state.block_frame
                    tail_zc = tail_len // zc
                    with torch.no_grad():
                        self.input_wav_res[-160 * (tail_zc + 1) :] = self.resampler(
                            self.input_wav_denoise[-(tail_len + 2 * zc) :]
                        )[160:]
                else:
                    resample_input = self.input_wav_denoise[-state.block_frame - 2 * zc :]
                    self.input_wav_res[-state.block_frame_16k - 160 :] = run_cuda_graph(
                        self.resampler,
                        "realtime-input-resample",
                        lambda audio: self.resampler(audio),
                        resample_input,
                    )[160:]
            elif woke_from_sleep:
                tail_len = state.crossfade_frame + state.sola_search_frame + state.block_frame
                tail_zc = tail_len // zc
                with torch.no_grad():
                    self.input_wav_res[-160 * (tail_zc + 1) :] = self.resampler(
                        self.input_wav[-(tail_len + 2 * zc) :]
                    )[160:]
            else:
                resample_input = self.input_wav[-indata.shape[0] - 2 * zc :]
                self.input_wav_res[-160 * (indata.shape[0] // zc + 1) :] = run_cuda_graph(
                    self.resampler,
                    "realtime-input-resample",
                    lambda audio: self.resampler(audio),
                    resample_input,
                )[160:]
            mark("resample_in_ms")

            if params["function"] == "vc":
                infer_wav = rvc.infer(
                    self.input_wav_res,
                    state.block_frame_16k,
                    state.skip_head,
                    state.return_length,
                    params["f0method"],
                    rvc_timings if profiling else None,
                )
                mark("rvc_infer_ms")
                if self.resampler2 is not None:
                    infer_wav = run_cuda_graph(
                        self.resampler2,
                        "realtime-output-resample",
                        lambda audio: self.resampler2(audio),
                        infer_wav,
                    )
                mark("resample_out_ms")
            elif params["I_noise_reduce"]:
                infer_wav = self.input_wav_denoise[state.extra_frame :].clone()
            else:
                infer_wav = self.input_wav[state.extra_frame :].clone()

            if params["O_noise_reduce"] and params["function"] == "vc":
                self.output_buffer[: -state.block_frame] = self.output_buffer[state.block_frame :].clone()
                self.output_buffer[-state.block_frame :] = infer_wav[-state.block_frame :]
                infer_wav = self.tg(infer_wav.unsqueeze(0), self.output_buffer.unsqueeze(0)).squeeze(0)

            mark("o_nr_ms")
            if float(params["rms_mix_rate"]) < 1 and params["function"] == "vc":
                if params["I_noise_reduce"]:
                    input_wav = self.input_wav_denoise[state.extra_frame :]
                else:
                    input_wav = self.input_wav[state.extra_frame :]
                # GPU envelope: the CPU round trip here cost 8.9 ms per callback.
                rms1 = rms_envelope_gpu(input_wav[: infer_wav.shape[0]], 4 * zc, zc)
                rms1 = F.interpolate(
                    rms1.unsqueeze(0), size=infer_wav.shape[0] + 1, mode="linear", align_corners=True
                )[0, 0, :-1]
                rms2 = rms_envelope_gpu(infer_wav, 4 * zc, zc)
                rms2 = F.interpolate(
                    rms2.unsqueeze(0), size=infer_wav.shape[0] + 1, mode="linear", align_corners=True
                )[0, 0, :-1]
                rms2 = torch.max(rms2, torch.zeros_like(rms2) + 1e-3)
                infer_wav *= torch.pow(rms1 / rms2, 1.0 - float(params["rms_mix_rate"]))

            mark("rms_mix_ms")
            conv_input = infer_wav[None, None, : state.sola_buffer_frame + state.sola_search_frame]
            cor_nom = F.conv1d(conv_input, self.sola_buffer[None, None, :])
            cor_den = torch.sqrt(F.conv1d(conv_input**2, self.sola_den_kernel) + 1e-8)
            sola_offset = int(torch.argmax(cor_nom[0, 0] / cor_den[0, 0]))
            infer_wav = infer_wav[sola_offset:]
            infer_wav[: state.sola_buffer_frame] *= self.fade_in_window
            infer_wav[: state.sola_buffer_frame] += self.sola_buffer * self.fade_out_window
            self.sola_buffer[:] = infer_wav[
                state.block_frame : state.block_frame + state.sola_buffer_frame
            ]
            out = (
                infer_wav[: state.block_frame]
                .repeat(state.channels, 1)
                .t()
                .cpu()
                .numpy()
            )
            mark("sola_out_ms")
            self.metrics["inference_sleeping"] = False
            self.metrics["input_peak_db"] = round(peak_frame_db, 1)
            if profiling:
                profile["total_ms"] = round((time.perf_counter() - start_time) * 1000.0, 3)
                profile.update({k: v for k, v in rvc_timings.items() if k.endswith("_ms")})
                meta = {k: v for k, v in rvc_timings.items() if not k.endswith("_ms")}
                self._record_profile(profile, meta)
            # A single NaN would be sampled by the VBAN encoder and turn the
            # sender into a stream of 0x8000 samples, so clamp here once.
            np.nan_to_num(out, copy=False, nan=0.0, posinf=1.0, neginf=-1.0)
            elapsed = (time.perf_counter() - start_time) * 1000
            self.metrics["infer_time_ms"] = int(elapsed)
            self.metrics["sola_offset"] = sola_offset
            self.metrics["callback_count"] = int(self.metrics["callback_count"]) + 1
            self.metrics["last_callback_ts"] = time.time()
            self.metrics["input_rms_db"] = round(in_rms_db, 1)
            self.metrics["output_rms_db"] = round(_dbfs(out), 1)
            return out
        except Exception as exc:
            self.last_error = f"{type(exc).__name__}: {exc}"
            log("callback error: %s", traceback.format_exc())
            return np.zeros((state.block_frame, state.channels), dtype=np.float32)

    # ------------------------------------------------------------------ profiler
    def _record_profile(self, profile: Dict[str, Any], meta: Dict[str, Any]) -> None:
        """Collect one callback sample while the profiler is armed.

        Runs on the PortAudio callback thread, so it only takes a short lock and
        appends; all aggregation happens later on the request thread.
        """
        with self._profile_lock:
            if self._profile_remaining <= 0:
                return
            self._profile_remaining -= 1
            self._profile_samples.append(profile)
            if meta:
                self._profile_meta.update(meta)
            if self._profile_remaining == 0:
                self._profile_done.set()

    def collect_profile(self, samples: int = 15, timeout: float = 40.0) -> Dict[str, Any]:
        """Arm the callback profiler, wait for N samples and summarise them."""
        if not self.running:
            raise RuntimeError("engine is not running; start the stream before profiling")
        samples = max(1, min(50, int(samples)))
        with self._profile_lock:
            self._profile_samples = []
            self._profile_meta = {}
            self._profile_remaining = samples
            self._profile_done.clear()
        started = time.perf_counter()
        completed = self._profile_done.wait(timeout)
        waited_ms = (time.perf_counter() - started) * 1000.0
        with self._profile_lock:
            self._profile_remaining = 0
            captured = list(self._profile_samples)
            meta = dict(self._profile_meta)

        order: List[str] = []
        for sample in captured:
            for key in sample:
                if key not in order:
                    order.append(key)
        totals = [float(s.get("total_ms", 0.0)) for s in captured if "total_ms" in s]
        total_avg = statistics.fmean(totals) if totals else 0.0
        summary: Dict[str, Dict[str, float]] = {}
        for key in order:
            values = sorted(float(s[key]) for s in captured if key in s)
            if not values:
                continue
            avg = statistics.fmean(values)
            p95_index = min(len(values) - 1, int(round(0.95 * (len(values) - 1))))
            summary[key] = {
                "min": round(values[0], 3),
                "avg": round(avg, 3),
                "p50": round(statistics.median(values), 3),
                "p95": round(values[p95_index], 3),
                "max": round(values[-1], 3),
                "share_pct": round(avg / total_avg * 100.0, 1) if total_avg > 0 else 0.0,
            }

        env = {
            "torch": torch.__version__,
            "hip": getattr(torch.version, "hip", None),
            "cudnn_enabled": bool(torch.backends.cudnn.enabled),
            "cudnn_benchmark": bool(torch.backends.cudnn.benchmark),
            "rvc_cuda_graph": os.environ.get("RVC_CUDA_GRAPH"),
            "hsa_override_gfx_version": os.environ.get("HSA_OVERRIDE_GFX_VERSION"),
            "device": str(self.config.device),
            "gpu_name": self.metrics.get("gpu_name"),
            "is_half": bool(self.config.is_half),
            "samplerate": self.state.samplerate,
            "channels": self.state.channels,
            "block_frame": self.state.block_frame,
            "block_frame_16k": self.state.block_frame_16k,
            "extra_frame": self.state.extra_frame,
            "skip_head": self.state.skip_head,
            "return_length": self.state.return_length,
            "sola_buffer_frame": self.state.sola_buffer_frame,
            "sola_search_frame": self.state.sola_search_frame,
            "crossfade_frame": self.state.crossfade_frame,
            "resampler2": type(self.resampler2).__name__ if self.resampler2 is not None else None,
            "config": dict(self.params),
        }
        return {
            "requested": samples,
            "captured": len(captured),
            "complete": bool(completed),
            "waited_ms": round(waited_ms, 1),
            "summary": summary,
            "meta": meta,
            "env": env,
            "samples": captured,
        }

    # ------------------------------------------------------------------ status
    def status(self) -> Dict[str, Any]:
        with self.lock:
            env = read_vban_env()
            return {
                "running": self.running,
                "loading": self.loading,
                "restart_required": self.restart_required,
                "last_error": self.last_error,
                "config": dict(self.params),
                "metrics": dict(self.metrics),
                "vban": {
                    "voicemeeter_ip": env.get("VOICEMEETER_IP", ""),
                    "recv_port": env.get("VBAN_RECV_PORT", ""),
                    "send_port": env.get("VBAN_SEND_PORT", ""),
                    "recv_stream": env.get("VBAN_RECV_STREAM", ""),
                    "send_stream": env.get("VBAN_SEND_STREAM", ""),
                },
                "hostapis": self.hostapis,
            }


engine = RealtimeEngine()

# Both samplers are out-of-band: they never touch the PortAudio callback and
# never print, so an idle dashboard costs the audio thread nothing.
gpu_sampler = telemetry.GpuSampler()
vban_monitor = telemetry.VbanMonitor(VBAN_ENV_PATH, engine.audio_counters)


# ---------------------------------------------------------------------- schemas
class ParamsPayload(BaseModel):
    pth_path: Optional[str] = None
    index_path: Optional[str] = None
    sg_hostapi: Optional[str] = None
    sg_wasapi_exclusive: Optional[bool] = None
    sg_input_device: Optional[str] = None
    sg_output_device: Optional[str] = None
    sr_type: Optional[str] = None
    threhold: Optional[float] = None
    pitch: Optional[float] = None
    formant: Optional[float] = None
    index_rate: Optional[float] = None
    rms_mix_rate: Optional[float] = None
    f0method: Optional[str] = None
    block_time: Optional[float] = None
    crossfade_length: Optional[float] = None
    extra_time: Optional[float] = None
    I_noise_reduce: Optional[bool] = None
    O_noise_reduce: Optional[bool] = None
    function: Optional[str] = None
    silence_skip: Optional[bool] = None
    silence_threshold: Optional[float] = None
    silence_hold: Optional[float] = None

    def updates(self) -> Dict[str, Any]:
        return {key: value for key, value in self.dict().items() if value is not None}


class StartPayload(BaseModel):
    overrides: Optional[ParamsPayload] = None


class VbanPayload(BaseModel):
    voicemeeter_ip: Optional[str] = None
    local_ip: Optional[str] = None
    allow_ip: Optional[str] = None
    recv_port: Optional[int] = None
    send_port: Optional[int] = None
    recv_stream: Optional[str] = None
    send_stream: Optional[str] = None
    sample_rate: Optional[int] = None
    channels: Optional[int] = None
    format: Optional[str] = None
    recv_latency_ms: Optional[int] = None
    send_min_ptime: Optional[int] = None
    send_max_ptime: Optional[int] = None


# ---------------------------------------------------------------------- app
app = FastAPI(title="RVC Realtime Control", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/status")
def api_status() -> Dict[str, Any]:
    payload = engine.status()
    payload["gpu"] = gpu_sampler.sample()
    payload["vban_health"] = vban_monitor.summary(60)
    return payload


@app.get("/api/models")
def api_models() -> Dict[str, List[str]]:
    return engine.list_models()


@app.get("/api/devices")
def api_devices(hostapi: Optional[str] = Query(default=None)) -> Dict[str, Any]:
    return engine.list_devices(hostapi)


@app.post("/api/devices/reload")
def api_devices_reload() -> Dict[str, Any]:
    with engine.lock:
        if engine.running:
            raise HTTPException(status_code=409, detail="stop the stream before reloading devices")
    engine.refresh_devices(reload=True)
    engine.normalize_device_selection()
    return engine.list_devices()


@app.patch("/api/params")
def api_patch_params(payload: ParamsPayload) -> Dict[str, Any]:
    updates = payload.updates()
    if not updates:
        return {"changed": False, "status": engine.status()}
    try:
        result = engine.update_params(updates)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"changed": bool(result["hot"] or result["cold"]), **result, "status": engine.status()}


@app.post("/api/start")
def api_start(payload: Optional[StartPayload] = None) -> Dict[str, Any]:
    overrides = payload.overrides.updates() if payload and payload.overrides else None
    try:
        engine.start(overrides)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # audio device or model failure
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return engine.status()


@app.post("/api/stop")
def api_stop() -> Dict[str, Any]:
    engine.stop()
    return engine.status()


@app.post("/api/restart")
def api_restart() -> Dict[str, Any]:
    try:
        engine.restart()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return engine.status()


# ---------------------------------------------------------------------- VBAN
def _vban_snapshot(with_ping: bool) -> Dict[str, Any]:
    with engine.lock:
        params = dict(engine.params)
    return vban_manager.collect(
        VBAN_ENV_PATH,
        VBAN_DROPIN_PATH,
        NOW_DIR,
        params,
        ROUTE_LOG_PATH,
        with_ping=with_ping,
    )


@app.get("/api/vban")
def api_vban() -> Dict[str, Any]:
    return _vban_snapshot(with_ping=False)


@app.post("/api/vban/diagnose")
def api_vban_diagnose() -> Dict[str, Any]:
    return _vban_snapshot(with_ping=True)


@app.get("/api/vban/monitor")
def api_vban_monitor(window: int = Query(60, ge=10, le=180)) -> Dict[str, Any]:
    """Heartbeat history for the VBAN status page (one point per second)."""
    vban_monitor.ensure_started()
    return vban_monitor.snapshot(window)


@app.post("/api/vban/monitor/reset")
def api_vban_monitor_reset() -> Dict[str, Any]:
    vban_monitor.reset()
    return vban_monitor.snapshot(60)


@app.put("/api/vban")
def api_vban_update(payload: VbanPayload) -> Dict[str, Any]:
    updates = {key: value for key, value in payload.dict().items() if value is not None}
    try:
        with engine.lock:
            current = vban_manager.load_vban_config(VBAN_ENV_PATH)
            merged = vban_manager.normalize(updates, current)
            vban_manager.write_env_file(VBAN_ENV_PATH, merged)
            vban_manager.write_dropin(VBAN_DROPIN_PATH, merged, VBAN_ENV_PATH, NOW_DIR)
    except vban_manager.VbanConfigError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"写入 VBAN 配置失败：{exc}") from exc

    with engine.lock:
        was_running = engine.running
    if was_running:
        engine.stop()

    code, output = vban_manager.run(
        [
            "systemctl",
            "--user",
            "restart",
            "pipewire.service",
            "wireplumber.service",
            "pipewire-pulse.service",
            "rvc-vban-route.service",
        ],
        timeout=25.0,
    )
    time.sleep(1.2)
    try:
        engine.refresh_devices(reload=True)
        engine.normalize_device_selection()
    except Exception as exc:
        log("device refresh after VBAN reload failed: %s", exc)

    restored = False
    restore_error: Optional[str] = None
    if was_running:
        try:
            engine.start()
            restored = True
        except Exception as exc:
            restore_error = f"{type(exc).__name__}: {exc}"
            log("restore after VBAN reload failed: %s", traceback.format_exc())

    snapshot = _vban_snapshot(with_ping=False)
    snapshot["applied"] = True
    vban_monitor.notify_config_changed()
    snapshot["systemctl_ok"] = code == 0
    snapshot["systemctl_output"] = output.strip()[-2000:]
    snapshot["was_running"] = was_running
    snapshot["restored"] = restored
    snapshot["restore_error"] = restore_error
    return snapshot


@app.post("/api/profile")
def api_profile(samples: int = Query(15, ge=1, le=50)) -> Dict[str, Any]:
    """Per-stage timing profile of the live audio callback."""
    if not engine.running:
        raise HTTPException(status_code=400, detail="引擎未运行，请先启动变声再采样")
    try:
        return engine.collect_profile(samples=samples)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


# ---------------------------------------------------------------------- static SPA
if (WEB_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=str(WEB_DIST / "assets")), name="assets")


@app.get("/")
def index() -> Any:
    page = WEB_DIST / "index.html"
    if page.is_file():
        return FileResponse(page, headers={"Cache-Control": "no-store"})
    return JSONResponse(
        status_code=503,
        content={"detail": "frontend not built: run npm run build in realtime_web"},
    )


@app.get("/{path:path}")
def static_files(path: str) -> Any:
    if path.startswith("api/"):
        raise HTTPException(status_code=404, detail="unknown endpoint")
    candidate = (WEB_DIST / path).resolve()
    if WEB_DIST.resolve() in candidate.parents and candidate.is_file():
        return FileResponse(candidate, headers={"Cache-Control": "no-store"})
    page = WEB_DIST / "index.html"
    if page.is_file():
        return FileResponse(page, headers={"Cache-Control": "no-store"})
    raise HTTPException(status_code=404, detail="not found")


def main() -> None:
    vban_monitor.start()
    if CLI.autostart_vc:
        try:
            engine.start()
        except Exception:
            log("autostart failed: %s", traceback.format_exc())

    import uvicorn

    class BoundedServer(uvicorn.Server):
        """uvicorn that refuses to wait forever for keep-alive connections.

        The panel polls ``/api/status`` every 1.5 s over a persistent
        connection, and ``Server.shutdown`` blocks until every connection
        drains.  ``Server.serve`` installs its own signal handlers, which
        overwrite anything set before ``run()``, so the bounded stop has to be
        attached by overriding ``install_signal_handlers``.
        """

        stop_deadline_s = 3.0

        def install_signal_handlers(self) -> None:
            for signal_number in (signal.SIGTERM, signal.SIGINT):
                try:
                    signal.signal(signal_number, self._handle_stop)
                except (ValueError, OSError):
                    pass

        def _handle_stop(self, signum: int, frame: object) -> None:
            if self.should_exit:
                os._exit(0)
            log("signal %s received; exit within %.0fs", signum, self.stop_deadline_s)
            self.should_exit = True
            watchdog = threading.Timer(self.stop_deadline_s, os._exit, (0,))
            watchdog.daemon = True
            watchdog.start()

    config = uvicorn.Config(
        app,
        host=CLI.host,
        port=CLI.port,
        log_level="info",
        # Every request is synchronously written to the journal by the stdlib
        # StreamHandler installed by uvicorn.  The dashboard polls /api/status
        # every 1.5 s, which alone produced 2122 of the 5858 lines in the last
        # realtime.log and kept the event loop contending for the GIL with the
        # PortAudio callback.  Access logging stays off unless RVC_ACCESS_LOG=1.
        access_log=os.environ.get("RVC_ACCESS_LOG", "0") == "1",
        timeout_graceful_shutdown=3,
    )
    BoundedServer(config).run()


if __name__ == "__main__":
    main()
