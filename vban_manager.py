"""VBAN configuration, health inspection and PipeWire reload support.

The control panel runs as the PipeWire user, so the VBAN drop-in lives under
~/.config/pipewire/pipewire.conf.d/ and can be rewritten and reloaded without
sudo.  Everything here is plain stdlib: the values are validated strictly before
anything touches disk, because vban.env is sourced by root-run shell scripts.
"""
from __future__ import annotations

import ipaddress
import json
import os
import re
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SAMPLE_RATES = (44100, 48000, 96000)
CHANNELS = (1, 2)
FORMATS = ("S16LE", "S24LE", "F32LE")
STREAM_RE = re.compile(r"^[A-Za-z0-9._-]{1,16}$")

# vban.env keys the panel owns.  Everything else in the file is preserved.
VBAN_KEYS = (
    "VOICEMEETER_IP",
    "VBAN_LOCAL_IP",
    "VBAN_RECV_ALLOW_IP",
    "VBAN_RECV_PORT",
    "VBAN_SEND_PORT",
    "VBAN_RECV_STREAM",
    "VBAN_SEND_STREAM",
    "VBAN_SAMPLE_RATE",
    "VBAN_CHANNELS",
    "VBAN_FORMAT",
    "VBAN_RECV_LATENCY_MS",
    "VBAN_SEND_MIN_PTIME",
    "VBAN_SEND_MAX_PTIME",
)

SERVICES = (
    "pipewire.service",
    "wireplumber.service",
    "pipewire-pulse.service",
    "rvc-vban-route.service",
    "rvc-realtime.service",
)


class VbanConfigError(ValueError):
    """Raised when a submitted VBAN field fails validation."""


# --------------------------------------------------------------------- reading
def parse_env_file(path: Path) -> Dict[str, str]:
    values: Dict[str, str] = {}
    try:
        text = path.read_text(encoding="utf-8")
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


def load_vban_config(path: Path) -> Dict[str, Any]:
    raw = parse_env_file(path)
    defaults = {
        "VOICEMEETER_IP": "",
        "VBAN_LOCAL_IP": "0.0.0.0",
        "VBAN_RECV_ALLOW_IP": "",
        "VBAN_RECV_PORT": "6980",
        "VBAN_SEND_PORT": "6980",
        "VBAN_RECV_STREAM": "Stream1",
        "VBAN_SEND_STREAM": "Stream1",
        "VBAN_SAMPLE_RATE": "48000",
        "VBAN_CHANNELS": "2",
        "VBAN_FORMAT": "S16LE",
        "VBAN_RECV_LATENCY_MS": "20",
        "VBAN_SEND_MIN_PTIME": "2",
        "VBAN_SEND_MAX_PTIME": "10",
    }
    merged = {key: raw.get(key, default) for key, default in defaults.items()}
    return {
        "voicemeeter_ip": merged["VOICEMEETER_IP"],
        "local_ip": merged["VBAN_LOCAL_IP"],
        "allow_ip": merged["VBAN_RECV_ALLOW_IP"],
        "recv_port": int(merged["VBAN_RECV_PORT"] or 6980),
        "send_port": int(merged["VBAN_SEND_PORT"] or 6980),
        "recv_stream": merged["VBAN_RECV_STREAM"],
        "send_stream": merged["VBAN_SEND_STREAM"],
        "sample_rate": int(merged["VBAN_SAMPLE_RATE"] or 48000),
        "channels": int(merged["VBAN_CHANNELS"] or 2),
        "format": merged["VBAN_FORMAT"],
        "recv_latency_ms": int(merged["VBAN_RECV_LATENCY_MS"] or 20),
        "send_min_ptime": int(merged["VBAN_SEND_MIN_PTIME"] or 2),
        "send_max_ptime": int(merged["VBAN_SEND_MAX_PTIME"] or 10),
    }


