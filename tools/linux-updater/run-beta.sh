#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export JVE_BETA_PRESET=1
exec "$root/jve-updater" run "$@"
