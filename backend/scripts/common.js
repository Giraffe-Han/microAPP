/**
 * 运维脚本公共工具：加载环境变量、备份用户数据
 * 必须在 require('../storage') 之前调用 loadEnv()，否则 USE_POSTGRES 等配置读不到
 */
const fs = require('fs');
const path = require('path');
const { KNOWN_DEFAULT_PASSWORDS } = require('../passwordPolicy');

const BACKEND_DIR = path.join(__dirname, '..');
const BACKUP_DIR = path.join(BACKEND_DIR, 'backups');

function loadEnv() {
  require('dotenv').config({ path: path.join(BACKEND_DIR, '.env') });
}

function timestamp() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/**
 * 把当前用户数据完整写入 backups/，文件仅属主可读（含密码哈希）
 * @returns {string} 备份文件路径
 */
function backupUsers(users, label) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const file = path.join(BACKUP_DIR, `users-${label}-${timestamp()}.json`);
  fs.writeFileSync(file, JSON.stringify(users, null, 2), { mode: 0o600 });
  return file;
}

function accountOf(user) {
  return user.username || user.phone || user.id;
}

function storageMode() {
  return process.env.USE_POSTGRES === '1' ? 'PostgreSQL' : 'JSON 文件';
}

module.exports = {
  BACKEND_DIR,
  KNOWN_DEFAULT_PASSWORDS,
  loadEnv,
  backupUsers,
  accountOf,
  storageMode
};