# ------------------------------------------------------------------ validation
def _ipv4(value: Any, field: str, allow_empty: bool = False) -> str:
    text = str(value or "").strip()
    if not text:
        if allow_empty:
            return ""
        raise VbanConfigError(f"{field} 不能为空")
    try:
        ipaddress.IPv4Address(text)
    except ValueError as exc:
        raise VbanConfigError(f"{field} 不是合法的 IPv4 地址：{text}") from exc
    return text


def _int_range(value: Any, field: str, low: int, high: int) -> int:
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError) as exc:
        raise VbanConfigError(f"{field} 必须是整数") from exc
    if not low <= number <= high:
        raise VbanConfigError(f"{field} 需在 {low}..{high} 之间，收到 {number}")
    return number


def _stream_name(value: Any, field: str) -> str:
    text = str(value or "").strip()
    if not STREAM_RE.match(text):
        raise VbanConfigError(
            f"{field} 只能包含 1..16 个字母、数字、点、下划线或连字符，且不含引号或空格"
        )
    return text


def normalize(payload: Dict[str, Any], current: Dict[str, Any]) -> Dict[str, Any]:
    """Validate a partial update against the current configuration."""
    merged = dict(current)
    merged.update({key: value for key, value in payload.items() if value is not None})

    result: Dict[str, Any] = {
        "voicemeeter_ip": _ipv4(merged.get("voicemeeter_ip"), "Voicemeeter IP"),
        "local_ip": _ipv4(merged.get("local_ip"), "本机监听 IP"),
        "allow_ip": _ipv4(merged.get("allow_ip"), "允许来源 IP", allow_empty=True),
        "recv_port": _int_range(merged.get("recv_port"), "接收端口", 1024, 65535),
        "send_port": _int_range(merged.get("send_port"), "发送端口", 1024, 65535),
        "recv_stream": _stream_name(merged.get("recv_stream"), "接收 Stream 名"),
        "send_stream": _stream_name(merged.get("send_stream"), "发送 Stream 名"),
        "sample_rate": _int_range(merged.get("sample_rate"), "采样率", 8000, 192000),
        "channels": _int_range(merged.get("channels"), "声道数", 1, 2),
        "format": str(merged.get("format") or "").upper(),
        "recv_latency_ms": _int_range(merged.get("recv_latency_ms"), "接收缓冲", 5, 200),
        "send_min_ptime": _int_range(merged.get("send_min_ptime"), "最小封包间隔", 1, 50),
        "send_max_ptime": _int_range(merged.get("send_max_ptime"), "最大封包间隔", 1, 50),
    }
    if result["sample_rate"] not in SAMPLE_RATES:
        raise VbanConfigError(f"采样率只能是 {SAMPLE_RATES} 之一")
    if result["format"] not in FORMATS:
        raise VbanConfigError(f"音频格式只能是 {FORMATS} 之一")
    if result["send_min_ptime"] > result["send_max_ptime"]:
        raise VbanConfigError("最小封包间隔不能大于最大封包间隔")
    return result


