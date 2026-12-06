#!/usr/bin/env bash
# Run RVC under the headless PipeWire user with gfx1103 ROCm compatibility.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIPEWIRE_USER="${PIPEWIRE_USER:-ubuntu}"
PW_UID="$(id -u "$PIPEWIRE_USER")"
export HSA_OVERRIDE_GFX_VERSION=11.0.2
exec sudo -u "$PIPEWIRE_USER" \
  XDG_RUNTIME_DIR="/run/user/${PW_UID}" \
  HSA_OVERRIDE_GFX_VERSION=11.0.2 \
  "$REPO_DIR/.venv/bin/python" "$@"
