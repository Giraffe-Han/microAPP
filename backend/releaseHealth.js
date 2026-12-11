const fs = require('fs');
const path = require('path');
const { isMaintenance } = require('./runtimePaths');
function releaseIdentity(backend = __dirname, required = process.env.RELEASE_MODE === '1') {
  const version = JSON.parse(fs.readFileSync(path.join(backend, 'package.json'), 'utf8')).version;
  const file = path.join(backend, '..', 'release-manifest.json');
  if (!fs.existsSync(file)) {
    if (required) throw new Error('发布清单缺失');
    return { version, gitSha: null };
  }
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (manifest.version !== version || !/^[a-f0-9]{40}$/.test(manifest.gitSha)) throw new Error('发布清单与包版本不一致');
  return { version, gitSha: manifest.gitSha };
}
function installHealth(app, runtime, identity) {
  let ready = false;
  app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.status(ready ? 200 : 503).json({ ...identity, ready, maintenance: isMaintenance(runtime) });
  });
  // 在所有 API（包括 OAuth GET）和正文解析之前阻断业务。
  app.use((req, res, next) => {
    const api = req.path === '/api' || req.path.startsWith('/api/');
    const staticRead = ['GET', 'HEAD'].includes(req.method) && req.path.startsWith('/api/uploads/');
    if (isMaintenance(runtime) && api && !staticRead) {
      return res.status(503).set('Retry-After', '30').json({ success: false, code: 'MAINTENANCE', message: '平台维护中，请稍后重试' });
    }
    next();
  });
  return value => { ready = value; };
}
module.exports = { releaseIdentity, installHealth };
