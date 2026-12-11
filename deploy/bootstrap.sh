#!/usr/bin/env bash
# 首次迁移与常规发布分开；--apply 必须同时给出 --confirm-maintenance。
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec node "$HERE/control.cjs" bootstrap "$@"
