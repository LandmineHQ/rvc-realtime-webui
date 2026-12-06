#!/usr/bin/env bash
# Stop and remove the RVC VBAN autostart configuration.
#
# Removed: project-owned PipeWire/WirePlumber drop-ins, routing helper,
# routing user unit, project log directory and the autostart symlinks that
# enable the PipeWire user services at login.
# Kept: PipeWire packages, repository files, .venv, models, vban.env and
# configs/config.json. A copy of every removed text file is stored under
# .rvc-vban-autostart-backup/<timestamp>/.
#
# Usage: sudo ./disable_rvc_autostart.sh [path/to/vban.env]
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${1:-$SCRIPT_DIR/vban.env}"
ROUTE_HELPER="/usr/local/bin/rvc-vban-route"
ROUTE_UNIT_NAME="rvc-vban-route.service"
REALTIME_UNIT_NAME="rvc-realtime.service"
LOG_DIR="/var/log/rvc-vban"
BACKUP_ROOT="$SCRIPT_DIR/.rvc-vban-autostart-backup"
PIPEWIRE_DROPIN="/etc/pipewire/pipewire.conf.d/99-rvc-vban.conf"
WIREPLUMBER_DROPIN="/etc/wireplumber/wireplumber.conf.d/99-rvc-vban-routing.conf"

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

note() {
    printf '    %s\n' "$*"
}

[[ ${EUID} -eq 0 ]] || die "run as root: sudo $0"

