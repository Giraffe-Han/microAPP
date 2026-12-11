#!/usr/bin/env bash
# 仅回滚代码与前端产物，不恢复共享业务数据或密钥。
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec node "$HERE/control.cjs" rollback "$@"
