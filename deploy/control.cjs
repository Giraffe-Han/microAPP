#!/usr/bin/env node
// 服务器操作入口。默认只读；所有写入必须显式选择阶段。
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const R = require('./release.cjs');
const { patchNginx } = require('./nginx.cjs');
const { bridgeLegacyIndex } = require('./legacy.cjs');
const { inside, validateLogisticsEnvironment } = require('../backend/runtimePaths');
const APP = 'low-altitude-server', CONTAINER = 'lacomnginx2';
const WEB = '/usr/share/nginx/microapp', CONF = '/etc/nginx/conf.d/default.conf';
const LEGACY_SHA = 'bb059eedbb35cc340a3a49c8a1085607d9268aae';
const DATA_FILES = ['data.json', 'cases.json', 'case_categories.json', 'users.json', 'services_config.json',
  'reviews.json', 'medical_orders.json', 'medical_certifications.json', 'medical_pads.json', 'medical_contacts.json',
  'medical_ratings.json', 'medical_sms_logs.json', 'account_requests.json', 'audit_logs.json'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function args(argv) {
  const options = { command: argv[0], mode: '--plan', root: '/data/low-altitude' };
  const modes = new Set(['--plan', '--prepare', '--activate', '--apply', '--open', '--recover', '--execute']);
  let modeSeen = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (modes.has(arg)) { if (modeSeen) throw new Error('阶段参数重复'); options.mode = arg; modeSeen = true; }
    else if (['--root', '--tag', '--backup-root'].includes(arg)) {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('参数缺少值');
      options[arg.slice(2)] = argv[++i];
    } else if (arg === '--confirm-maintenance') options.confirm = true;
    else throw new Error('未知参数');
  }
  if (!['bootstrap', 'deploy', 'rollback', 'backup'].includes(options.command)) throw new Error('未知操作');
  const allowed = { bootstrap: ['--plan', '--apply'], deploy: ['--plan', '--prepare', '--activate', '--open', '--recover'],
    rollback: ['--plan', '--activate'], backup: ['--plan', '--execute'] };
  if (!allowed[options.command].includes(options.mode)) throw new Error('该操作不支持此阶段');
  if (!path.isAbsolute(options.root)) throw new Error('root 必须为绝对路径');
  options.root = fs.realpathSync(options.root);
  if (options.tag) R.tagVersion(options.tag);
  if (['--activate', '--apply', '--execute', '--recover'].includes(options.mode) && !options.confirm) throw new Error('停写阶段必须显式 --confirm-maintenance');
  return options;
}
function context(options, execute = R.run, pause = sleep, checkPort = null) {
  const root = options.root, shared = path.join(root, 'shared'), releases = path.join(root, 'releases');
  const stateFile = path.join(shared, 'deployment-state.json');
  const cmd = (tool, argv, opts) => execute(tool, argv, opts);
  const docker = argv => cmd('docker', ['exec', CONTAINER, ...argv]);
  const mkdir = file => fs.mkdirSync(file, { recursive: true, mode: 0o700 });
  const state = () => fs.existsSync(stateFile) ? R.json(stateFile) : null;
  const save = value => { mkdir(shared); R.write(stateFile, { ...value, updatedAt: new Date().toISOString() }); };
  function release(tag) { return R.contained(root, path.join(releases, tag)); }
  function pm2(allowMissing = false) {
    const list = JSON.parse(cmd('pm2', ['jlist']));
    const targets = list.filter(p => p.name === APP);
    if (targets.length > 1 || (!allowMissing && targets.length !== 1)) throw new Error('需要且只允许一个目标 PM2 实例');
    for (const p of list.filter(p => p.name !== APP)) {
      const e = p.pm2_env || {};
      if (e.status !== 'stopped' && ((e.pm_cwd && inside(root, path.resolve(e.pm_cwd))) ||
        (e.DATA_DIR && inside(shared, path.resolve(e.DATA_DIR))))) throw new Error('存在其他共享数据写入进程');
    }
    return targets[0];
  }
  function checkTarget(expected) {
    const target = pm2(), e = target.pm2_env;
    if (fs.realpathSync(e.pm_cwd) !== fs.realpathSync(path.join(expected, 'backend')) ||
      fs.realpathSync(e.pm_exec_path) !== fs.realpathSync(path.join(expected, 'backend/index.js'))) throw new Error('PM2 目标路径与待操作版本不一致');
    return target;
  }
  async function portFree() {
    if (checkPort) return checkPort();
    return new Promise(resolve => {
      const socket = net.connect({ host: '127.0.0.1', port: 8090 });
      socket.setTimeout(1000);
      socket.once('connect', () => { socket.destroy(); resolve(false); });
      socket.once('error', () => { socket.destroy(); resolve(true); });
      socket.once('timeout', () => { socket.destroy(); resolve(false); });
    });
  }
  async function stop(expected) {
    const target = expected ? checkTarget(expected) : pm2(true);
    if (!target) {
      if (!await portFree()) throw new Error('PM2 目标缺失但端口仍有写入者');
      return;
    }
    const pid = target.pid;
    cmd('pm2', ['stop', APP]);
    for (let i = 0; i < 45; i++) {
      let alive = false;
      if (pid > 0) { try { process.kill(pid, 0); alive = true; } catch (error) { alive = error.code !== 'ESRCH'; } }
      if (pm2().pm2_env.status === 'stopped' && !alive && await portFree()) return;
      await pause(1000);
    }
    throw new Error('旧进程未退出或 8090 未释放；不启动第二个写入者');
  }
  function validateConfig() {
    const file = path.join(shared, '.env');
    if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink() || (fs.statSync(file).mode & 0o077)) throw new Error('请先准备 shared/.env（实体文件，权限 600）');
    const backend = fs.existsSync(path.join(root, 'backend/node_modules/dotenv')) ? path.join(root, 'backend') : path.join(R.readLink(path.join(root, 'current')), 'backend');
    const env = require(path.join(backend, 'node_modules/dotenv')).parse(fs.readFileSync(file));
    for (const [key, value] of Object.entries({ NODE_ENV: 'production', PORT: '8090', USE_POSTGRES: '0' })) {
      if (env[key] !== value) throw new Error('共享配置必须显式设置：' + key);
    }
    validateLogisticsEnvironment(env);
    if (!env.JWT_SECRET || env.JWT_SECRET.length < 32 || new Set(env.JWT_SECRET).size < 12 || /change-this|example|replace|changeme/i.test(env.JWT_SECRET)) throw new Error('共享 JWT_SECRET 未达到强随机密钥要求');
    for (const name of ['ENV_FILE', 'DATA_DIR', 'UPLOAD_DIR', 'IMAGE_CACHE_DIR', 'LOG_DIR', 'BACKUP_DIR', 'PUBLIC_DIR', 'MAINTENANCE_FILE', 'RELEASE_MODE']) {
      if (env[name]) throw new Error('路径由发布器管理，不应在 shared/.env 重定义：' + name);
    }
    return env;
  }
  function validateData(dir, all = true) {
    R.inventory(dir); // 拒绝隐藏的符号链接、设备或未知文件类型。
    const file = path.join(dir, 'microapp.sqlite');
    if (fs.existsSync(file)) {
      const db = new (require('node:sqlite').DatabaseSync)(file, { readOnly: true });
      try {
        if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
            db.prepare('PRAGMA user_version').get().user_version !== 1) throw new Error('SQLite 校验失败');
        for (const name of DATA_FILES) {
          const table = name === 'data.json' ? 'applications' : name.slice(0, -5);
          db.prepare('SELECT position,id,detail FROM ' + table + ' LIMIT 0');
        }
      } finally { db.close(); }
      return;
    }
    for (const name of all ? DATA_FILES : fs.readdirSync(dir).filter(n => n.endsWith('.json') && !['package.json', 'package-lock.json'].includes(n))) {
      const value = R.json(path.join(dir, name));
      if (DATA_FILES.includes(name) && (name === 'services_config.json' ? !value || Array.isArray(value) || typeof value !== 'object' : !Array.isArray(value))) throw new Error('业务 JSON 格式不匹配：' + name);
    }
  }
  function checkSpace(extra = 0) {
    const available = Number(cmd('df', ['-Pk', root]).trim().split('\n').pop().trim().split(/\s+/)[3]);
    const webSize = Number(docker(['du', '-sk', '/usr/share/nginx/html']).trim().split(/\s+/)[0]);
    const sharedSize = fs.existsSync(shared) ? Number(cmd('du', ['-sk', shared]).split(/\s+/)[0]) : 0;
    const needed = Math.max(1500000, (webSize + sharedSize) * 3 + extra + 262144);
    if (!Number.isFinite(available) || !Number.isFinite(needed) || available <= needed) throw new Error('发布、保留旧版和备份所需空间不足；不自动清理');
    return { availableKiB: available, requiredKiB: needed };
  }
  function verifyTag(tag) {
    const version = R.tagVersion(tag);
    const sha = cmd('git', ['-C', root, 'rev-parse', '--verify', `refs/tags/${tag}^{commit}`]).trim();
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('tag 未解析为完整 commit');
    const dirty = cmd('git', ['-C', root, 'diff', '--name-only', 'HEAD']).trim().split('\n').filter(Boolean);
    if (dirty.some(n => !n.startsWith('.qoder/'))) throw new Error('仓库存在未提交业务代码');
    const unknown = cmd('git', ['-C', root, 'ls-files', '--others', '--exclude-standard']).trim().split('\n').filter(Boolean);
    if (unknown.some(n => !n.startsWith('.qoder/') && !/^tmp_.*\.png$/.test(n) && !n.startsWith('backend/public/assets/') && !/^backend\/[a-z_]+\.json$/.test(n))) throw new Error('存在未知未提交文件，需先核对');
    for (const dir of ['backend', 'frontend/h5']) {
      for (const filename of ['package.json', 'package-lock.json']) {
        const pkg = JSON.parse(cmd('git', ['-C', root, 'show', `${sha}:${dir}/${filename}`]));
        if (pkg.version !== version || (pkg.packages && pkg.packages[''].version !== version)) throw new Error('tag 内包版本不一致');
      }
    }
    return sha;
  }
  function containerLink(name, target) {
    // 参数不拼入 shell，临时链接与目标链接位于同一文件系统。
    docker(['sh', '-c', 'set -eu; [ ! -e "$2" ] || [ -L "$2" ]; ln -s "$1" "$3"; mv -Tf "$3" "$2"',
      'microapp-link', target, `${WEB}/${name}`, `${WEB}/${name}.${crypto.randomUUID()}.tmp`]);
  }
  function webCurrent() {
    const value = docker(['readlink', '-f', `${WEB}/current`]).trim();
    if (!value.startsWith(WEB + '/releases/')) throw new Error('前端 current 越出独立发布目录');
    return value;
  }
  function start(dir) {
    const m = R.validateManifest(dir);
    const existing = pm2(true);
    if (existing && existing.pm2_env.status !== 'stopped') throw new Error('必须先停写再更换 PM2 目标');
    // 只移除已停止的同名进程配置，不触及其他项目。
    if (existing) cmd('pm2', ['delete', APP]);
    const ecosystem = m.legacy ? path.join(dir, 'ecosystem.legacy.cjs') : path.join(dir, 'backend/ecosystem.config.js');
    cmd('pm2', ['start', ecosystem, '--only', APP, '--update-env'], { env: { ...process.env, DEPLOY_ROOT: root } });
  }
  async function health(dir, maintenance = true) {
    const m = R.validateManifest(dir);
    const deadline = Date.now() + 90000;
    for (let i = 0; i < 30 && Date.now() < deadline; i++) {
      try {
        const api = JSON.parse(cmd('curl', ['-fsS', '--connect-timeout', '2', '--max-time', '4',
          'http://127.0.0.1:8090/api/health']));
        if (api.version !== m.version || api.gitSha !== m.gitSha || api.ready !== true || api.maintenance !== maintenance) throw new Error('API 身份不匹配');
        const html = cmd('curl', ['-fsS', '--connect-timeout', '2', '--max-time', '4', 'https://microapp.zndkfx.com/']);
        if (R.sha(html) !== m.files['index.html']) throw new Error('公网前端摘要不匹配');
        const asset = Object.keys(m.files).find(n => n.endsWith('.js'));
        if (asset) {
          const uri = m.legacy ? '/' + asset : '/__releases/' + m.tag + '/' + asset;
          const headers = cmd('curl', ['-fsSI', '--max-time', '4', 'https://microapp.zndkfx.com' + uri]);
          if (!/content-type:\s*(?:application|text)\/javascript/i.test(headers)) throw new Error('资源返回非 JavaScript');
          const content = cmd('curl', ['-fsS', '--max-time', '4', 'https://microapp.zndkfx.com' + uri]);
          if (R.sha(content) !== m.files[asset]) throw new Error('公网资源摘要不匹配');
        }
        checkTarget(dir);
        if (R.readLink(path.join(root, 'current')) !== dir || webCurrent() !== `${WEB}/releases/${m.tag}`) throw new Error('前后端切换指向不一致');
        return;
      } catch { await pause(2000); }
    }
    throw new Error('就绪检查超时：API 版本、公网产物或 PM2 指向不匹配');
  }
  function maintenance() { mkdir(shared); fs.writeFileSync(path.join(shared, '.maintenance'), 'maintenance\n', { mode: 0o600 }); }
  function unmaintain() { fs.unlinkSync(path.join(shared, '.maintenance')); }
  function copyNew(source, destination, filter) {
    if (fs.existsSync(destination)) throw new Error('目标已存在，拒绝覆盖');
    fs.cpSync(source, destination, { recursive: true, dereference: false, filter });
  }
  return { ...options, root, shared, releases, stateFile, cmd, docker, mkdir, state, save, release, pm2, checkTarget,
    portFree, stop, validateConfig, validateData, checkSpace, verifyTag, containerLink, webCurrent, start, health,
    maintenance, unmaintain, copyNew, pause };
}

