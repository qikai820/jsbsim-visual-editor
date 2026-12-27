#!/usr/bin/env bash
set -euo pipefail
editor_dir="$(cd "$(dirname "$0")/.." && pwd)"
binary="$editor_dir/src-tauri/target/release/jsbsim-visual-editor"
if [[ ! -x "$binary" ]]; then
  echo "请先构建 JSBSim Visual Editor 桌面版" >&2
  exit 1
fi

profile="$editor_dir/build/w6-scene"
mkdir -p "$profile"/{config,data,cache}
export XDG_CONFIG_HOME="$profile/config"
export XDG_DATA_HOME="$profile/data"
export XDG_CACHE_HOME="$profile/cache"
export JSBSIM_REALTIME_ROOT="${JSBSIM_REALTIME_ROOT:-$editor_dir/../jsbsim_realtime}"
export SIM_EXTERNAL=1 SIM_TRANSPORT_MODE=network SIM_UDP_HOST=127.0.0.1 SIM_UDP_CTRL_PORT=25817
export WEBKIT_DMABUF_RENDERER_DISABLE_GBM="${WEBKIT_DMABUF_RENDERER_DISABLE_GBM:-1}"
exec "$binary" --scene=w6