PIPEWIRE_USER="${PIPEWIRE_USER:-ubuntu}"
RVC_WEB_PORT="${RVC_WEB_PORT:-8765}"
if [[ -f "$ENV_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$ENV_FILE"
    PIPEWIRE_USER="${PIPEWIRE_USER:-ubuntu}"
    RVC_WEB_PORT="${RVC_WEB_PORT:-8765}"
else
    printf 'WARNING: %s not found; using PIPEWIRE_USER=%s\n' "$ENV_FILE" "$PIPEWIRE_USER" >&2
fi

id "$PIPEWIRE_USER" >/dev/null 2>&1 || die "PipeWire user does not exist: $PIPEWIRE_USER"
PW_UID="$(id -u "$PIPEWIRE_USER")"
PW_HOME="$(getent passwd "$PIPEWIRE_USER" | cut -d: -f6)"
USER_PIPEWIRE_DROPIN="$PW_HOME/.config/pipewire/pipewire.conf.d/99-rvc-vban.conf"
UNIT_PATH="$PW_HOME/.config/systemd/user/$ROUTE_UNIT_NAME"
REALTIME_UNIT_PATH="$PW_HOME/.config/systemd/user/$REALTIME_UNIT_NAME"
UNIT_DIR="$PW_HOME/.config/systemd/user"

STAMP="$(date '+%Y%m%d-%H%M%S')"
BACKUP_DIR="$BACKUP_ROOT/$STAMP"
mkdir -p "$BACKUP_DIR"

as_audio_user() {
    sudo -u "$PIPEWIRE_USER" env \
        XDG_RUNTIME_DIR="/run/user/${PW_UID}" \
        DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${PW_UID}/bus" \
        "$@"
}

user_systemd_reachable() {
    [[ -S "/run/user/${PW_UID}/bus" ]] || return 1
    as_audio_user systemctl --user --quiet is-system-running >/dev/null 2>&1 \
        || as_audio_user systemctl --user --quiet list-units >/dev/null 2>&1
}

backup_file() {
    local source_path="$1"
    if [[ -f "$source_path" ]]; then
        local target_path="$BACKUP_DIR/${source_path#/}"
        mkdir -p "$(dirname "$target_path")"
        cp -a "$source_path" "$target_path"
        note "backed up $source_path"
    fi
}

show_state() {
    local label="$1"
    shift
    local output
    if output="$(as_audio_user systemctl --user --no-pager is-active "$@" 2>/dev/null)"; then
        printf '    %s: %s\n' "$label" "$(printf '%s' "$output" | tr '\n' ' ')"
    else
        printf '    %s: unavailable\n' "$label"
    fi
}

printf '==> Stopping project routing service\n'
if user_systemd_reachable; then
    as_audio_user systemctl --user stop "$REALTIME_UNIT_NAME" 2>/dev/null || true
    as_audio_user systemctl --user disable "$REALTIME_UNIT_NAME" 2>/dev/null || true
    as_audio_user systemctl --user stop "$ROUTE_UNIT_NAME" 2>/dev/null || true
    as_audio_user systemctl --user disable "$ROUTE_UNIT_NAME" 2>/dev/null || true
else
    note "user systemd instance of $PIPEWIRE_USER is not reachable; skipping live stop"
fi

printf '==> Backing up project configuration\n'
backup_file "$UNIT_PATH"
backup_file "$REALTIME_UNIT_PATH"
backup_file "$ROUTE_HELPER"
backup_file "$PIPEWIRE_DROPIN"
backup_file "$WIREPLUMBER_DROPIN"
backup_file "$USER_PIPEWIRE_DROPIN"
backup_file "$SCRIPT_DIR/configs/config.json"

printf '==> Stopping PipeWire user services\n'
if user_systemd_reachable; then
    for service_name in pipewire-pulse.service pipewire-pulse.socket wireplumber.service \
        pipewire.service pipewire.socket; do
        as_audio_user systemctl --user disable --now "$service_name" 2>/dev/null || true
    done
    as_audio_user systemctl --user daemon-reload 2>/dev/null || true
else
    note "skipping service shutdown; stale symlinks are still removed"
fi

remove_link_if_matches() {
    local link_path="$1"
    local expected_target="$2"
    if [[ -L "$link_path" ]]; then
        local actual_target
        actual_target="$(readlink -f "$link_path" 2>/dev/null || true)"
        if [[ "$actual_target" == "$expected_target" ]]; then
            rm -f "$link_path"
            note "removed symlink $link_path"
        else
            note "kept $link_path (points to $actual_target)"
        fi
    fi
}

printf '==> Removing autostart symlinks\n'
for wants_dir in "$UNIT_DIR/default.target.wants" "$UNIT_DIR/sockets.target.wants"; do
    [[ -d "$wants_dir" ]] || continue
    remove_link_if_matches "$wants_dir/pipewire.service" "/usr/lib/systemd/user/pipewire.service"
    remove_link_if_matches "$wants_dir/pipewire.socket" "/usr/lib/systemd/user/pipewire.socket"
    remove_link_if_matches "$wants_dir/pipewire-pulse.service" "/usr/lib/systemd/user/pipewire-pulse.service"
    remove_link_if_matches "$wants_dir/pipewire-pulse.socket" "/usr/lib/systemd/user/pipewire-pulse.socket"
done
if [[ -L "$UNIT_DIR/pipewire.service.wants/$ROUTE_UNIT_NAME" ]]; then
    rm -f "$UNIT_DIR/pipewire.service.wants/$ROUTE_UNIT_NAME"
    note "removed router wants symlink"
fi
if [[ -L "$UNIT_DIR/default.target.wants/$REALTIME_UNIT_NAME" ]]; then
    rm -f "$UNIT_DIR/default.target.wants/$REALTIME_UNIT_NAME"
    note "removed realtime wants symlink"
fi
if [[ -L "$UNIT_DIR/pipewire-session-manager.service" ]]; then
    remove_link_if_matches "$UNIT_DIR/pipewire-session-manager.service" "/usr/lib/systemd/user/wireplumber.service"
fi

printf '==> Removing project-owned files\n'
for owned_path in "$ROUTE_HELPER" "$PIPEWIRE_DROPIN" "$WIREPLUMBER_DROPIN" "$USER_PIPEWIRE_DROPIN" "$UNIT_PATH" "$REALTIME_UNIT_PATH"; do
    if [[ -e "$owned_path" ]]; then
        rm -f "$owned_path"
        note "removed $owned_path"
    fi
done
if [[ -d "$LOG_DIR" ]]; then
    rm -rf "$LOG_DIR"
    note "removed $LOG_DIR"
fi
rmdir "$UNIT_DIR/pipewire.service.wants" 2>/dev/null || true
rmdir "$UNIT_DIR/default.target.wants" 2>/dev/null || true

printf '==> Reloading systemd user units\n'
if user_systemd_reachable; then
    as_audio_user systemctl --user daemon-reload 2>/dev/null || true
fi

printf '==> Remaining state\n'
if user_systemd_reachable; then
    show_state "services" pipewire.service wireplumber.service pipewire-pulse.service "$ROUTE_UNIT_NAME" "$REALTIME_UNIT_NAME"
else
    note "user systemd instance of $PIPEWIRE_USER is not running"
fi
if command -v ss >/dev/null 2>&1; then
    if ss -ulnp 2>/dev/null | grep -qE ":${VBAN_RECV_PORT:-6980}\b"; then
        note "port ${VBAN_RECV_PORT:-6980}/udp is still in use"
    else
        note "port ${VBAN_RECV_PORT:-6980}/udp is free"
    fi
    if ss -ltnp 2>/dev/null | grep -qE ":${RVC_WEB_PORT}\b"; then
        note "port ${RVC_WEB_PORT}/tcp is still in use"
    else
        note "port ${RVC_WEB_PORT}/tcp is free"
    fi
fi

cat <<EOF

RVC VBAN autostart removed.
    PipeWire user : $PIPEWIRE_USER
    Backup        : $BACKUP_DIR
    Kept          : packages, repository, .venv, models, vban.env, configs/config.json
    Re-enable     : sudo $SCRIPT_DIR/enable_rvc_autostart.sh
EOF