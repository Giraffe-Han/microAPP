#!/usr/bin/env bash
# 生产 JSON 模式更新前备份。预检不停止服务；正式备份要求后端已停写。
# 用法：bash backup-production.sh --plan
#       bash backup-production.sh --execute
set -euo pipefail
umask 077

MODE=--plan
ROOT=/data/low-altitude
BACKUP_ROOT=/root/low-altitude-backups
APP=low-altitude-server
CONTAINER=lacomnginx2
while [ "$#" -gt 0 ]; do
    case "$1" in
        --plan|--execute) MODE="$1"; shift ;;
        --root|--backup-root|--app|--container)
            [ "$#" -ge 2 ] || { printf '参数缺少值\n' >&2; exit 1; }
            case "$1" in
                --root) ROOT="$2" ;;
                --backup-root) BACKUP_ROOT="$2" ;;
                --app) APP="$2" ;;
                --container) CONTAINER="$2" ;;
            esac
            shift 2 ;;
        *) printf '未知参数：%s\n' "$1" >&2; exit 1 ;;
    esac
done

fail() { printf '中止：%s\n' "$1" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail '请由 root 执行，备份包含受控配置和证书。'
for tool in node npm pm2 docker git tar gzip sha256sum du df mktemp cmp find awk install; do
    command -v "$tool" >/dev/null || fail "缺少工具 $tool"
done
ROOT=$(node -e 'console.log(require("fs").realpathSync(process.argv[1]))' -- "$ROOT")
BACKUP_ROOT=$(node -e '
const fs = require("fs"), path = require("path");
let dir = path.resolve(process.argv[1]);
const suffix = [];
while (!fs.existsSync(dir)) {
    try { fs.lstatSync(dir); throw new Error("备份路径包含无效链接"); }
    catch (err) { if (err.code !== "ENOENT") throw err; }
    suffix.unshift(path.basename(dir));
    dir = path.dirname(dir);
}
console.log(path.join(fs.realpathSync(dir), ...suffix));' -- "$BACKUP_ROOT")
[ ! -e "$ROOT/backend/microapp.sqlite" ] || fail '此工具仅用于旧版 JSON 项目，SQLite 请使用版本发布备份。'
case "$BACKUP_ROOT/" in "$ROOT/"*) fail '备份目录必须位于项目工作区之外。' ;; esac
[ -f "$ROOT/backend/users.json" ] || fail '缺少 users.json，不能按 JSON 模式备份。'
[ -f "$ROOT/backend/index.js" ] || fail '后端入口不存在。'
[ -d "$ROOT/backend/node_modules" ] || fail '缺少后端依赖，无法保留旧版可运行产物。'
[ ! -L "$ROOT/backend/node_modules" ] || fail '后端依赖是外部链接，需要单独制定备份范围。'

# 只调用 dotenv 的解析器，不加载应用，不生成 JWT 密钥，不修改业务数据。
PM2_JSON=$(pm2 jlist)
STATE=$(printf '%s' "$PM2_JSON" | node -e '
const fs = require("fs"), path = require("path");
const [rootArg, app] = process.argv.slice(1);
const root = fs.realpathSync(rootArg);
function reject(message) { console.error("中止：" + message); process.exit(1); }
try {
    const list = JSON.parse(fs.readFileSync(0, "utf8"));
    const targets = list.filter(p => p.name === app);
    if (targets.length !== 1) reject("需要且只允许一个目标 PM2 实例。");
    const env = targets[0].pm2_env;
    if (!env || fs.realpathSync(env.pm_cwd) !== fs.realpathSync(path.join(root, "backend")))
        reject("PM2 工作目录不匹配，需要重新确认备份范围。");
    if (fs.realpathSync(env.pm_exec_path) !== fs.realpathSync(path.join(root, "backend/index.js")))
        reject("PM2 入口不匹配。");
    let fileEnv = {};
    const envFile = path.join(root, "backend/.env");
    if (fs.existsSync(envFile)) {
        const dotenv = require(path.join(root, "backend/node_modules/dotenv"));
        fileEnv = dotenv.parse(fs.readFileSync(envFile));
    }
    const settings = { ...fileEnv, ...env };
    if (String(settings.USE_POSTGRES || "0") === "1") reject("PostgreSQL 已启用；本脚本不替代数据库备份。");
    for (const name of fs.readdirSync(path.join(root, "backend")).filter(n => n.endsWith(".json"))) {
        let data;
        try { data = JSON.parse(fs.readFileSync(path.join(root, "backend", name), "utf8")); }
        catch (_) { reject("JSON 解析失败：" + name); }
        if (name === "users.json" && !Array.isArray(data)) reject("用户数据不是数组。");
    }
    for (const name of ["DATA_DIR", "UPLOAD_DIR", "UPLOADS_DIR", "JWT_SECRET_FILE", "LOG_DIR", "IMAGE_CACHE_DIR"]) {
        if (!settings[name]) continue;
        const target = path.resolve(root, "backend", settings[name]);
        const relative = path.relative(root, fs.realpathSync(target));
        if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
            reject("存在工作区外的配置路径，需扩展备份范围：" + name);
    }
    const relevant = list.filter(p => {
        const cwd = p.pm2_env && p.pm2_env.pm_cwd;
        if (!cwd) return false;
        const relative = path.relative(root, path.resolve(cwd));
        return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
    });
    console.log(JSON.stringify({
        app, status: env.status,
        allStopped: relevant.every(p => p.pm2_env.status === "stopped"),
        storage: "JSON", envFilePresent: fs.existsSync(envFile),
        jwtFilePresent: fs.existsSync(path.join(root, "backend/.jwt-secret"))
    }));
} catch (_) { reject("无法安全核验 PM2、配置文件或路径；未备份，未更新。"); }
' "$ROOT" "$APP")
printf '备份预检：%s\n' "$STATE"

# 不跟随工作区内的符号链接，避免误以为已备份外部数据。
LINK=$(find "$ROOT/backend" -path '*/node_modules' -prune -o -path '*/.image-cache' -prune -o -type l -print -quit)
[ -z "$LINK" ] || fail '后端存在符号链接，需确认目标数据后再备份。'
CERT_DIR="$ROOT/docs/ssl cert"
[ -d "$CERT_DIR" ] && [ ! -L "$CERT_DIR" ] || fail '缺少预期的实体证书目录，需要重新核对挂载。'
[ -f "$CERT_DIR/microapp.zndkfx.com.pem" ] && [ ! -L "$CERT_DIR/microapp.zndkfx.com.pem" ] || fail '证书文件不存在或是外部链接。'
[ -f "$CERT_DIR/microapp.zndkfx.com.key" ] && [ ! -L "$CERT_DIR/microapp.zndkfx.com.key" ] || fail '私钥文件不存在或是外部链接。'
COMMIT=$(git -C "$ROOT" rev-parse --verify HEAD)
docker exec "$CONTAINER" nginx -t
STATIC_KB=$(docker exec "$CONTAINER" du -sk /usr/share/nginx/html | awk '{print $1}')
PROJECT_KB=$(du -sk -- "$ROOT" | awk '{print $1}')
AVAILABLE_DIR="$BACKUP_ROOT"
while [ ! -d "$AVAILABLE_DIR" ]; do AVAILABLE_DIR=$(dirname -- "$AVAILABLE_DIR"); done
AVAILABLE_KB=$(df -Pk -- "$AVAILABLE_DIR" | awk 'END {print $4}')
for size in "$STATIC_KB" "$PROJECT_KB" "$AVAILABLE_KB"; do
    [[ "$size" =~ ^[0-9]+$ ]] || fail '无法核验磁盘容量。'
done
NEEDED_KB=$(( (PROJECT_KB + STATIC_KB) * 2 + 65536 ))
[ "$AVAILABLE_KB" -gt "$NEEDED_KB" ] || fail '备份和恢复抽检所需空间不足。'
printf '当前提交：%s\n备份位置：%s\n可用空间：%s KiB；保守需求：%s KiB\n' "$COMMIT" "$BACKUP_ROOT" "$AVAILABLE_KB" "$NEEDED_KB"

if [ "$MODE" = --plan ]; then
    printf '预检完成。未停止服务、未建立正式备份。确认维护窗口后停写，再执行 --execute。\n'
    exit 0
fi
printf '%s' "$STATE" | node -e '
const s = JSON.parse(require("fs").readFileSync(0, "utf8"));
if (s.status !== "stopped" || !s.allStopped) {
    console.error("中止：目标及工作区内其他 PM2 进程必须先停止；脚本不会自动停服。");
    process.exit(1);
}'

install -d -m 700 -- "$BACKUP_ROOT"
OUT=$(mktemp -d "$BACKUP_ROOT/pre-user-update-$(date +%Y%m%d-%H%M%S)-XXXXXX")
trap 'printf "备份失败，勿更新或迁移；服务仍保持停止。现场目录：%s\n" "$OUT" >&2' ERR
printf '%s\n' "$COMMIT" > "$OUT/commit.txt"
printf '%s\n' "$STATE" > "$OUT/preflight.json"
printf '%s\n' "$PM2_JSON" > "$OUT/pm2-private.json"
git -C "$ROOT" status --short > "$OUT/git-status.txt"
git -C "$ROOT" diff --binary > "$OUT/worktree-private.patch"
git -C "$ROOT" diff --cached --binary > "$OUT/index-private.patch"
git -C "$ROOT" bundle create "$OUT/repository.bundle" --all
node --version > "$OUT/node-version.txt"
npm --version > "$OUT/npm-version.txt"
docker inspect "$CONTAINER" > "$OUT/nginx-private.json"
docker exec "$CONTAINER" nginx -T > "$OUT/nginx-private.conf" 2> "$OUT/nginx-test.txt"

# 包含线上 JSON、配置、上传、后端 public 与代码；依赖另存，图片缓存可重建。
tar -czf "$OUT/project.tar.gz" -C "$ROOT" \
    --exclude='./.git' --exclude='./.qoder' --exclude='./.workbuddy' \
    --exclude='./.smoke-backend' --exclude='*/node_modules' \
    --exclude='./backend/.image-cache' --exclude='./backend/backups' \
    --exclude='./backend/logs' --exclude='./logs' .
tar -czf "$OUT/backend-dependencies.tar.gz" -C "$ROOT" backend/node_modules
docker exec "$CONTAINER" tar -czf - -C /usr/share/nginx/html . > "$OUT/nginx-static.tar.gz"
for archive in "$OUT/"*.tar.gz; do
    gzip -t "$archive"
    tar -tzf "$archive" >/dev/null
done
if [[ "$(tar --version)" == *bsdtar* ]]; then
    verify="$OUT/archive-check"
    mkdir "$verify"
    tar -xzf "$OUT/project.tar.gz" -C "$verify"
    tar -xzf "$OUT/backend-dependencies.tar.gz" -C "$verify"
    node -e '
    const fs = require("fs"), path = require("path");
    function compare(relative) {
        const a = path.join(process.argv[1], relative), b = path.join(process.argv[2], relative);
        const info = fs.lstatSync(b);
        if (info.isDirectory()) {
            for (const file of fs.readdirSync(b)) compare(path.join(relative, file));
        } else if (info.isSymbolicLink() ? fs.readlinkSync(a) !== fs.readlinkSync(b) :
            !fs.readFileSync(a).equals(fs.readFileSync(b))) throw new Error("归档内容不匹配");
    }
    compare("");' "$ROOT" "$verify"
else
    tar -dzf "$OUT/project.tar.gz" -C "$ROOT"
    tar -dzf "$OUT/backend-dependencies.tar.gz" -C "$ROOT"
fi
git -C "$ROOT" bundle verify "$OUT/repository.bundle" > "$OUT/bundle-verify.txt" 2>&1

CHECK="$OUT/restore-check"
install -d -m 700 -- "$CHECK"
shopt -s nullglob
JSON_MEMBERS=()
for file in "$ROOT/backend/"*.json; do JSON_MEMBERS+=("./backend/$(basename -- "$file")"); done
tar -xzf "$OUT/project.tar.gz" -C "$CHECK" "${JSON_MEMBERS[@]}"
node -e '
const fs = require("fs"), path = require("path");
const [source, restored] = process.argv.slice(1);
const records = [];
for (const name of fs.readdirSync(path.join(source, "backend")).filter(n => n.endsWith(".json"))) {
    const a = fs.readFileSync(path.join(source, "backend", name));
    const b = fs.readFileSync(path.join(restored, "backend", name));
    if (!a.equals(b)) { console.error("恢复抽检不一致：" + name); process.exit(1); }
    let data;
    try { data = JSON.parse(b.toString("utf8")); }
    catch (_) { console.error("JSON 解析失败：" + name); process.exit(1); }
    if (name === "users.json" && !Array.isArray(data)) {
        console.error("用户数据不是数组"); process.exit(1);
    }
    records.push({ file: name, type: Array.isArray(data) ? "array" : typeof data,
        count: Array.isArray(data) ? data.length : null });
}
fs.writeFileSync(path.join(restored, "../json-check.json"), JSON.stringify(records, null, 2), { mode: 0o600 });
console.log("JSON 恢复抽检通过，文件数量：" + records.length);
' "$ROOT" "$CHECK"

# 防止备份期间有人重新启动应用。PM2 原始配置只保存在受控备份目录。
pm2 jlist | node -e '
const fs = require("fs");
const [root, app] = process.argv.slice(1);
const path = require("path");
const list = JSON.parse(fs.readFileSync(0, "utf8"));
const target = list.filter(p => p.name === app);
const active = list.some(p => {
    const e = p.pm2_env || {}, rel = e.pm_cwd ? path.relative(root, e.pm_cwd) : "..";
    return (rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel))) && e.status !== "stopped";
});
if (target.length !== 1 || target[0].pm2_env.status !== "stopped" || active) {
    console.error("备份期间应用状态改变，不能作为停写备份使用"); process.exit(1);
}' "$ROOT" "$APP"
(
    cd "$OUT"
    sha256sum project.tar.gz backend-dependencies.tar.gz nginx-static.tar.gz \
        repository.bundle pm2-private.json nginx-private.json nginx-private.conf \
        commit.txt preflight.json git-status.txt worktree-private.patch index-private.patch \
        node-version.txt npm-version.txt json-check.json > SHA256SUMS
    sha256sum -c SHA256SUMS
)
printf '已校验压缩包、Git 对象和 JSON 恢复抽检；尚未演练完整服务恢复。\n' > "$OUT/COMPLETE.txt"
trap - ERR
printf '\n备份完成：%s\n服务仍保持停止；请回传 COMPLETE 和校验结果，再决定恢复服务或进入更新。\n' "$OUT"
printf '备份含私钥、用户数据和 PM2 环境，只能受控保存，不能提交 Git 或贴出正文。\n'
