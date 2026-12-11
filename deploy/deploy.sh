#!/usr/bin/env bash
# 默认只读；示例：--plan --tag v1.1.0；--prepare；--activate --confirm-maintenance；--open。
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec node "$HERE/control.cjs" deploy "$@"
