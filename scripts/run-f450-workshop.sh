#!/usr/bin/env bash
# Open the local PX4 exercise alongside a regular desktop or board session.
set -eu
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
app="$root/src-tauri/target/release/jsbsim-visual-editor"
if [[ ! -x "$app" ]]; then
    echo "请先构建编辑器桌面版，参见 $root/docs/assembly-workshop.md" >&2
    exit 1
fi
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}/jsbsim-f450"
export XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/jsbsim-f450"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-$HOME/.cache}/jsbsim-f450"
export SIM_EXTERNAL=0 SIM_TRANSPORT_MODE=network SIM_UDP_HOST=127.0.0.1 SIM_UDP_CTRL_PORT=25786
export JSBSIM_REALTIME_ROOT="${JSBSIM_REALTIME_ROOT:-$root/../jsbsim_realtime}"
export WEBKIT_DMABUF_RENDERER_DISABLE_GBM=1
exec "$app" --workshop=f450 --sitl-only
