// 版本产物、锁、摘要和切换原语；工具调用可注入以做隔离故障测试。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { inside } = require('../backend/runtimePaths');
const SEMVER = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
function tagVersion(tag) { if (!SEMVER.test(tag)) throw new Error('必须使用完整 SemVer tag'); return tag.slice(1); }
function run(tool, args, options = {}) {
  try { return execFileSync(tool, args, { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024, ...options }); }
  catch { throw new Error('工具执行失败：' + tool); } // 不回显工具中的环境或业务正文。
}
function sha(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function write(file, value) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
  fs.renameSync(temp, file);
}
function inventory(root, { exclude = [], internalLinks = false } = {}) {
  const result = {};
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name), relative = path.relative(root, file).split(path.sep).join('/');
      if (exclude.some(n => relative === n || relative.startsWith(n + '/'))) continue;
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) {
        const real = fs.realpathSync(file);
        if (!internalLinks || !inside(fs.realpathSync(root), real) || !fs.statSync(real).isFile()) throw new Error('产物或数据不允许包含越界符号链接');
        result[relative] = { link: fs.readlinkSync(file), sha256: sha(fs.readFileSync(real)) };
        continue;
      }
      if (stat.isDirectory()) walk(file);
      else if (stat.isFile()) result[path.relative(root, file).split(path.sep).join('/')] = sha(fs.readFileSync(file));
      else throw new Error('不支持的文件类型');
    }
  }
  walk(root);
  return result;
}
function treeDigest(root) { return sha(JSON.stringify(inventory(root))); }
function acquireLock(root) {
  const file = path.join(root, '.deploy-lock');
  let fd;
  try { fd = fs.openSync(file, 'wx', 0o600); } catch { throw new Error('部署锁已存在；核实原进程退出及状态后再人工解锁'); }
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
  fs.closeSync(fd);
  return () => { fs.unlinkSync(file); };
}
function link(target, destination) {
  if (fs.existsSync(destination) && !fs.lstatSync(destination).isSymbolicLink()) throw new Error('切换目标不是软链接');
  const temp = destination + '.' + crypto.randomUUID() + '.tmp';
  fs.symlinkSync(target, temp, process.platform === 'win32' ? 'junction' : 'dir');
  fs.renameSync(temp, destination);
}
function readLink(file) {
  try { if (!fs.lstatSync(file).isSymbolicLink()) throw new Error('切换指向不是软链接'); return fs.realpathSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function contained(root, target) {
  if (!inside(root, target) || path.resolve(root) === path.resolve(target)) throw new Error('路径越出允许范围');
  let parent = target;
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  if (!inside(fs.realpathSync(root), fs.realpathSync(parent))) throw new Error('真实路径越出允许范围');
  return target;
}
function validatePackage(root, version) {
  for (const dir of ['backend', 'frontend/h5']) {
    const pkg = json(path.join(root, dir, 'package.json')), lock = json(path.join(root, dir, 'package-lock.json'));
    if (pkg.version !== version || lock.version !== version || lock.packages[''].version !== version) throw new Error('包或锁文件版本不匹配');
  }
}
function manifest(root, tag, gitSha) {
  const version = tagVersion(tag);
  validatePackage(root, version);
  const files = inventory(path.join(root, 'frontend/h5/dist'));
  if (!files['index.html'] || !Object.keys(files).some(n => n.endsWith('.js'))) throw new Error('前端产物不完整');
  const sources = Object.fromEntries(['backend', 'frontend/h5'].map(dir => [dir,
    sha(JSON.stringify(inventory(path.join(root, dir), { exclude: ['node_modules', 'dist'] })))]));
  const dependencyRoot = path.join(root, 'backend/node_modules');
  if (!fs.existsSync(dependencyRoot)) throw new Error('缺少已安装的后端依赖');
  const dependencies = sha(JSON.stringify(inventory(dependencyRoot, { internalLinks: true })));
  return { tag, version, gitSha, dataSchema: 'sqlite-v1', legacy: false, files, sources, dependencies,
    locks: Object.fromEntries(['backend', 'frontend/h5'].map(dir => [dir, sha(fs.readFileSync(path.join(root, dir, 'package-lock.json')))])),
    rollback: '仅同数据结构代码回滚；不恢复业务数据或密钥' };
}
function validateManifest(root, expectedTag) {
  const m = json(path.join(root, 'release-manifest.json'));
  if (m.legacy) {
    if (m.tag !== 'legacy-bb059ee' || !/^[a-f0-9]{40}$/.test(m.gitSha)) throw new Error('旧版清单无效');
  } else {
    if (expectedTag && m.tag !== expectedTag) throw new Error('发布 tag 不匹配');
    if (!/^[a-f0-9]{40}$/.test(m.gitSha)) throw new Error('发布 commit 无效');
    const generated = manifest(root, m.tag, m.gitSha);
    if (JSON.stringify(generated) !== JSON.stringify(m)) throw new Error('发布产物、版本或锁文件摘要变化');
  }
  if (JSON.stringify(inventory(path.join(root, 'frontend/h5/dist'))) !== JSON.stringify(m.files)) throw new Error('前端摘要不匹配');
  return m;
}
async function activateTransaction({ old, target, save, stop, switchBackend, switchFrontend, start, health, restore, verifyRestore }) {
  // 每个有副作用的阶段先持久化，进程中断时保留足够信息用于恢复。
  try {
    for (const [stage, action] of [['stopping', stop], ['backend-switch', switchBackend], ['frontend-switch', switchFrontend], ['starting', start], ['verifying', health]]) {
      save({ stage, old, target });
      await action();
    }
    save({ stage: 'verified', old, target });
  } catch (error) {
    save({ stage: 'restoring', old, target });
    try { await restore(); await verifyRestore(); save({ stage: 'restored', old, target }); }
    catch { save({ stage: 'restore-failed', old, target }); throw new Error('回滚失败；保持维护，依据 deployment-state.json 恢复，不要重复重启'); }
    throw error;
  }
}
module.exports = { tagVersion, run, sha, json, write, inventory, treeDigest, acquireLock, link, readLink, contained,
  validatePackage, manifest, validateManifest, activateTransaction };