# --------------------------------------------------------------------- writing
def write_env_file(path: Path, config: Dict[str, Any]) -> None:
    """Rewrite only the VBAN keys, preserving comments and foreign keys."""
    mapping = {
        "VOICEMEETER_IP": config["voicemeeter_ip"],
        "VBAN_LOCAL_IP": config["local_ip"],
        "VBAN_RECV_ALLOW_IP": config["allow_ip"],
        "VBAN_RECV_PORT": config["recv_port"],
        "VBAN_SEND_PORT": config["send_port"],
        "VBAN_RECV_STREAM": config["recv_stream"],
        "VBAN_SEND_STREAM": config["send_stream"],
        "VBAN_SAMPLE_RATE": config["sample_rate"],
        "VBAN_CHANNELS": config["channels"],
        "VBAN_FORMAT": config["format"],
        "VBAN_RECV_LATENCY_MS": config["recv_latency_ms"],
        "VBAN_SEND_MIN_PTIME": config["send_min_ptime"],
        "VBAN_SEND_MAX_PTIME": config["send_max_ptime"],
    }
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        lines = []
    written: set[str] = set()
    output: List[str] = []
    for raw in lines:
        stripped = raw.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            key = stripped.split("=", 1)[0].strip()
            if key.startswith("export "):
                key = key[len("export ") :].strip()
            if key in mapping:
                output.append(f"{key}={mapping[key]}")
                written.add(key)
                continue
        output.append(raw)
    missing = [key for key in VBAN_KEYS if key not in written]
    if missing:
        if output and output[-1].strip():
            output.append("")
        output.append("# VBAN keys appended by the web control panel")
        for key in missing:
            output.append(f"{key}={mapping[key]}")
    text = "\n".join(output) + "\n"
    # vban.env lives in the repository root, which root owns (0755) so the
    # ubuntu-run panel cannot create a sibling temp file there.  The file itself
    # is ubuntu-owned, so fall back to an in-place rewrite; the content is a few
    # hundred bytes, so a torn write is not a realistic concern.
    temporary = path.with_suffix(".env.tmp")
    try:
        temporary.write_text(text, encoding="utf-8")
        os.replace(temporary, path)
        return
    except PermissionError:
        pass
    try:
        temporary.unlink()
    except OSError:
        pass
    path.write_text(text, encoding="utf-8")


def render_dropin(config: Dict[str, Any], env_path: Path, script_dir: Path) -> str:
    position = "[ MONO ]" if config["channels"] == 1 else "[ FL FR ]"
    ip_match = (
        f'                vban.ip = "{config["allow_ip"]}"\n' if config["allow_ip"] else ""
    )
    return f"""# Auto-generated by the RVC web control panel from {env_path}
# Do not edit directly; change the values in the VBAN tab of the panel.

context.objects = [
    {{   factory = adapter
        args = {{
            factory.name     = support.null-audio-sink
            node.name        = "rvc_vban_in"
            node.description = "RVC VBAN In (from Voicemeeter)"
            media.class      = "Audio/Sink"
            object.linger    = true
            audio.rate       = {config["sample_rate"]}
            audio.channels   = {config["channels"]}
            audio.position   = {position}
            monitor.channel-volumes = true
        }}
    }}
]

context.modules = [
    {{   name = libpipewire-module-vban-recv
        args = {{
            source.ip = "{config["local_ip"]}"
            source.port = {config["recv_port"]}
            sess.latency.msec = {config["recv_latency_ms"]}
            node.always-process = true
            audio.position = {position}
            stream.rules = [
                {{   matches = [
                        {{   sess.name = "{config["recv_stream"]}"
                            sess.media = "audio"
{ip_match}                        }}
                    ]
                    actions = {{
                        create-stream = {{
                            stream.props = {{
                                sess.latency.msec = {config["recv_latency_ms"]}
                                target.object = "rvc_vban_in"
                                node.name = "vban_recv_{config["recv_stream"]}"
                                node.description = "VBAN Recv ({config["recv_stream"]})"
                                audio.position = {position}
                            }}
                        }}
                    }}
                }}
            ]
        }}
    }}
    {{   name = libpipewire-module-vban-send
        args = {{
            source.ip = "{config["local_ip"]}"
            destination.ip = "{config["voicemeeter_ip"]}"
            destination.port = {config["send_port"]}
            net.mtu = 1500
            net.ttl = 1
            net.loop = false
            sess.min-ptime = {config["send_min_ptime"]}
            sess.max-ptime = {config["send_max_ptime"]}
            sess.name = "{config["send_stream"]}"
            sess.media = "audio"
            audio.format = "{config["format"]}"
            audio.rate = {config["sample_rate"]}
            audio.channels = {config["channels"]}
            audio.position = {position}
            stream.props = {{
                node.name = "rvc_vban_out"
                node.description = "RVC VBAN Out -> Voicemeeter ({config["voicemeeter_ip"]})"
                media.class = "Audio/Sink"
            }}
        }}
    }}
]
"""


