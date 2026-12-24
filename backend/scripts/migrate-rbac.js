#!/usr/bin/env node
/**
 * 权限体系数据迁移（保留全部用户数据，只做最小必要修改）
 *
 *   npm run migrate:rbac              预览（dry-run，不写入）
 *   npm run migrate:rbac -- --apply   备份后写入
 *
 * 处理内容：
 * 1. 规整 role：去空格/转小写，未知角色归为 user（未知角色本来就没有任何后台权限）
 * 2. 明文密码：没有哈希的先补齐哈希（保证还能登录），然后清空明文字段
 * 3. 后台账号仍在使用历史默认密码的：锁定（随机哈希 + 强制改密 + 踢下线），需由 root 重置密码后才能登录
 * 4. 非 service_admin 角色上残留的 serviceScopes 字段删除；root/普通用户上的 customPermissions 删除
 *
 * 建议执行顺序：pm2 stop → migrate:rbac --apply → init:root → pm2 start
 * （服务进程会缓存用户数据，运行中迁移可能被进程内的旧缓存回写覆盖）
 */
const { loadEnv, backupUsers, accountOf, storageMode, KNOWN_DEFAULT_PASSWORDS } = require('./common');
loadEnv();

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { initStorage, readUsersDB, writeUsersDB } = require('../storage');
const { ROLES, getRoleLevel, isCustomizableRole } = require('../permissions');
const { appendAuditLog } = require('../audit');

const APPLY = process.argv.includes('--apply');

function usesDefaultPassword(user) {
  if (user.password && KNOWN_DEFAULT_PASSWORDS.includes(user.password)) return true;
  if (!user.passwordHash) return false;
  return KNOWN_DEFAULT_PASSWORDS.some(pw => bcrypt.compareSync(pw, user.passwordHash));
}

function migrateUser(original) {
  const user = { ...original };
  const changes = [];

  // 1. 角色
  const rawRole = original.role;
  const normalized = String(rawRole || '').trim().toLowerCase();
  const role = ROLES[normalized] ? normalized : 'user';
  if (role !== rawRole) {
    user.role = role;
    changes.push(ROLES[normalized]
      ? `角色写法规整：${JSON.stringify(rawRole)} → ${role}`
      : `未知角色 ${JSON.stringify(rawRole)} → user`);
  }

  // 3. 默认密码锁定（先于明文清理判断，因为要用到明文）
  const isBackend = getRoleLevel(user) > 0;
  let locked = false;
  if (isBackend && usesDefaultPassword(user)) {
    user.passwordHash = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);
    user.mustChangePassword = true;
    user.passwordLockedReason = 'default_password';
    delete user.refreshToken;
    delete user.refreshTokenExpiresAt;
    locked = true;
    changes.push('后台账号使用历史默认密码 → 锁定，需 root 重置密码');
  }

  // 2. 明文密码
  if (original.password) {
    if (!user.passwordHash) {
      user.passwordHash = bcrypt.hashSync(String(original.password), 10);
      changes.push('补齐密码哈希');
    }
    user.password = '';
    if (!locked) changes.push('清除明文密码');
  }

  // 4. 数据范围字段
  if (role !== 'service_admin' && user.serviceScopes !== undefined) {
    delete user.serviceScopes;
    changes.push('删除非业务管理员的 serviceScopes');
  }
  if (role === 'service_admin' && !(Array.isArray(user.serviceScopes) && user.serviceScopes.length)) {
    changes.push('⚠ 业务管理员未配置数据范围，登录后看不到任何数据（不自动修改）');
  }
  if (!isCustomizableRole(role) && user.customPermissions !== undefined) {
    delete user.customPermissions;
    changes.push('删除 root/普通用户上无效的自定义权限');
  }

  return { user, changes, locked };
}

async function main() {
  await initStorage();
  const users = await readUsersDB();
  if (!Array.isArray(users)) {
    throw new Error('用户数据格式异常（不是数组），已中止');
  }

  console.log(`存储：${storageMode()}，用户总数：${users.length}，模式：${APPLY ? '写入（--apply）' : '预览（dry-run）'}`);
  console.log('');

  const results = users.map(migrateUser);
  const changed = results.filter(r => r.changes.length);

  for (const { user, changes } of changed) {
    console.log(`- [${user.role}] ${accountOf(user)}（id=${user.id}）`);
    for (const c of changes) console.log(`    · ${c}`);
  }

  const summary = {
    total: users.length,
    changed: changed.length,
    locked: results.filter(r => r.locked).length,
    plaintextCleared: users.filter(u => u.password).length,
    roots: results.filter(r => r.user.role === 'root').length
  };
  console.log('');
  console.log(`需要修改 ${summary.changed} 个账号；其中锁定 ${summary.locked} 个，清除明文密码 ${summary.plaintextCleared} 个。`);
  if (!summary.roots) {
    console.log('当前没有 root 账号，迁移后请执行 npm run init:root 创建。');
  }

  if (!APPLY) {
    console.log('\n以上为预览，未写入任何数据。确认无误后执行：npm run migrate:rbac -- --apply');
    return;
  }
  if (!changed.length) {
    console.log('\n无需修改。');
    return;
  }

  const backupFile = backupUsers(users, 'before-rbac');
  console.log(`\n已备份原始数据：${backupFile}`);

  const next = results.map(r => r.user);
  if (!await writeUsersDB(next, users)) {
    throw new Error('写入用户数据失败，原始数据未改动（备份见上）');
  }

  // 回读校验：数量一致且不再有明文密码
  const check = await readUsersDB();
  if (check.length !== users.length || check.some(u => u.password)) {
    throw new Error(`回读校验失败，请用备份恢复：${backupFile}`);
  }

  await appendAuditLog({
    action: 'rbac.migrate',
    actorId: null,
    actorName: 'server-cli',
    actorRole: 'system',
    ip: '',
    targetType: 'users',
    targetId: '',
    detail: { ...summary, backupFile: require('path').basename(backupFile) }
  });

  console.log('迁移完成。');
}

main()
  .then(() => process.exit(0))
  .catch(err => {
    console.error(`\n迁移失败：${err.message}`);
    process.exit(1);
  });
