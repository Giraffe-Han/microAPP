// 隔离验证：不读取真实 .env，不接入数据库、短信或平台。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { resolvePaths, loadEnvironment, validateLogisticsEnvironment, resolveImage, isMaintenance } = require('./runtimePaths');
const { atomicJson } = require('./atomicJson');
const { releaseIdentity, installHealth } = require('./releaseHealth');
const { DATA_FILES } = require('../deploy/control.cjs');
const parent = path.resolve(__dirname, '../.smoke-backend');
function fixture() {
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'runtime-')), backend = path.join(root, 'release/backend');
  fs.mkdirSync(backend, { recursive: true });
  const shared = path.join(root, 'shared'); fs.mkdirSync(shared);
  const env = { RELEASE_MODE: '1', ENV_FILE: path.join(shared, '.env'), NODE_ENV: 'production', PORT: '8090', USE_POSTGRES: '0', LOGISTICS_ENABLED: '0',
    DATA_DIR: path.join(shared, 'data'), UPLOAD_DIR: path.join(shared, 'uploads'), IMAGE_CACHE_DIR: path.join(shared, 'image-cache'),
    LOG_DIR: path.join(shared, 'logs'), BACKUP_DIR: path.join(shared, 'backups'), PUBLIC_DIR: path.join(root, 'release/frontend/h5/dist'), MAINTENANCE_FILE: path.join(shared, '.maintenance') };
  for (const key of ['DATA_DIR', 'UPLOAD_DIR', 'IMAGE_CACHE_DIR', 'LOG_DIR', 'BACKUP_DIR', 'PUBLIC_DIR']) fs.mkdirSync(env[key], { recursive: true });
  fs.writeFileSync(env.ENV_FILE, 'NODE_ENV=production\nPORT=8090\nUSE_POSTGRES=0\nLOGISTICS_ENABLED=0\nJWT_SECRET=SYNTHETIC_ONLY_abcdefghijklmnopqrstuvwxyz123456789\n', { mode: 0o600 });
  return { root, backend, shared, env };
}
test('本地默认兼容，发布模式要求绝对路径且数据不位于 release', () => {
  const f = fixture();
  assert.equal(resolvePaths({}, f.backend).DATA_DIR, f.backend);
  assert.equal(resolvePaths(f.env, f.backend).DATA_DIR, f.env.DATA_DIR);
  assert.throws(() => resolvePaths({ RELEASE_MODE: '1' }, f.backend), /绝对路径/);
  assert.throws(() => resolvePaths({ ...f.env, DATA_DIR: f.backend }, f.backend), /shared|发布代码/);
  assert.throws(() => resolvePaths({ ...f.env, ENV_FILE: 'relative.env' }, f.backend), /ENV_FILE/);
});
test('显式环境加载覆盖过期进程密钥，但固定发布参数不允许偏离', () => {
  const f = fixture(), env = { ...f.env, JWT_SECRET: 'stale' };
  loadEnvironment(env);
  assert.notEqual(env.JWT_SECRET, 'stale');
  assert.throws(() => loadEnvironment({ RELEASE_MODE: '1' }), /ENV_FILE/);
  fs.appendFileSync(f.env.ENV_FILE, 'USE_POSTGRES=1\n');
  assert.throws(() => loadEnvironment({ ...f.env }), /USE_POSTGRES/);
});
test('发布物流开关以共享环境文件为准，允许开启和关闭且保留原密钥', () => {
  const f = fixture();
  fs.appendFileSync(f.env.ENV_FILE, 'LOGISTICS_ENABLED=1\nLOGISTICS_BASE_URL=http://39.172.120.56:3000/logistics\nLOGISTICS_SOURCE_SYSTEM=MINIAPP-A\n');
  const env = { ...f.env, LOGISTICS_ENABLED: '0' };
  loadEnvironment(env);
  assert.equal(env.LOGISTICS_ENABLED, '1');
  assert.equal(env.LOGISTICS_SOURCE_SYSTEM, 'MINIAPP-A');
  const secret = env.JWT_SECRET;
  fs.appendFileSync(f.env.ENV_FILE, 'LOGISTICS_ENABLED=0\n');
  loadEnvironment(env);
  assert.equal(env.LOGISTICS_ENABLED, '0');
  assert.equal(env.JWT_SECRET, secret);
});
test('发布物流配置必须显式声明，不继承旧进程开关；开启时地址和来源必填', () => {
  const f = fixture();
  fs.writeFileSync(f.env.ENV_FILE, 'NODE_ENV=production\nPORT=8090\nUSE_POSTGRES=0\n', { mode: 0o600 });
  assert.throws(() => loadEnvironment({ ...f.env }), /LOGISTICS_ENABLED/);
  validateLogisticsEnvironment({ LOGISTICS_ENABLED: '0' });
  for (const value of [undefined, '', 'true', '2']) {
    assert.throws(() => validateLogisticsEnvironment({ LOGISTICS_ENABLED: value }), /LOGISTICS_ENABLED/);
  }
  const enabled = { LOGISTICS_ENABLED: '1', LOGISTICS_BASE_URL: 'http://39.172.120.56:3000/logistics', LOGISTICS_SOURCE_SYSTEM: 'MINIAPP-A' };
  for (const url of ['', 'file:///private', 'http://user:password@example.invalid', 'http://example.invalid/?key=synthetic', 'http://example.invalid/#fragment']) {
    assert.throws(() => validateLogisticsEnvironment({ ...enabled, LOGISTICS_BASE_URL: url }), /地址|LOGISTICS_BASE_URL/);
  }
  assert.throws(() => validateLogisticsEnvironment({ ...enabled, LOGISTICS_SOURCE_SYSTEM: ' ' }), /LOGISTICS_SOURCE_SYSTEM/);
  validateLogisticsEnvironment(enabled);
  validateLogisticsEnvironment({ ...enabled, LOGISTICS_BASE_URL: 'https://example.invalid/logistics' });
});
test('PM2 不写死物流开关或存入凭据，配置留给共享环境文件', () => {
  const f = fixture(), sandbox = { module: { exports: {} }, __dirname, process: { env: { DEPLOY_ROOT: f.root } }, require: name => {
    assert.equal(name, 'path'); return path;
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'ecosystem.config.js'), 'utf8'), sandbox);
  const env = sandbox.module.exports.apps[0].env;
  assert.equal(env.ENV_FILE, path.join(f.shared, '.env'));
  for (const key of ['LOGISTICS_ENABLED', 'LOGISTICS_BASE_URL', 'LOGISTICS_SOURCE_SYSTEM', 'JWT_SECRET']) {
    assert.equal(Object.hasOwn(env, key), false);
  }
});
test('维护标志和 JSON 原子写入失败保留原文件，同目录唯一临时文件被清理', () => {
  const f = fixture(), file = path.join(f.env.DATA_DIR, 'test.json'); fs.writeFileSync(file, '[1]');
  assert.equal(isMaintenance(resolvePaths(f.env, f.backend)), false);
  fs.writeFileSync(f.env.MAINTENANCE_FILE, ''); assert.equal(isMaintenance(resolvePaths(f.env, f.backend)), true);
  assert.throws(() => atomicJson(file, [2], { ...fs, renameSync() { throw new Error('模拟 rename 失败'); } }), /rename/);
  assert.equal(fs.readFileSync(file, 'utf8'), '[1]');
  assert.deepEqual(fs.readdirSync(f.env.DATA_DIR), ['test.json']);
  atomicJson(file, [3]); assert.deepEqual(JSON.parse(fs.readFileSync(file)), [3]);
});
test('共享上传与 public 图片读取，拒绝穿越、畸形编码和真实路径逃逸', () => {
  const f = fixture(), p = resolvePaths(f.env, f.backend);
  fs.writeFileSync(path.join(p.UPLOAD_DIR, 'test.jpg'), 'synthetic');
  fs.writeFileSync(path.join(p.PUBLIC_DIR, 'banner.png'), 'synthetic');
  assert.equal(resolveImage('/api/uploads/test.jpg', p), path.join(p.UPLOAD_DIR, 'test.jpg'));
  assert.equal(resolveImage('/uploads/test.jpg', p), path.join(p.UPLOAD_DIR, 'test.jpg'));
  assert.equal(resolveImage('/banner.png', p), path.join(p.PUBLIC_DIR, 'banner.png'));
  for (const uri of ['/uploads/../data/users.json', '/uploads/%2e%2e/data/users.jpg', '/%ZZ', '//bad/test.jpg', '/uploads/test.jpg?x=1', '/uploads/..\\outside.jpg']) assert.equal(resolveImage(uri, p), null);
  const outside = path.join(f.root, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret.jpg'), 'synthetic');
  fs.symlinkSync(outside, path.join(p.UPLOAD_DIR, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(resolveImage('/uploads/escape/secret.jpg', p), null);
});
test('健康信息来源于产物，维护期间 OAuth GET、POST 和普通 API 均阻断', () => {
  const f = fixture(); fs.writeFileSync(path.join(f.backend, 'package.json'), '{"version":"1.1.0"}');
  assert.throws(() => releaseIdentity(f.backend, true), /清单/);
  fs.writeFileSync(path.join(f.root, 'release/release-manifest.json'), JSON.stringify({ version: '1.1.0', gitSha: '1'.repeat(40) }));
  const identity = releaseIdentity(f.backend, true), handlers = [], app = { get(uri, fn) { handlers.push(fn); }, use(fn) { handlers.push(fn); } };
  const ready = installHealth(app, resolvePaths(f.env, f.backend), identity);
  const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; }, json(value) { this.value = value; return this; } };
  handlers[0]({}, res); assert.equal(res.statusCode, 503);
  ready(true); fs.writeFileSync(f.env.MAINTENANCE_FILE, ''); handlers[0]({}, res);
  assert.equal(res.value.maintenance, true); assert.equal(res.value.ready, true);
  for (const [method, uri] of [['GET', '/api/auth/wx-callback'], ['POST', '/api/upload'], ['GET', '/api/services/config'], ['POST', '/api/uploads/test.jpg']]) {
    handlers[1]({ method, path: uri }, res, () => assert.fail('业务不得放行')); assert.equal(res.statusCode, 503);
  }
  let passed = false; handlers[1]({ method: 'GET', path: '/api/uploads/test.jpg' }, res, () => { passed = true; }); assert.equal(passed, true);
});
function storageFixture(f) {
  const filename = path.join(__dirname, 'storage.js'), sandbox = { module: { exports: {} }, __dirname, console,
    require: name => ({ fs, path, './db/sqlite': require('./db/sqlite'), './runtimePaths': { resolvePaths: () => resolvePaths(f.env, f.backend), isMaintenance }, './atomicJson': { atomicJson },
      './db/pg': { USE_POSTGRES: false }, './cache': { cache: { getOrSet: (key, fn) => fn(), delete() {} }, CacheKeys: {} }, './logger': { logger: { error() {} } } })[name] };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox); return sandbox.module.exports;
}
test('发布 storage 缺文件、损坏与错误类型立即中止，不初始化或覆盖数据', async () => {
  const f = fixture(), storage = storageFixture(f);
  await assert.rejects(storage.initStorage(), /缺失/); assert.deepEqual(fs.readdirSync(f.env.DATA_DIR), []);
  for (const name of DATA_FILES) fs.writeFileSync(path.join(f.env.DATA_DIR, name), name === 'services_config.json' ? '{}' : '[]');
  fs.writeFileSync(path.join(f.env.DATA_DIR, 'users.json'), '{bad');
  await assert.rejects(storage.initStorage()); assert.equal(fs.readFileSync(path.join(f.env.DATA_DIR, 'users.json'), 'utf8'), '{bad');
  await assert.rejects(storage.writeUsersDB([])); assert.equal(fs.readFileSync(path.join(f.env.DATA_DIR, 'users.json'), 'utf8'), '{bad');
  fs.writeFileSync(path.join(f.env.DATA_DIR, 'users.json'), '{}'); await assert.rejects(storage.initStorage(), /格式错误/);
});
test('维护期间存储和医疗物流任务不能产生业务写入', async () => {
  const f = fixture(), storage = storageFixture(f); fs.writeFileSync(f.env.MAINTENANCE_FILE, '');
  await assert.rejects(storage.writeUsersDB([]), /维护/);
  await assert.rejects(storage.mutateMedicalOrdersDB(() => assert.fail()), /维护/);
  const service = require('./medicalLogistics').createLogisticsService({ options: { enabled: true }, isPaused: () => true,
    readOrders: () => assert.fail('不得读取订单'), mutateOrders: () => assert.fail('不得写入'), http: {} });
  await service.tick(); service.start(); service.stop(); await assert.rejects(service.push('test'), /启用|维护/);
});
async function freePort() {
  return new Promise(resolve => { const server = net.createServer(); server.once('error', () => resolve(false)); server.listen(8090, '127.0.0.1', () => server.close(() => resolve(true))); });
}
test('隔离发布启动：健康就绪，维护期间不 seed、不启动订单任务、不开放业务', async t => {
  if (!await freePort()) { t.skip('8090 已被本机服务使用，避免干扰'); return; }
  const f = fixture();
  const ignored = new Set(['node_modules', 'public', 'logs', 'backups', '.image-cache', '.jwt-secret']);
  fs.cpSync(__dirname, f.backend, { recursive: true, filter: file => {
    const rel = path.relative(__dirname, file), first = rel.split(path.sep)[0];
    return !ignored.has(first) && first !== '.env' && !(first.endsWith('.json') && !['package.json', 'package-lock.json'].includes(first));
  } });
  fs.symlinkSync(path.join(__dirname, 'node_modules'), path.join(f.backend, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const name of DATA_FILES) fs.writeFileSync(path.join(f.env.DATA_DIR, name), name === 'services_config.json' ? '{}' : '[]');
  fs.writeFileSync(f.env.MAINTENANCE_FILE, '');
  fs.writeFileSync(path.join(f.env.PUBLIC_DIR, 'index.html'), '<html>synthetic</html>');
  fs.writeFileSync(path.join(f.root, 'release/release-manifest.json'), JSON.stringify({ version: '1.1.0', gitSha: '2'.repeat(40) }));
  require('./db/sqlite').openStore(resolvePaths(f.env, f.backend)).close();
  const before = require('../deploy/release.cjs').treeDigest(f.env.DATA_DIR);
  const child = spawn(process.execPath, [path.join(f.backend, 'index.js')], { cwd: f.backend, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...f.env } });
  let output = ''; child.stdout.on('data', text => { output += text; }); child.stderr.on('data', text => { output += text; });
  t.after(async () => { if (child.exitCode === null) child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); }); });
  let health;
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) assert.fail('隔离启动失败：' + output);
    try { const res = await fetch('http://127.0.0.1:8090/api/health'); if (res.ok) { health = await res.json(); break; } } catch { /* 等待就绪 */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.deepEqual(health, { version: '1.1.0', gitSha: '2'.repeat(40), ready: true, maintenance: true });
  for (const [method, uri] of [['GET', '/api/services/config'], ['GET', '/api/auth/wx-callback'], ['POST', '/api/auth/register']]) {
    assert.equal((await fetch('http://127.0.0.1:8090' + uri, { method })).status, 503);
  }
  assert.equal((await fetch('http://127.0.0.1:8090/index.html')).headers.get('cache-control'), 'no-store');
  assert.equal(require('../deploy/release.cjs').treeDigest(f.env.DATA_DIR), before);
  assert.ok(!output.includes('SYNTHETIC_ONLY_'));
});