async function prepare(c) {
  if (!c.tag) throw new Error('需要 --tag');
  const sha = c.verifyTag(c.tag), destination = c.release(c.tag);
  if (fs.existsSync(destination)) throw new Error('release 已存在，拒绝覆盖；用 --activate 或核对失败准备现场');
  c.checkSpace();
  c.mkdir(c.releases);
  c.cmd('git', ['-C', c.root, 'worktree', 'add', '--detach', destination, 'refs/tags/' + c.tag]);
  for (const dir of ['backend', 'frontend/h5']) c.cmd('npm', ['ci', '--no-audit', '--no-fund'], { cwd: path.join(destination, dir), timeout: 600000 });
  c.cmd('npm', ['run', 'build', '--', '--base', `/__releases/${c.tag}/`], { cwd: path.join(destination, 'frontend/h5'), timeout: 600000 });
  const manifest = R.manifest(destination, c.tag, sha);
  R.write(path.join(destination, 'release-manifest.json'), manifest);
  c.docker(['mkdir', '-p', `${WEB}/releases`]);
  c.docker(['sh', '-c', '[ ! -e "$1" ]; mkdir "$1"', 'microapp-prepare', `${WEB}/releases/${c.tag}`]);
  c.cmd('docker', ['cp', path.join(destination, 'frontend/h5/dist') + '/.', `${CONTAINER}:${WEB}/releases/${c.tag}`]);
  verifyContainer(c, destination);
  console.log('目标版本准备完成；未停止服务，尚未激活。');
}
function verifyContainer(c, dir) {
  const m = R.validateManifest(dir);
  const out = c.docker(['sh', '-c', 'cd "$1"; find . -type l -print; find . -type f -exec sha256sum {} \\;', 'microapp-hashes', `${WEB}/releases/${m.tag}`]);
  const actual = {};
  for (const line of out.trim().split('\n').filter(Boolean)) {
    const match = line.match(/^([a-f0-9]{64})\s+\.\/(.+)$/);
    if (!match) throw new Error('容器产物含链接或非法摘要');
    actual[match[2]] = match[1];
  }
  if (JSON.stringify(Object.fromEntries(Object.entries(actual).sort())) !== JSON.stringify(Object.fromEntries(Object.entries(m.files).sort()))) throw new Error('容器产物摘要不一致');
}
function strictSnapshot(c, source, destination) {
  R.inventory(source);
  c.copyNew(source, destination);
  if (R.treeDigest(source) !== R.treeDigest(destination)) throw new Error('复制摘要不匹配');
}
async function backup(c, legacy = false) {
  const target = legacy ? c.root : R.readLink(path.join(c.root, 'current'));
  if (!target) throw new Error('缺少 current，不能备份版本化布局');
  c.checkTarget(target);
  c.checkSpace();
  const dataDir = legacy ? path.join(c.root, 'backend') : path.join(c.shared, 'data');
  if (legacy) {
    for (const file of fs.readdirSync(dataDir).filter(n => n.endsWith('.json'))) R.json(path.join(dataDir, file));
  } else c.validateData(dataDir);
  if (c.mode === '--plan') { console.log('备份预检通过；未停写、未建立正式备份。'); return; }
  if (c.pm2().pm2_env.status !== 'stopped' || !await c.portFree()) throw new Error('备份要求目标 stopped 且端口释放');
  const base = c['backup-root'] || '/root/low-altitude-backups';
  if (!path.isAbsolute(base) || inside(c.root, path.resolve(base))) throw new Error('备份根目录必须位于项目外');
  c.mkdir(base);
  const out = fs.mkdtempSync(path.join(base, 'pre-version-update-'));
  fs.writeFileSync(path.join(out, 'pm2-private.json'), c.cmd('pm2', ['jlist']), { mode: 0o600 });
  fs.writeFileSync(path.join(out, 'nginx-private.conf'), c.docker(['nginx', '-T']), { mode: 0o600 });
  fs.writeFileSync(path.join(out, 'nginx-inspect-private.json'), c.cmd('docker', ['inspect', CONTAINER]), { mode: 0o600 });
  c.cmd('git', ['-C', c.root, 'bundle', 'create', path.join(out, 'repository.bundle'), '--all']);
  c.cmd('git', ['-C', c.root, 'bundle', 'verify', path.join(out, 'repository.bundle')]);
  const archives = [];
  function archive(name, dir, members) {
    const file = path.join(out, name);
    c.cmd('tar', ['-czf', file, '-C', dir, ...members], { timeout: 600000 });
    c.cmd('gzip', ['-t', file]); c.cmd('tar', ['-tzf', file]);
    c.cmd('tar', ['-dzf', file, '-C', dir]);
    archives.push(name);
  }
  if (legacy) archive('project.tar.gz', c.root, ['--exclude=./.git', '--exclude=./.qoder', '--exclude=./releases', '--exclude=./.deploy-lock', '--exclude=./.smoke-backend', '.']);
  else {
    archive('shared.tar.gz', c.root, ['shared']);
    archive('releases.tar.gz', c.root, ['releases', 'current', ...(R.readLink(path.join(c.root, 'previous')) ? ['previous'] : [])]);
  }
  for (const [name, source] of [['nginx-static.tar.gz', '/usr/share/nginx/html'], ...(!legacy ? [['nginx-releases.tar.gz', WEB]] : [])]) {
    const file = path.join(out, name);
    // 二进制输出直接落入受控文件，绝不转字符串或向终端回显。
    const fd = fs.openSync(file, 'wx', 0o600);
    try { c.cmd('docker', ['exec', CONTAINER, 'tar', '-czf', '-', '-C', source, '.'], { stdio: ['ignore', fd, 'pipe'], encoding: null, timeout: 600000 }); }
    finally { fs.closeSync(fd); }
    c.cmd('gzip', ['-t', file]); c.cmd('tar', ['-tzf', file]); archives.push(name);
  }
  const restored = path.join(out, 'restore-check'); c.mkdir(restored);
  const member = legacy ? './backend' : 'shared/data';
  c.cmd('tar', ['-xzf', path.join(out, legacy ? 'project.tar.gz' : 'shared.tar.gz'), '-C', restored, member]);
  const restoredData = path.join(restored, legacy ? 'backend' : 'shared/data');
  if (!legacy) c.validateData(restoredData);
  for (const name of fs.readdirSync(dataDir).filter(n => n.endsWith('.json') || n === 'microapp.sqlite')) {
    if (R.sha(fs.readFileSync(path.join(dataDir, name))) !== R.sha(fs.readFileSync(path.join(restoredData, name)))) throw new Error('备份恢复数据摘要不一致');
    if (name.endsWith('.json')) R.json(path.join(restoredData, name));
  }
  if (c.pm2().pm2_env.status !== 'stopped' || !await c.portFree()) throw new Error('备份期间服务状态改变');
  const sums = [...archives, 'repository.bundle', 'pm2-private.json', 'nginx-private.conf', 'nginx-inspect-private.json'].map(n => `${R.sha(fs.readFileSync(path.join(out, n)))}  ${n}\n`).join('');
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), sums, { mode: 0o600 });
  c.cmd('sha256sum', ['-c', 'SHA256SUMS'], { cwd: out });
  fs.writeFileSync(path.join(out, 'COMPLETE.txt'), '已校验摘要、压缩包和 JSON 恢复抽检；不是完整灾备演练。\n', { mode: 0o600 });
  console.log('已验证停写备份：' + out);
  return out;
}