def write_dropin(path: Path, config: Dict[str, Any], env_path: Path, script_dir: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".conf.tmp")
    temporary.write_text(render_dropin(config, env_path, script_dir), encoding="utf-8")
    os.replace(temporary, path)


# ---------------------------------------------------------------- shell probes
def run(args: List[str], timeout: float = 4.0) -> Tuple[int, str]:
    env = os.environ.copy()
    # Under a systemd user unit these are inherited; keep them explicit so the
    # same helpers also work when the process is started by hand.
    uid = os.getuid()
    env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{uid}")
    env.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path=/run/user/{uid}/bus")
    try:
        completed = subprocess.run(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=timeout,
            env=env,
        )
    except (OSError, subprocess.SubprocessError):
        return 1, ""
    return completed.returncode, completed.stdout or ""


def systemd_user_state(service: str) -> str:
    code, out = run(["systemctl", "--user", "is-active", service], timeout=2.5)
    text = out.strip().splitlines()
    return text[0] if text else ("unknown" if code else "unknown")


def systemd_user_enabled(service: str) -> str:
    code, out = run(["systemctl", "--user", "is-enabled", service], timeout=2.5)
    text = out.strip().splitlines()
    return text[0] if text else "unknown"


INTERFACE_RE = re.compile(r"^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)/(\d+)")
VIRTUAL_PREFIXES = ("docker", "br-", "virbr", "veth", "tun", "tap", "zt")


def list_interfaces() -> List[Dict[str, Any]]:
    code, out = run(["ip", "-4", "-o", "addr", "show", "scope", "global"])
    entries: List[Dict[str, Any]] = []
    if code != 0:
        return entries
    for line in out.splitlines():
        match = INTERFACE_RE.match(line)
        if not match:
            continue
        name, address, prefix = match.groups()
        virtual = name.startswith(VIRTUAL_PREFIXES)
        entries.append(
            {
                "name": name,
                "address": address,
                "prefix": int(prefix),
                "virtual": virtual,
                "loopback": address.startswith("127."),
            }
        )
    entries.sort(key=lambda item: (item["virtual"], item["name"]))
    return entries


def udp_listeners(port: int) -> List[Dict[str, Any]]:
    code, out = run(["ss", "-ulnp"])
    entries: List[Dict[str, Any]] = []
    if code != 0:
        return entries
    needle = f":{port}"
    for line in out.splitlines():
        if needle not in line:
            continue
        fields = line.split()
        # ss prints "State Recv-Q Send-Q Local:Port Peer:Port Process"; the Local
        # address is fields[3] and fields[4] is the peer, always "0.0.0.0:*" for
        # an unconnected UDP socket.
        if len(fields) < 5:
            continue
        local = fields[3]
        process = ""
        match = re.search(r'users:\(\("([^"]+)"', line)
        if match:
            process = match.group(1)
        entries.append({"local": local, "process": process, "raw": line.strip()})
    return entries


def pactl_nodes() -> Dict[str, Dict[str, str]]:
    """Map sink/source name -> {kind, format, state} for the RVC virtual nodes."""
    nodes: Dict[str, Dict[str, str]] = {}
    for kind, args in (("sink", ["pactl", "list", "short", "sinks"]),
                       ("source", ["pactl", "list", "short", "sources"])):
        code, out = run(args)
        if code != 0:
            continue
        for line in out.splitlines():
            fields = line.split("\t")
            if len(fields) < 5:
                continue
            name = fields[1]
            if not name.startswith("rvc_vban"):
                continue
            nodes[name] = {
                "kind": kind,
                "driver": fields[2],
                "format": fields[3],
                "state": fields[4],
            }
    return nodes


