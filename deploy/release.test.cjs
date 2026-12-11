// 发布工具桩和故障注入；不连接 PM2、Docker 或真实生产数据。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync, spawnSync } = require('node:child_process');
const R = require('./release.cjs');
const C = require('./control.cjs');
const { patchNginx, targetServer } = require('./nginx.cjs');
const { bridgeLegacyIndex } = require('./legacy.cjs');
const parent = path.resolve(__dirname, '../.smoke-backend');
function fixture() { fs.mkdirSync(parent, { recursive: true }); return fs.mkdtempSync(path.join(parent, 'deploy-')); }
function release(root, tag) {
  const dir = path.join(root, 'releases', tag), version = R.tagVersion(tag);
  for (const sub of ['backend', 'frontend/h5']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, 'package.json'), JSON.stringify({ version }));
    fs.writeFileSync(path.join(dir, sub, 'package-lock.json'), JSON.stringify({ version, packages: { '': { version } } }));
  }
  fs.writeFileSync(path.join(dir, 'backend/index.js'), '// synthetic');
  fs.mkdirSync(path.join(dir, 'backend/node_modules/synthetic'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'backend/node_modules/synthetic/index.js'), '// synthetic dependency');
  fs.mkdirSync(path.join(dir, 'frontend/h5/dist/assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'frontend/h5/dist/index.html'), `<script src="/__releases/${tag}/assets/a.js"></script>`);
  fs.writeFileSync(path.join(dir, 'frontend/h5/dist/assets/a.js'), 'console.log("synthetic")');
  R.write(path.join(dir, 'release-manifest.json'), R.manifest(dir, tag, '1'.repeat(40)));
  return dir;
}
const nginx = `# synthetic config\nserver { listen 80; server_name localhost; root /usr/share/nginx/html; location / { try_files $uri $uri/ /index.html; } }\nserver { listen 443 ssl; server_name microapp.zndkfx.com; root /usr/share/nginx/html; ssl_certificate /etc/nginx/cert/site.pem; location / { try_files $uri $uri/ /index.html; } location /api/ { proxy_pass http://172.17.0.1:8090; } }\n`;
test('完整 SemVer、重复阶段与停写授权参数门禁', () => {
  for (const tag of ['v1.1.0', 'v2.0.0-rc.1', 'v1.2.3+build.5']) assert.equal(R.tagVersion(tag), tag.slice(1));
  for (const tag of ['main', 'v1.1', 'v01.2.3', 'v1.2.3-01', '../v1.1.0', 'v1.1.0;whoami']) assert.throws(() => R.tagVersion(tag));
  const root = fixture();
  assert.equal(C.args(['deploy', '--root', root]).mode, '--plan');
  assert.throws(() => C.args(['deploy', '--activate', '--root', root]), /confirm-maintenance/);
  assert.throws(() => C.args(['deploy', '--prepare', '--plan', '--root', root]), /重复/);
  assert.throws(() => C.args(['rollback', '--prepare', '--root', root]), /阶段/);
});
test('发布预检接受文档中的物流开启配置，关闭可回退，缺字段拒绝且不执行命令', () => {
  const root = fixture();
  let content = 'NODE_ENV=production\nPORT=8090\nUSE_POSTGRES=0\nJWT_SECRET=SYNTHETIC_ONLY_abcdefghijklmnopqrstuvwxyz123456789\n';
  const sandbox = { module: { exports: {} }, process, console, require: name => {
    if (name === 'fs') return { existsSync: () => true, lstatSync: () => ({ isSymbolicLink: () => false }),
      statSync: () => ({ mode: 0o100600 }), readFileSync: () => content };
    if (name === './release.cjs') return R;
    if (name === './nginx.cjs') return require('./nginx.cjs');
    if (name === './legacy.cjs') return require('./legacy.cjs');
    if (name === '../backend/runtimePaths') return require('../backend/runtimePaths');
    if (name.endsWith(path.join('node_modules', 'dotenv'))) return require('../backend/node_modules/dotenv');
    if (['path', 'net', 'crypto'].includes(name)) return require(name);
    throw new Error('禁止依赖：' + name);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'control.cjs'), 'utf8'), sandbox);
  const c = sandbox.module.exports.context({ root }, () => assert.fail('配置校验不得执行外部命令'));
  const base = content;
  content = base + 'LOGISTICS_ENABLED=1\nLOGISTICS_BASE_URL=http://39.172.120.56:3000/logistics\nLOGISTICS_SOURCE_SYSTEM=MINIAPP-A\n';
  assert.equal(c.validateConfig().LOGISTICS_ENABLED, '1');
  content = base + 'LOGISTICS_ENABLED=0\n';
  assert.equal(c.validateConfig().LOGISTICS_ENABLED, '0');
  content = base;
  assert.throws(() => c.validateConfig(), /LOGISTICS_ENABLED/);
  content = base + 'LOGISTICS_ENABLED=1\n';
  assert.throws(() => c.validateConfig(), /LOGISTICS_BASE_URL/);
  content += 'LOGISTICS_BASE_URL=http://39.172.120.56:3000/logistics\n';
  assert.throws(() => c.validateConfig(), /LOGISTICS_SOURCE_SYSTEM/);
});
test('部署锁竞争和状态落盘，异常退出不得静默接管旧锁', () => {
  const root = fixture(), releaseLock = R.acquireLock(root);
  assert.throws(() => R.acquireLock(root), /部署锁/);
  R.write(path.join(root, 'state.json'), { stage: 'frontend-switch' });
  assert.equal(R.json(path.join(root, 'state.json')).stage, 'frontend-switch');
  releaseLock(); const again = R.acquireLock(root); again();
});
test('发布清单核对包、锁、产物，产物更改和错误目标立即拒绝', () => {
  const root = fixture(), dir = release(root, 'v1.1.0');
  assert.equal(R.validateManifest(dir).version, '1.1.0');
  assert.throws(() => R.validateManifest(dir, 'v1.2.0'), /tag/);
  fs.writeFileSync(path.join(dir, 'frontend/h5/dist/assets/a.js'), 'tampered');
  assert.throws(() => R.validateManifest(dir), /摘要/);
  assert.throws(() => R.contained(root, path.resolve(root, '..')), /越出/);
});
test('只改唯一 microapp server，其他站点和 API/TLS 原规则保持不变', () => {
  const patched = patchNginx(nginx), old = targetServer(nginx), next = targetServer(patched);
  assert.equal(patched.slice(0, next.start), nginx.slice(0, old.start));
  assert.equal(patched.slice(next.end), nginx.slice(old.end));
  assert.ok(patched.includes('proxy_pass http://172.17.0.1:8090;'));
  assert.match(patched, /root \/usr\/share\/nginx\/microapp\/current;/);
  assert.match(patched, /\/__releases\//); assert.match(patched, /disable_symlinks on/);
  assert.throws(() => patchNginx(nginx + nginx), /不唯一/);
  assert.throws(() => patchNginx(nginx.replace('server_name microapp.zndkfx.com;', 'server_name microapp.zndkfx.com other.example;')), /其他域名/);
  assert.throws(() => patchNginx(nginx.replace('location /api/', 'location /assets/')), /资源规则/);
  assert.throws(() => patchNginx(patched), /root/);
});
for (const failure of ['stopping', 'backend-switch', 'frontend-switch', 'starting', 'verifying', null]) {
  test('阶段故障成对恢复，不修改 shared：' + (failure || '成功'), async () => {
    const root = fixture(), data = path.join(root, 'shared'); fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, 'orders.json'), '[{"id":"new-order"}]');
    const before = R.treeDigest(data), states = [], pointers = { backend: 'old', frontend: 'old', running: 'old' };
    const action = (stage, change) => async () => { change(); if (failure === stage) throw new Error('故障：' + stage); };
    const execute = R.activateTransaction({ old: 'old', target: 'new', save: state => states.push(state.stage),
      stop: action('stopping', () => { pointers.running = null; }),
      switchBackend: action('backend-switch', () => { pointers.backend = 'new'; }),
      switchFrontend: action('frontend-switch', () => { pointers.frontend = 'new'; }),
      start: action('starting', () => { pointers.running = 'new'; }),
      health: action('verifying', () => { assert.equal(pointers.backend, pointers.frontend); }),
      restore: async () => { pointers.running = null; pointers.backend = 'old'; pointers.frontend = 'old'; pointers.running = 'old'; },
      verifyRestore: async () => { assert.equal(pointers.backend, pointers.frontend); } });
    if (failure) { await assert.rejects(execute, /故障/); assert.equal(states.at(-1), 'restored'); assert.equal(pointers.running, 'old'); }
    else { await execute; assert.equal(states.at(-1), 'verified'); assert.equal(pointers.running, 'new'); }
    assert.equal(R.treeDigest(data), before);
  });
}
test('回滚本身失败保留明确阶段，不反复重启', async () => {
  const states = [];
  await assert.rejects(R.activateTransaction({ old: 'old', target: 'new', save: s => states.push(s.stage), stop: () => { throw new Error('失败'); },
    restore: () => { throw new Error('恢复失败'); }, verifyRestore: () => assert.fail() }), /回滚失败/);
  assert.deepEqual(states, ['stopping', 'restoring', 'restore-failed']);
});
test('首发旧代码桥：维护时健康可读，seed 和任务不运行，不能放行业务', () => {
  const original = execFileSync('git', ['show', 'bb059ee:backend/index.js'], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  const source = bridgeLegacyIndex(original, '/synthetic/shared/.maintenance', '1'.repeat(40));
  assert.ok(source.includes('if (!require(\'fs\').existsSync'));
  const segment = source.slice(source.indexOf('const app = express();'), source.indexOf('const PORT ='));
  const handlers = [], app = { get(uri, fn) { handlers.push(fn); }, use(fn) { handlers.push(fn); } };
  vm.runInNewContext(segment, { express: () => app, require: () => ({ existsSync: () => true }) });
  const res = { set() { return this; }, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  handlers[0]({}, res); assert.equal(res.body.maintenance, true);
  handlers[1]({ path: '/api/orders' }, res, () => assert.fail()); assert.equal(res.code, 503);
  assert.throws(() => bridgeLegacyIndex('unknown', '/synthetic', '1'.repeat(40)), /启动结构/);
});
test('旧版密码哈希不兼容和订单/角色边界由真实历史验证，不允许开放后自动旧版回退', async () => {
  const original = execFileSync('git', ['show', 'bb059ee:backend/index.js'], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  const oldStorage = execFileSync('git', ['show', 'bb059ee:backend/storage.js'], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  assert.ok(!/renameSync|rename\(/.test(oldStorage));
  // 不假定密码兼容：实际记录旧版是否支持 bcrypt，桥不改变认证代码。
  const supportsHash = /bcrypt\.compare/.test(original);
  const bridged = bridgeLegacyIndex(original, '/synthetic', '1'.repeat(40));
  assert.equal(/bcrypt\.compare/.test(bridged), supportsHash);
  assert.ok(oldStorage.includes('medical_orders.json'));
  const root = fixture(), old = release(root, 'v1.0.0'), next = release(root, 'v1.1.0');
  const m = R.json(path.join(old, 'release-manifest.json')); m.legacy = true; m.tag = 'legacy-bb059ee';
  R.write(path.join(old, 'release-manifest.json'), m);
  await assert.rejects(C.activate({ root, state: () => ({ businessOpened: true }) }, next, old), /首发已开放/);
});
test('旧单文件桥写入指向 shared，现代原子写入直接指向 shared 而非链接', () => {
  const root = fixture(), shared = path.join(root, 'users.json'), old = path.join(root, 'old');
  fs.mkdirSync(old); fs.writeFileSync(shared, '[]');
  // Windows 文件链接需要额外权限；通过真实旧存储的 writeFileSync 工具桩验证桥目标。
  const source = execFileSync('git', ['show', 'bb059ee:backend/storage.js'], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  const fn = source.slice(source.indexOf('function writeJsonFile'), source.indexOf('async function initStorage'));
  let target;
  const sandbox = { fs: { writeFileSync(name, body) { target = name; fs.writeFileSync(shared, body); } }, logger: { error() {} } };
  vm.runInNewContext(fn + '\nresult=writeJsonFile("old/users.json", [{id:"synthetic"}]);', sandbox);
  assert.equal(target, 'old/users.json'); assert.equal(JSON.parse(fs.readFileSync(shared))[0].id, 'synthetic');
  require('../backend/atomicJson').atomicJson(shared, [{ id: 'new-account' }]);
  assert.equal(JSON.parse(fs.readFileSync(shared))[0].id, 'new-account');
});
test('工具桩：PM2 路径核验、退出等待、缺失进程及端口占用安全拒绝', async () => {
  const root = fixture(), old = release(root, 'v1.0.0');
  let p = { name: 'low-altitude-server', pid: 0, pm2_env: { pm_cwd: path.join(old, 'backend'), pm_exec_path: path.join(old, 'backend/index.js'), status: 'online' } };
  let waits = 0, polls = 0;
  const run = (tool, argv) => {
    assert.equal(tool, 'pm2');
    if (argv[0] === 'stop') return '';
    if (++polls > 3 && p) p.pm2_env.status = 'stopped';
    return JSON.stringify(p ? [p] : []);
  };
  const c = C.context({ root }, run, async () => { waits++; }, async () => true);
  await c.stop(old); assert.ok(waits > 0);
  p.pm2_env.pm_cwd = root; assert.throws(() => c.checkTarget(old), /路径/);
  p = null; await c.stop();
  const blocked = C.context({ root }, run, async () => {}, async () => false);
  await assert.rejects(blocked.stop(), /端口/);
});
test('工具桩：空间不足、已有 release 和容器摘要错误均在切换前拒绝', async () => {
  const root = fixture(), dir = release(root, 'v1.1.0');
  const c = C.context({ root, tag: 'v1.1.0' }, (tool, argv) => {
    if (tool === 'df') return 'Filesystem Size Used Available Capacity Mounted\nfixture 1 1 1 99% /';
    if (tool === 'du' || tool === 'docker') return '1\t/synthetic\n';
    if (tool === 'git') {
      if (argv.includes('rev-parse')) return '1'.repeat(40);
      if (argv.includes('show')) return JSON.stringify({ version: '1.1.0', packages: { '': { version: '1.1.0' } } });
      return '';
    }
    throw new Error('禁止工具');
  });
  assert.throws(() => c.checkSpace(), /空间不足/);
  await assert.rejects(C.prepare(c), /已存在/);
  assert.throws(() => C.verifyContainer(c, dir), /摘要/);
});
test('工具桩：健康重试验证 API、HTML、资源类型和前后端指向', async () => {
  const root = fixture(), dir = release(root, 'v1.1.0');
  R.link(dir, path.join(root, 'current'));
  let failures = 2, waits = 0, wrongFrontend = false;
  const c = C.context({ root }, (tool, argv) => {
    if (tool === 'pm2') return JSON.stringify([{ name: 'low-altitude-server', pm2_env: { status: 'online', pm_cwd: path.join(dir, 'backend'), pm_exec_path: path.join(dir, 'backend/index.js') } }]);
    if (tool === 'docker') return wrongFrontend ? '/usr/share/nginx/microapp/releases/v0.1.0' : '/usr/share/nginx/microapp/releases/v1.1.0';
    if (tool !== 'curl') throw new Error('禁止工具');
    if (failures-- > 0) throw new Error('启动尚未就绪');
    const uri = argv.at(-1);
    if (uri.includes('/api/health')) return JSON.stringify({ version: '1.1.0', gitSha: '1'.repeat(40), ready: true, maintenance: true });
    if (argv.includes('-fsSI')) return 'HTTP/1.1 200\r\nContent-Type: application/javascript\r\n';
    return fs.readFileSync(path.join(dir, 'frontend/h5/dist', uri.endsWith('.js') ? 'assets/a.js' : 'index.html'), 'utf8');
  }, async () => { waits++; });
  await c.health(dir); assert.equal(waits, 2);
  wrongFrontend = true; await assert.rejects(c.health(dir), /超时/);
});
test('Bash 包装器语法检查，不运行任何生产操作', () => {
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
  for (const script of ['bootstrap.sh', 'deploy.sh', 'rollback.sh']) {
    const result = spawnSync(bash, ['-n', path.join(__dirname, script)], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});