async function activate(c, target, recoveryOld) {
  const old = recoveryOld || R.readLink(path.join(c.root, 'current'));
  if (!old || old === target) throw new Error('缺少可切换的前后版本');
  const before = R.validateManifest(old), next = R.validateManifest(target);
  const migrate = c.command === 'deploy' && before.dataSchema === 'rbac-v1' && next.dataSchema === 'sqlite-v1';
  if (next.legacy || before.dataSchema !== next.dataSchema && !before.legacy && !migrate) throw new Error('回滚数据结构未经兼容核验');
  const history = c.state();
  if (before.legacy && history?.businessOpened) throw new Error('首发已开放业务，拒绝自动旧版回退或重新首发');
  c.validateConfig(); c.validateData(path.join(c.shared, 'data')); verifyContainer(c, target);
  const oldWeb = `${WEB}/releases/${before.tag}`;
  if (!recoveryOld && c.webCurrent() !== oldWeb) throw new Error('激活前前后端已不一致；先执行 --recover');
  c.maintenance();
  const digest = R.treeDigest(path.join(c.shared, 'data'));
  const save = value => c.save({ ...history, ...value,
    ...(value.stage === 'restored' ? { failedTarget: target, target: old } : {}),
    dataBefore: digest, businessOpened: false });
  await R.activateTransaction({ old, target, save,
    stop: () => c.stop(recoveryOld ? undefined : old),
    switchBackend: () => R.link(target, path.join(c.root, 'current')),
    switchFrontend: () => c.containerLink('current', `${WEB}/releases/${next.tag}`),
    start: () => c.start(target), health: () => c.health(target),
    restore: async () => {
      await c.stop();
      if ((before.legacy || migrate) && R.treeDigest(path.join(c.shared, 'data')) !== digest) throw new Error('共享数据发生变化，禁止旧版回退');
      R.link(old, path.join(c.root, 'current')); c.containerLink('current', oldWeb); c.start(old);
    },
    verifyRestore: () => c.health(old) });
  R.link(old, path.join(c.root, 'previous')); c.containerLink('previous', oldWeb);
  c.cmd('pm2', ['save']);
  console.log('版本已通过维护状态验证，业务仍关闭；人工确认后执行 deploy --open。');
}

