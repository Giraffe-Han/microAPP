// 运行目录与代码目录分离；本地默认路径保持兼容。
const fs = require('fs');
const path = require('path');

function loadEnvironment(env = process.env) {
  const release = env.RELEASE_MODE === '1';
  const file = env.ENV_FILE || path.join(__dirname, '.env');
  if (release && (!env.ENV_FILE || !path.isAbsolute(file))) throw new Error('发布模式要求绝对 ENV_FILE');
  // Windows 不提供 POSIX 权限位；Linux 发布入口另有 root 门禁，生产仍强制 0600。
  if (release && (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink() ||
    (process.platform !== 'win32' && (fs.statSync(file).mode & 0o777) !== 0o600))) throw new Error('发布环境文件必须是权限 600 的实体文件');
  const result = require('dotenv').config({ path: file, processEnv: env, override: release });
  if (release && result.error) throw new Error('无法读取发布环境文件');
  if (release) {
    for (const [key, value] of Object.entries({ NODE_ENV: 'production', PORT: '8090', USE_POSTGRES: '0' })) {
      if (env[key] !== value) throw new Error('发布配置不匹配：' + key);
    }
    validateLogisticsEnvironment(result.parsed || {});
  }
}

// 开关由共享环境文件显式控制，发布器与应用启动使用同一校验。
function validateLogisticsEnvironment(env) {
  if (!['0', '1'].includes(env.LOGISTICS_ENABLED)) throw new Error('共享配置必须显式设置 LOGISTICS_ENABLED 为 0 或 1');
  if (env.LOGISTICS_ENABLED === '0') return;
  let url;
  try { url = new URL(env.LOGISTICS_BASE_URL); } catch { throw new Error('启用物流对接时必须配置 LOGISTICS_BASE_URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('物流地址必须为不含凭据和查询参数的 HTTP/HTTPS 地址');
  }
  if (!(env.LOGISTICS_SOURCE_SYSTEM || '').trim()) throw new Error('启用物流对接时必须配置 LOGISTICS_SOURCE_SYSTEM');
}

function resolvePaths(env = process.env, backend = __dirname) {
  const release = env.RELEASE_MODE === '1';
  const defaults = { DATA_DIR: backend, PUBLIC_DIR: path.join(backend, 'public'),
    UPLOAD_DIR: path.join(backend, 'public/uploads'), IMAGE_CACHE_DIR: path.join(backend, '.image-cache'),
    LOG_DIR: path.resolve('logs'), BACKUP_DIR: path.join(backend, 'backups'),
    MAINTENANCE_FILE: path.join(backend, '.maintenance') };
  const result = { release };
  for (const [key, fallback] of Object.entries(defaults)) {
    if (release && (!env[key] || !path.isAbsolute(env[key]))) throw new Error('发布模式要求绝对路径：' + key);
    result[key] = path.resolve(env[key] || fallback);
  }
  if (release) {
    if (!env.ENV_FILE || !path.isAbsolute(env.ENV_FILE)) throw new Error('发布模式要求绝对 ENV_FILE');
    const shared = path.dirname(env.ENV_FILE);
    for (const key of ['DATA_DIR', 'UPLOAD_DIR', 'IMAGE_CACHE_DIR', 'LOG_DIR', 'BACKUP_DIR', 'MAINTENANCE_FILE']) {
      if (!inside(shared, result[key])) throw new Error('运行路径必须位于 shared：' + key);
      if (fs.existsSync(result[key]) && !inside(fs.realpathSync(shared), fs.realpathSync(result[key]))) throw new Error('运行路径真实位置越出 shared：' + key);
    }
    if (inside(backend, result.DATA_DIR) || inside(backend, result.UPLOAD_DIR)) throw new Error('运行数据不能位于发布代码目录');
  }
  return Object.freeze(result);
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function isMaintenance(paths = resolvePaths()) {
  try { fs.accessSync(paths.MAINTENANCE_FILE); return true; }
  catch (err) { return err.code !== 'ENOENT'; } // 权限错误时关闭业务入口。
}

// 只解析站内图片；真实路径校验同时阻断符号链接逃逸。
function resolveImage(url, paths = resolvePaths()) {
  if (typeof url !== 'string' || !url || /[\\\x00-\x1f?#]/.test(url) || url.startsWith('//')) return null;
  let decoded;
  try { decoded = decodeURIComponent(url); } catch { return null; }
  if (/[\\\x00-\x1f]/.test(decoded)) return null;
  const uploads = /^\/?(?:api\/)?uploads\//.test(decoded);
  let root = uploads ? paths.UPLOAD_DIR : paths.PUBLIC_DIR;
  const name = uploads ? decoded.replace(/^\/?(?:api\/)?uploads\//, '') : decoded.replace(/^\//, '');
  // 上传原图优先。随项目发布的历史服务照片同时供静态访问和缩略图接口读取。
  if (uploads && /^\d+-\d+\.jpe?g$/.test(name) && !fs.existsSync(path.join(root, name))) {
    root = path.join(__dirname, 'db', 'catalog');
  }
  const target = path.resolve(root, name);
  if (!inside(root, target) || !/\.(jpe?g|png|gif|webp|bmp)$/i.test(target)) return null;
  try {
    const real = fs.realpathSync(target);
    return inside(fs.realpathSync(root), real) && fs.statSync(real).isFile() ? real : null;
  } catch { return null; }
}

module.exports = { loadEnvironment, validateLogisticsEnvironment, resolvePaths, inside, isMaintenance, resolveImage };