def vban_sessions() -> List[Dict[str, Any]]:
    """Incoming VBAN receive nodes, with whether they reach rvc_vban_in."""
    code, out = run(["pw-dump"], timeout=6.0)
    if code != 0 or not out:
        return []
    try:
        objects = json.loads(out)
    except json.JSONDecodeError:
        return []
    links_code, links_out = run(["pw-link", "-l"], timeout=3.0)
    routed: set[str] = set()
    if links_code == 0:
        current = ""
        for line in links_out.splitlines():
            if not line.startswith((" ", "|", "\t")):
                # pw-link -l prints "node:port" headers; keep only the node name so
                # it can be compared with node.name from pw-dump.
                current = line.strip().split(":", 1)[0]
                continue
            if "-> rvc_vban_in:playback" in line and current:
                routed.add(current)
    sessions: List[Dict[str, Any]] = []
    for obj in objects:
        if obj.get("type") != "PipeWire:Interface:Node":
            continue
        props = obj.get("info", {}).get("props", {})
        name = props.get("node.name", "")
        if not name.startswith("vban_session."):
            continue
        state = obj.get("info", {}).get("state", "")
        # vban_session.<stream>.<ipv4>.<port> — the dots inside the address mean a
        # plain split() cannot delimit the fields.
        match = re.match(r"^vban_session\.(.+)\.(\d+\.\d+\.\d+\.\d+)\.(\d+)$", name)
        if match:
            stream, peer, port = match.groups()
        else:
            stream, peer, port = name[len("vban_session.") :], "", ""
        sessions.append(
            {
                "node": name,
                "stream": stream,
                "peer_ip": peer,
                "peer_port": port,
                "state": state,
                "routed": name in routed,
            }
        )
    return sessions


def tail_log(path: Path, limit: int = 15) -> List[str]:
    try:
        text = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    return text[-limit:]


def ping_host(host: str, timeout: int = 1) -> Dict[str, Any]:
    started = time.perf_counter()
    # An unset peer is a configuration state, not a reachability verdict: return
    # before spawning ping, which would otherwise parse an empty hostname.
    if not (host or "").strip():
        return {"reachable": False, "rtt_ms": None, "elapsed_ms": 0}
    code, out = run(["ping", "-c", "1", "-W", str(timeout), host], timeout=timeout + 2.0)
    elapsed = (time.perf_counter() - started) * 1000
    rtt = None
    match = re.search(r"time=([0-9.]+)\s*ms", out)
    if match:
        rtt = float(match.group(1))
    return {"reachable": code == 0, "rtt_ms": rtt, "elapsed_ms": round(elapsed)}