async function bootstrap(c) {
  if (!c.tag) throw new Error('首次迁移需要已准备的 --tag');
  const target = c.release(c.tag);
  R.validateManifest(target, c.tag); verifyContainer(c, target);
  c.validateConfig(); c.checkSpace();
  const history = c.state();
  if (R.readLink(path.join(c.root, 'current')) || history?.stage) throw new Error('首次迁移已开始；依据状态恢复，不重复 --apply');
  const sha = c.cmd('git', ['-C', c.root, 'rev-parse', 'HEAD']).trim();
  if (sha !== LEGACY_SHA) throw new Error('首次旧版必须是已核验的 bb059ee；原目录勿 pull 更新');
  c.checkTarget(c.root);
  const backend = path.join(c.root, 'backend');
  const originalConf = c.docker(['cat', CONF]), updated = patchNginx(originalConf);
  const oldIndex = c.cmd('git', ['-C', c.root, 'show', `${LEGACY_SHA}:backend/index.js`]);
  const bridgedIndex = bridgeLegacyIndex(oldIndex, path.join(c.shared, '.maintenance'), LEGACY_SHA);
  if (oldIndex !== fs.readFileSync(path.join(backend, 'index.js'), 'utf8')) throw new Error('旧版入口存在未归档修改');
  const source = c.cmd('git', ['-C', c.root, 'show', `${LEGACY_SHA}:backend/storage.js`]);
  if (source !== fs.readFileSync(path.join(backend, 'storage.js'), 'utf8') || /renameSync|rename\(/.test(source)) throw new Error('旧存储与已核验版本不一致，不能建立数据桥');
  const business = fs.readdirSync(backend).filter(n => n.endsWith('.json') && !['package.json', 'package-lock.json'].includes(n));
  for (const name of business) { if (fs.lstatSync(path.join(backend, name)).isSymbolicLink()) throw new Error('原业务 JSON 存在链接'); R.json(path.join(backend, name)); }
  if (c.mode === '--plan') { console.log('首发预检通过；将停写备份最新数据，保留旧产物，再迁移。未停止服务。'); return; }
  c.maintenance();
  c.save({ stage: 'bootstrap-stopping', old: c.root, target, businessOpened: false });
  await c.stop(c.root);
  const out = await backup(c, true);
  c.save({ stage: 'bootstrap-backed-up', old: c.root, target, backup: out, businessOpened: false });
  const data = path.join(c.shared, 'data');
  if (fs.existsSync(data)) throw new Error('shared/data 已存在，保留现场，禁止重写');
  c.mkdir(data);
  for (const name of business) fs.copyFileSync(path.join(backend, name), path.join(data, name), fs.constants.COPYFILE_EXCL);
  const created = [];
  for (const name of DATA_FILES) if (!fs.existsSync(path.join(data, name))) {
    // 核心历史文件不可凭空创建；只登记旧版尚未使用的新模块空文件。
    if (!['audit_logs.json', 'account_requests.json'].includes(name)) throw new Error('历史业务文件缺失：' + name);
    fs.writeFileSync(path.join(data, name), '[]', { flag: 'wx', mode: 0o600 }); created.push(name);
  }
  c.validateData(data);
  for (const [name, sourceDir] of [['uploads', 'public/uploads'], ['image-cache', '.image-cache'], ['logs', 'logs'], ['backups', 'backups']]) {
    const dest = path.join(c.shared, name), src = path.join(backend, sourceDir);
    if (fs.existsSync(dest)) throw new Error('共享运行目录已存在，需核对断点');
    if (fs.existsSync(src)) strictSnapshot(c, src, dest); else c.mkdir(dest);
  }
  const old = c.release('legacy-bb059ee'); c.mkdir(old);
  const exclusions = new Set([...business, '.env', '.jwt-secret', '.image-cache', 'logs', 'backups']);
  c.copyNew(backend, path.join(old, 'backend'), file => {
    const rel = path.relative(backend, file);
    return !exclusions.has(rel) && rel !== 'public/uploads';
  });
  fs.writeFileSync(path.join(old, 'backend/index.js'), bridgedIndex, { mode: 0o600 });
  // 旧代码仅直接 writeFileSync，桥接单个文件仍指向 shared。新版不使用此桥。
  for (const name of business) fs.symlinkSync(path.join(data, name), path.join(old, 'backend', name));
  for (const [relative, destination] of [['public/uploads', 'uploads'], ['.image-cache', 'image-cache'], ['logs', 'logs'], ['backups', 'backups']]) {
    fs.symlinkSync(path.join(c.shared, destination), path.join(old, 'backend', relative), 'dir');
  }
  fs.symlinkSync(path.join(c.shared, '.env'), path.join(old, 'backend/.env'));
  c.mkdir(path.join(old, 'frontend/h5/dist'));
  c.cmd('docker', ['cp', `${CONTAINER}:/usr/share/nginx/html/.`, path.join(old, 'frontend/h5/dist')]);
  const oldManifest = { tag: 'legacy-bb059ee', version: '1.0.0', gitSha: LEGACY_SHA, legacy: true, dataSchema: 'legacy',
    files: R.inventory(path.join(old, 'frontend/h5/dist')), rollback: '仅首发开放业务前，且 shared 摘要未改变' };
  R.write(path.join(old, 'release-manifest.json'), oldManifest);
  const ecosystem = { apps: [{ name: APP, cwd: path.join(old, 'backend'), script: path.join(old, 'backend/index.js'),
    exec_mode: 'fork', instances: 1, kill_timeout: 35000, env: { NODE_ENV: 'production', PORT: '8090', USE_POSTGRES: '0', LOGISTICS_ENABLED: '0' },
    out_file: path.join(c.shared, 'logs/legacy-out.log'), error_file: path.join(c.shared, 'logs/legacy-error.log') }] };
  fs.writeFileSync(path.join(old, 'ecosystem.legacy.cjs'), 'module.exports = ' + JSON.stringify(ecosystem), { flag: 'wx', mode: 0o600 });
  c.docker(['mkdir', '-p', `${WEB}/releases/legacy-bb059ee`]);
  c.cmd('docker', ['cp', path.join(old, 'frontend/h5/dist') + '/.', `${CONTAINER}:${WEB}/releases/legacy-bb059ee`]);
  verifyContainer(c, old);
  fs.writeFileSync(path.join(old, 'nginx-original-private.conf'), originalConf, { flag: 'wx', mode: 0o600 });
  const staged = path.join(old, 'nginx-staged-private.conf'); fs.writeFileSync(staged, updated, { mode: 0o600 });
  c.containerLink('current', `${WEB}/releases/legacy-bb059ee`);
  c.save({ stage: 'bootstrap-configuring', old, target, backup: out, created, dataBefore: R.treeDigest(data), businessOpened: false });
  try {
    c.cmd('docker', ['cp', staged, `${CONTAINER}:${CONF}.microapp-stage`]);
    c.docker(['mv', `${CONF}.microapp-stage`, CONF]);
    c.docker(['nginx', '-t']); c.docker(['nginx', '-s', 'reload']);
  } catch {
    c.cmd('docker', ['cp', path.join(old, 'nginx-original-private.conf'), `${CONTAINER}:${CONF}`]);
    c.docker(['nginx', '-t']); c.docker(['nginx', '-s', 'reload']);
    throw new Error('独立站点配置失败，已尝试恢复原配置；后端仍 stopped，按状态恢复');
  }
  R.link(old, path.join(c.root, 'current'));
  c.save({ stage: 'bootstrap-migrated', old, target, backup: out, created, businessOpened: false });
  // 首发桥只启动健康/维护接口，原有 seed 与任务被关闭。
  c.start(old); await c.health(old);
  await activate(c, target);
}

async function recover(c) {
  const s = c.state();
  if (!s || !s.old || !s.target || s.businessOpened) throw new Error('无可自动恢复的未开放状态');
  const old = s.old;
  if (old === c.root) {
    // 首发桥启动之前，原代码与原数据未被改动；丢弃的是切换尝试，不是业务数据。
    c.checkTarget(c.root);
    c.cmd('pm2', ['restart', APP]);
    let healthy = false;
    for (let i = 0; i < 15; i++) {
      try {
        c.cmd('curl', ['-fsS', '--max-time', '4', 'http://127.0.0.1:8090/api/services/config', '-o', '/dev/null']);
        healthy = true; break;
      } catch { await c.pause(2000); }
    }
    if (!healthy) throw new Error('原入口恢复未就绪；保留现场，不重复重启');
    c.save({ ...s, stage: 'bootstrap-original-restored' }); c.cmd('pm2', ['save']);
    console.log('原服务已恢复；原数据未改动，部分 shared 保留待人工核对，不重复迁移。'); return;
  }
  R.contained(c.releases, old); R.validateManifest(old);
  c.maintenance(); await c.stop();
  if (R.validateManifest(old).legacy && s.dataBefore && R.treeDigest(path.join(c.shared, 'data')) !== s.dataBefore) throw new Error('共享数据已变更，旧版恢复需人工核验');
  R.link(old, path.join(c.root, 'current')); c.containerLink('current', `${WEB}/releases/${R.validateManifest(old).tag}`);
  c.start(old); await c.health(old); c.save({ ...s, stage: 'restored', failedTarget: s.target, target: old }); c.cmd('pm2', ['save']);
  console.log('前后端旧指向恢复并验收；维护标志保留。');
}
async function main(argv) {
  const options = args(argv);
  if (process.platform !== 'linux' || process.getuid() !== 0) throw new Error('发布入口只允许 Linux root 执行');
  const c = context(options);
  if (c.mode === '--plan') {
    if (c.command === 'bootstrap') return bootstrap(c);
    if (c.command === 'backup') return backup(c);
    c.validateConfig(); const space = c.checkSpace();
    if (c.command === 'deploy') { c.verifyTag(c.tag); }
    else {
      const current = R.readLink(path.join(c.root, 'current')), previous = R.readLink(path.join(c.root, 'previous'));
      if (!previous || R.validateManifest(previous).legacy || R.validateManifest(current).dataSchema !== R.validateManifest(previous).dataSchema) throw new Error('没有经核验的同结构回滚目标');
    }
    console.log('只读发布预检通过：' + JSON.stringify(space)); return;
  }
  const unlock = R.acquireLock(c.root);
  try {
    if (c.command === 'backup') return await backup(c);
    if (c.command === 'bootstrap') return await bootstrap(c);
    if (c.mode === '--prepare') { c.validateConfig(); return await prepare(c); }
    if (c.mode === '--recover') return await recover(c);
    if (c.mode === '--open') {
      const s = c.state(), current = R.readLink(path.join(c.root, 'current'));
      if (!s || !['verified', 'restored'].includes(s.stage) || s.target !== current || R.validateManifest(current).legacy) throw new Error('只能开放已验收的新版');
      c.validateConfig(); c.validateData(path.join(c.shared, 'data')); await c.health(current);
      c.save({ ...s, stage: 'opened', businessOpened: true }); // 在放行业务前永久关闭首发旧版自动回退边界。
      c.unmaintain(); await c.health(current, false); c.cmd('pm2', ['save']);
      console.log('业务已开放；需人工验收登录、权限、订单和其他站点。'); return;
    }
    const previous = R.readLink(path.join(c.root, 'previous'));
    const target = c.command === 'rollback' ? previous : c.release(c.tag);
    if (!target) throw new Error('目标版本不存在');
    if (c.command === 'rollback' && R.validateManifest(target).legacy) throw new Error('首发旧版仅允许未开放阶段 --recover，不作为常规回滚目标');
    const s = c.state();
    if (s && !['opened', 'verified', 'restored'].includes(s.stage)) throw new Error('存在未完成部署，先核对 --recover');
    if (c.command === 'deploy') {
      const m = R.validateManifest(target, c.tag);
      if (c.verifyTag(c.tag) !== m.gitSha) throw new Error('tag 与准备产物 commit 不一致');
    }
    // 激活前先停写并生成新的已验证备份，失败保留 stopped 与维护状态。
    const old = R.readLink(path.join(c.root, 'current'));
    c.maintenance(); c.save({ ...s, stage: 'pre-backup-stopping', old, target, businessOpened: false });
    await c.stop(old); const backupPath = await backup(c);
    c.save({ ...s, stage: 'pre-backup-complete', old, target, backup: backupPath, businessOpened: false });
    await activate(c, target);
  } finally { unlock(); }
}
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error('中止：' + error.message); process.exitCode = 1; });
module.exports = { args, context, main, prepare, bootstrap, backup, activate, recover, verifyContainer, DATA_FILES };
