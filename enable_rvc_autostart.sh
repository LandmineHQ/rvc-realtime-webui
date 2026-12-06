#!/usr/bin/env bash
# Install and enable the headless PipeWire/VBAN audio stack used by RVC.
#
# Usage: sudo ./enable_rvc_autostart.sh [path/to/vban.env]
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${1:-$SCRIPT_DIR/vban.env}"
ROUTE_HELPER="/usr/local/bin/rvc-vban-route"
ROUTE_UNIT_NAME="rvc-vban-route.service"
REALTIME_UNIT_NAME="rvc-realtime.service"
LOG_DIR="/var/log/rvc-vban"
BACKUP_ROOT="$SCRIPT_DIR/.rvc-vban-autostart-backup"

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

[[ ${EUID} -eq 0 ]] || die "run as root: sudo $0"
[[ -f "$ENV_FILE" ]] || die "configuration not found: $ENV_FILE"
[[ -x "$SCRIPT_DIR/apply_vban_config.sh" ]] || die "missing executable: $SCRIPT_DIR/apply_vban_config.sh"

# shellcheck disable=SC1090
source "$ENV_FILE"

PIPEWIRE_USER="${PIPEWIRE_USER:-ubuntu}"
RVC_MODEL_PATH="${RVC_MODEL_PATH:-assets/weights/kikiV1.pth}"
RVC_INDEX_PATH="${RVC_INDEX_PATH:-assets/indices/kikiV1.index}"
RVC_WEB_HOST="${RVC_WEB_HOST:-0.0.0.0}"
RVC_WEB_PORT="${RVC_WEB_PORT:-8765}"
RVC_AUTOSTART_VC="${RVC_AUTOSTART_VC:-0}"

id "$PIPEWIRE_USER" >/dev/null 2>&1 || die "PipeWire user does not exist: $PIPEWIRE_USER"
PW_UID="$(id -u "$PIPEWIRE_USER")"
PW_HOME="$(getent passwd "$PIPEWIRE_USER" | cut -d: -f6)"

for command_name in pipewire wireplumber pactl pw-dump pw-link python3 systemctl loginctl; do
    command -v "$command_name" >/dev/null 2>&1 || die "required command not found: $command_name"
done
[[ -x "$SCRIPT_DIR/.venv/bin/python" ]] || die "Python environment not found: $SCRIPT_DIR/.venv"
[[ -f "$SCRIPT_DIR/realtime_server.py" ]] || die "realtime control service not found: $SCRIPT_DIR/realtime_server.py"
[[ -f "$SCRIPT_DIR/$RVC_MODEL_PATH" ]] || die "default voice not found: $SCRIPT_DIR/$RVC_MODEL_PATH"
if [[ -n "$RVC_INDEX_PATH" ]]; then
    [[ -f "$SCRIPT_DIR/$RVC_INDEX_PATH" ]] || die "default index not found: $SCRIPT_DIR/$RVC_INDEX_PATH"
fi

as_audio_user() {
    sudo -u "$PIPEWIRE_USER" env \
        XDG_RUNTIME_DIR="/run/user/${PW_UID}" \
        DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${PW_UID}/bus" \
        "$@"
}

printf '==> Setting default voice to %s\n' "$RVC_MODEL_PATH"
python3 - "$SCRIPT_DIR" "$RVC_MODEL_PATH" "$RVC_INDEX_PATH" <<'PY'
import json
import os
import sys
from pathlib import Path

root = Path(sys.argv[1])
model = sys.argv[2]
index = sys.argv[3]
config_path = root / "configs" / "config.json"
data = json.loads(config_path.read_text(encoding="utf-8")) if config_path.is_file() else {}
data["pth_path"] = model
data["index_path"] = index
temporary = config_path.with_suffix(".json.tmp")
temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
os.replace(temporary, config_path)
print(f"    pth_path   = {model}")
print(f"    index_path = {index or '(none)'}")
PY
chown -R "$PIPEWIRE_USER:$PIPEWIRE_USER" "$SCRIPT_DIR/configs"
chown "$PIPEWIRE_USER:$PIPEWIRE_USER" "$ENV_FILE"
# The PipeWire drop-in directory is created by apply_vban_config.sh further down;
# apply_vban_config.sh sets its ownership once the files exist.