# ------------------------------------------------------------------- assembly
def collect(
    env_path: Path,
    dropin_path: Path,
    script_dir: Path,
    audio_params: Dict[str, Any],
    route_log: Path,
    with_ping: bool = False,
) -> Dict[str, Any]:
    config = load_vban_config(env_path)
    interfaces = list_interfaces()
    listeners = udp_listeners(config["recv_port"])
    services = {
        service: {
            "active": systemd_user_state(service),
            "enabled": systemd_user_enabled(service),
        }
        for service in SERVICES
    }
    nodes = pactl_nodes()
    sessions = vban_sessions()
    ping = ping_host(config["voicemeeter_ip"]) if (with_ping and config["voicemeeter_ip"]) else None

    lan = [item for item in interfaces if not item["virtual"]]
    self_info = {
        "hostname": os.uname().nodename if hasattr(os, "uname") else "unknown",
        "interfaces": interfaces,
        "lan_addresses": [item["address"] for item in lan],
        "listen_port": config["recv_port"],
        "listeners": listeners,
        "listening": bool(listeners),
        "services": services,
        "dropin_path": str(dropin_path),
        "dropin_present": dropin_path.is_file(),
        "env_path": str(env_path),
    }

    connections = {
        "nodes": nodes,
        "sessions": sessions,
        "route_log": tail_log(route_log),
        "ping": ping,
    }

    checks: List[Dict[str, str]] = []

    def add(check_id: str, label: str, status: str, detail: str) -> None:
        checks.append({"id": check_id, "label": label, "status": status, "detail": detail})

    core_ok = all(
        services[name]["active"] == "active"
        for name in ("pipewire.service", "wireplumber.service", "pipewire-pulse.service")
    )
    add(
        "services",
        "PipeWire 音频栈",
        "ok" if core_ok else "error",
        " / ".join(
            f"{name.replace('.service', '')}={services[name]['active']}"
            for name in ("pipewire.service", "wireplumber.service", "pipewire-pulse.service")
        ),
    )
    router_active = services["rvc-vban-route.service"]["active"] == "active"
    add(
        "router",
        "VBAN 路由助手",
        "ok" if router_active else "error",
        f"rvc-vban-route={services['rvc-vban-route.service']['active']}",
    )

    add(
        "listener",
        f"UDP {config['recv_port']} 监听",
        "ok" if listeners else "error",
        (
            "; ".join(f"{item['local']} ({item['process'] or 'unknown'})" for item in listeners)
            if listeners
            else "没有进程在监听该端口，来流会被内核丢弃"
        ),
    )

    node_ok = "rvc_vban_in" in nodes and "rvc_vban_out" in nodes
    add(
        "nodes",
        "虚拟音频节点",
        "ok" if node_ok else "error",
        ", ".join(
            f"{name}={nodes[name]['state']}"
            for name in ("rvc_vban_in", "rvc_vban_out")
            if name in nodes
        )
        or "未找到 rvc_vban_in / rvc_vban_out",
    )

    if sessions:
        all_routed = all(item["routed"] for item in sessions)
        add(
            "sessions",
            "对端来流",
            "ok" if all_routed else "warn",
            "; ".join(
                f"{item['stream']} ← {item['peer_ip']}:{item['peer_port']}"
                f" ({'已路由' if item['routed'] else '未路由'})"
                for item in sessions
            ),
        )
    else:
        add(
            "sessions",
            "对端来流",
            "warn",
            f"尚未收到来自 {config['voicemeeter_ip'] or '对端'} 的 VBAN 流；在 Voicemeeter 中启用 VBAN Stream Out 即可",
        )

    expect_in = "rvc_vban_in.monitor"
    expect_out = "rvc_vban_out"
    input_ok = audio_params.get("sg_input_device") == expect_in
    output_ok = audio_params.get("sg_output_device") == expect_out
    add(
        "binding",
        "RVC 设备绑定",
        "ok" if input_ok and output_ok else "warn",
        f"input={audio_params.get('sg_input_device') or '—'}, "
        f"output={audio_params.get('sg_output_device') or '—'}"
        + ("" if input_ok and output_ok else f"（建议 {expect_in} / {expect_out}）"),
    )

    peer_label = config["voicemeeter_ip"] or "对端"
    if ping is None:
        add(
            "peer",
            "Voicemeeter 连通性",
            "warn",
            (
                "尚未配置 Voicemeeter IP；在上方表单填写并保存后即可探测"
                if not config["voicemeeter_ip"]
                else f"{peer_label} 尚未测试；点击「立即诊断」发送 ICMP 探测"
            ),
        )
    elif ping["reachable"]:
        rtt = f"{ping['rtt_ms']:.1f} ms" if ping["rtt_ms"] is not None else "已响应"
        add("peer", "Voicemeeter 连通性", "ok", f"{peer_label} 可达，RTT {rtt}")
    else:
        add(
            "peer",
            "Voicemeeter 连通性",
            "error",
            f"{peer_label} 未响应 ICMP；确认目标主机在线且允许 ping，"
            "或该主机禁用了 ICMP（此时 VBAN 仍可能正常）",
        )

    errors = sum(1 for item in checks if item["status"] == "error")
    warnings = sum(1 for item in checks if item["status"] == "warn")

    return {
        "config": config,
        "self_info": self_info,
        "connections": connections,
        "diagnostics": {
            "checks": checks,
            "errors": errors,
            "warnings": warnings,
            "ok": errors == 0,
            "tested_peer": ping is not None,
            "generated_at": time.time(),
        },
    }
