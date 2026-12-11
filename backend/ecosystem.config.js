// PM2 只保存非密钥路径；实际配置由应用读取 shared/.env。
const path = require('path');
const root = process.env.DEPLOY_ROOT;
if (!root || !path.isAbsolute(root)) throw new Error('必须指定绝对 DEPLOY_ROOT');
const shared = path.join(root, 'shared');
module.exports = { apps: [{
  name: 'low-altitude-server', cwd: __dirname, script: path.join(__dirname, 'index.js'),
  exec_mode: 'fork', instances: 1, autorestart: true, kill_timeout: 35000,
  out_file: path.join(shared, 'logs/pm2-out.log'), error_file: path.join(shared, 'logs/pm2-error.log'),
  env: { RELEASE_MODE: '1', ENV_FILE: path.join(shared, '.env'), NODE_ENV: 'production', PORT: '8090',
    USE_POSTGRES: '0', DATA_DIR: path.join(shared, 'data'),
    UPLOAD_DIR: path.join(shared, 'uploads'), IMAGE_CACHE_DIR: path.join(shared, 'image-cache'),
    LOG_DIR: path.join(shared, 'logs'), BACKUP_DIR: path.join(shared, 'backups'),
    PUBLIC_DIR: path.join(__dirname, '../frontend/h5/dist'), MAINTENANCE_FILE: path.join(shared, '.maintenance') }
}] };