printf '==> Installing routing helper %s\n' "$ROUTE_HELPER"
cat > "$ROUTE_HELPER" <<'PY'
#!/usr/bin/env python3
"""Route incoming VBAN output streams to the RVC virtual input sink."""
import json
import subprocess
import time

TARGET_NODE = "rvc_vban_in"
seen = set()


def get_nodes():
    try:
        objects = json.loads(subprocess.check_output(["pw-dump"], text=True))
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return []
    nodes = []
    for obj in objects:
        if obj.get("type") != "PipeWire:Interface:Node":
            continue
        props = obj.get("info", {}).get("props", {})
        name = props.get("node.name", "")
        if name.startswith("vban_session.") and props.get("media.class") == "Stream/Output/Audio":
            nodes.append((obj["id"], name))
    return nodes


def route_node(node_id, node_name):
    if node_id in seen:
        return
    for channel in ("FL", "FR"):
        result = subprocess.run(
            ["pw-link", f"{node_name}:receive_{channel}",
             f"{TARGET_NODE}:playback_{channel}"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if result.returncode != 0:
            return
    seen.add(node_id)
    print(f"Routed {node_name} -> {TARGET_NODE}", flush=True)


while True:
    current = set()
    for node_id, node_name in get_nodes():
        current.add(node_id)
        route_node(node_id, node_name)
    seen.intersection_update(current)
    time.sleep(0.5)
PY
chmod 0755 "$ROUTE_HELPER"

printf '==> Installing user unit %s\n' "$ROUTE_UNIT_NAME"
install -d -o "$PIPEWIRE_USER" -g "$PIPEWIRE_USER" -m 0755 "$PW_HOME/.config/systemd/user"
install -d -o "$PIPEWIRE_USER" -g "$PIPEWIRE_USER" -m 0750 "$LOG_DIR"

UNIT_PATH="$PW_HOME/.config/systemd/user/$ROUTE_UNIT_NAME"
cat > "$UNIT_PATH" <<EOF
[Unit]
Description=Route incoming VBAN streams to RVC virtual input
After=pipewire.service wireplumber.service
PartOf=pipewire.service

[Service]
Type=simple
ExecStart=$ROUTE_HELPER
Restart=always
RestartSec=1
StandardOutput=append:$LOG_DIR/route.log
StandardError=append:$LOG_DIR/route.log

[Install]
WantedBy=pipewire.service
EOF
chown "$PIPEWIRE_USER:$PIPEWIRE_USER" "$UNIT_PATH"

printf '==> Installing realtime control unit %s\n' "$REALTIME_UNIT_NAME"
REALTIME_UNIT_PATH="$PW_HOME/.config/systemd/user/$REALTIME_UNIT_NAME"
EXTRA_FLAGS=""
if [[ "$RVC_AUTOSTART_VC" == "1" ]]; then
    EXTRA_FLAGS=" --autostart-vc"
fi
cat > "$REALTIME_UNIT_PATH" <<EOF
[Unit]
Description=RVC headless realtime voice conversion service
After=pipewire.service wireplumber.service pipewire-pulse.service $ROUTE_UNIT_NAME
Wants=pipewire.service pipewire-pulse.service $ROUTE_UNIT_NAME

[Service]
Type=simple
WorkingDirectory=$SCRIPT_DIR
Environment=HSA_OVERRIDE_GFX_VERSION=11.0.2
Environment=RVC_CUDA_GRAPH=0
ExecStart=$SCRIPT_DIR/.venv/bin/python $SCRIPT_DIR/realtime_server.py --host $RVC_WEB_HOST --port $RVC_WEB_PORT$EXTRA_FLAGS
Restart=on-failure
RestartSec=2
StandardOutput=append:$LOG_DIR/realtime.log
StandardError=append:$LOG_DIR/realtime.log

[Install]
WantedBy=default.target
EOF
chown "$PIPEWIRE_USER:$PIPEWIRE_USER" "$REALTIME_UNIT_PATH"

printf '==> Enabling lingering session for %s\n' "$PIPEWIRE_USER"
loginctl enable-linger "$PIPEWIRE_USER"
systemctl start "user@${PW_UID}.service"
as_audio_user systemctl --user daemon-reload
as_audio_user systemctl --user enable "$ROUTE_UNIT_NAME"

printf '==> Generating VBAN configuration through apply_vban_config.sh\n'
bash "$SCRIPT_DIR/apply_vban_config.sh" "$ENV_FILE" 2>&1 | tee "$LOG_DIR/setup.log"

printf '==> Starting %s\n' "$REALTIME_UNIT_NAME"
as_audio_user systemctl --user enable "$REALTIME_UNIT_NAME"
if as_audio_user systemctl --user is-active --quiet "$REALTIME_UNIT_NAME"; then
    as_audio_user systemctl --user restart "$REALTIME_UNIT_NAME"
else
    as_audio_user systemctl --user start "$REALTIME_UNIT_NAME"
fi

printf '==> Verifying services\n'
failed=0
for service_name in pipewire.service wireplumber.service pipewire-pulse.service "$ROUTE_UNIT_NAME" "$REALTIME_UNIT_NAME"; do
    state="$(as_audio_user systemctl --user is-active "$service_name" 2>/dev/null || true)"
    enabled="$(as_audio_user systemctl --user is-enabled "$service_name" 2>/dev/null || true)"
    printf '    %-24s active=%-8s enabled=%s\n' "$service_name" "${state:-unknown}" "${enabled:-unknown}"
    [[ "$state" == "active" ]] || failed=1
done
if [[ $failed -ne 0 ]]; then
    die "one or more services failed to start; inspect: journalctl --user -u $REALTIME_UNIT_NAME"
fi

if command -v ss >/dev/null 2>&1; then
    printf '==> Control panel TCP listener\n'
    listening=0
    for attempt in 1 2 3 4 5 6 7 8 9 10; do
        if ss -ltnp 2>/dev/null | grep -qE ":${RVC_WEB_PORT}\b"; then
            listening=1
            break
        fi
        sleep 1
    done
    ss -ltnp 2>/dev/null | grep -E ":${RVC_WEB_PORT}\b" || true
    printf '==> VBAN UDP listener\n'
    ss -ulnp 2>/dev/null | grep -E ":${VBAN_RECV_PORT:-6980}\b" || true
    if [[ $listening -ne 1 ]]; then
        die "control panel is not listening on port $RVC_WEB_PORT; inspect $LOG_DIR/realtime.log"
    fi
fi

mkdir -p "$BACKUP_ROOT"
cat > "$BACKUP_ROOT/state.env" <<EOF
INSTALLED_AT=$(date '+%F %T')
PIPEWIRE_USER=$PIPEWIRE_USER
DEFAULT_VOICE=$RVC_MODEL_PATH
DEFAULT_INDEX=$RVC_INDEX_PATH
VOICEMEETER_IP=${VOICEMEETER_IP:-}
VBAN_RECV_PORT=${VBAN_RECV_PORT:-6980}
VBAN_SEND_PORT=${VBAN_SEND_PORT:-6980}
RVC_WEB_PORT=$RVC_WEB_PORT
RVC_AUTOSTART_VC=$RVC_AUTOSTART_VC
EOF

cat <<EOF

RVC VBAN autostart enabled.
    PipeWire user : $PIPEWIRE_USER (UID $PW_UID)
    Default voice : $RVC_MODEL_PATH
    Default index : ${RVC_INDEX_PATH:-(none)}
    VBAN target   : ${VOICEMEETER_IP:-unset}:${VBAN_SEND_PORT:-6980}
    Control panel : http://${RVC_WEB_HOST}:${RVC_WEB_PORT}/ (autostart_vc=$RVC_AUTOSTART_VC)
    Logs          : $LOG_DIR (realtime.log, route.log, setup.log)
    Remove with   : sudo $SCRIPT_DIR/disable_rvc_autostart.sh
EOF
