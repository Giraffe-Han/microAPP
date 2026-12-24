#!/usr/bin/env node
/**
 * 创建 / 恢复 root 账号（只能在服务器命令行执行，接口无法授予 root）
 *
 *   npm run init:root
 *   npm run init:root -- --account root
 *
 * - 账号已存在：提升为 root 并重置密码（保留该账号其余数据）
 * - 账号不存在：新建 root 账号
 * - 同时清除锁定 / 强制改密标记，并让该账号已有的登录状态失效
 *
 * 也用于 root 忘记密码时的恢复。建议在 pm2 stop 状态下执行。
 */
const { loadEnv, backupUsers, accountOf, storageMode } = require('./common');
loadEnv();

const readline = require('readline');
const { randomUUID } = require('crypto');
const bcrypt = require('bcryptjs');
const { initStorage, readUsersDB, writeUsersDB } = require('../storage');
const { appendAuditLog } = require('../audit');
const { validatePassword, describePasswordRule } = require('../passwordPolicy');
const { ROLES } = require('../permissions');

const ACCOUNT_PATTERN = /^[A-Za-z0-9_@.\-]{4,32}$/;

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index !== -1 ? process.argv[index + 1] : undefined;
}

/**
 * 逐行读取输入；密码输入时不回显。用异步迭代器读行，管道输入时也不会丢行
 */
function createPrompter() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: !!process.stdin.isTTY
  });
  let muted = false;
  rl._writeToOutput = (text) => {
    if (!muted) rl.output.write(text);
  };
  const lines = rl[Symbol.asyncIterator]();

  async function ask(question, { hidden = false } = {}) {
    process.stdout.write(question);
    muted = hidden;
    const { value, done } = await lines.next();
    muted = false;
    if (hidden) process.stdout.write('\n');
    if (done) throw new Error('输入已结束');
    return String(value || '').trim();
  }

  async function confirm(question) {
    const answer = await ask(`${question} [y/N] `);
    return /^y(es)?$/i.test(answer);
  }

  return { ask, confirm, close: () => rl.close() };
}

async function main() {
  await initStorage();
  const users = await readUsersDB();
  if (!Array.isArray(users)) {
    throw new Error('用户数据格式异常（不是数组），已中止');
  }

  const prompt = createPrompter();
  try {
    console.log(`存储：${storageMode()}，用户总数：${users.length}`);
    const roots = users.filter(u => u.role === 'root');
    if (roots.length) {
      console.log(`已有 root 账号：${roots.map(accountOf).join(', ')}`);
    }

    const account = argValue('--account') || await prompt.ask('root 登录账号（默认 root）：') || 'root';
    if (!ACCOUNT_PATTERN.test(account)) {
      throw new Error('账号需为 4-32 位字母、数字或 _ @ . -');
    }

    const index = users.findIndex(u => u.username === account || u.phone === account);
    const existing = index !== -1 ? users[index] : null;
    let name = existing?.name;

    if (existing) {
      const ok = await prompt.confirm(`账号 ${account} 已存在（${existing.name || '-'}，当前角色 ${existing.role}），将其设为 root 并重置密码？`);
      if (!ok) {
        console.log('已取消。');
        return;
      }
    } else {
      name = await prompt.ask('显示名称（默认 超级管理员）：') || '超级管理员';
      const ok = await prompt.confirm(`将新建 root 账号 ${account}（${name}），确认？`);
      if (!ok) {
        console.log('已取消。');
        return;
      }
    }

    const password = await prompt.ask(`设置密码（${describePasswordRule(ROLES.root.level)}）：`, { hidden: true });
    const invalid = validatePassword(password, {
      level: ROLES.root.level,
      accounts: [account, existing?.phone, existing?.username]
    });
    if (invalid) throw new Error(invalid);
    const again = await prompt.ask('再次输入密码：', { hidden: true });
    if (again !== password) throw new Error('两次输入的密码不一致');

    const now = new Date().toISOString();
    const passwordHash = await bcrypt.hash(password, 10);
    let target;

    if (existing) {
      target = { ...existing, role: 'root', password: '', passwordHash, passwordChangedAt: now, mustChangePassword: false };
      delete target.passwordLockedReason;
      delete target.serviceScopes;
      delete target.customPermissions;
      delete target.refreshToken;
      delete target.refreshTokenExpiresAt;
    } else {
      target = {
        id: randomUUID(),
        username: account,
        phone: /^1[3-9]\d{9}$/.test(account) ? account : '',
        password: '',
        passwordHash,
        name,
        role: 'root',
        avatar: '',
        createTime: now,
        passwordChangedAt: now,
        createdBy: 'server-cli'
      };
    }

    const backupFile = backupUsers(users, 'before-init-root');
    console.log(`已备份原始数据：${backupFile}`);

    const next = existing ? users.map((u, i) => (i === index ? target : u)) : [...users, target];
    if (!await writeUsersDB(next, users)) {
      throw new Error('写入用户数据失败');
    }

    const check = (await readUsersDB()).find(u => u.id === target.id);
    if (!check || check.role !== 'root' || !await bcrypt.compare(password, check.passwordHash)) {
      throw new Error(`回读校验失败，请用备份恢复：${backupFile}`);
    }

    await appendAuditLog({
      action: 'root.init',
      actorId: null,
      actorName: 'server-cli',
      actorRole: 'system',
      ip: '',
      targetType: 'user',
      targetId: target.id,
      detail: { account, created: !existing, previousRole: existing?.role || null }
    });

    console.log(`\nroot 账号已就绪：${account}。请用该账号登录后台，为其他管理员重置密码。`);
  } finally {
    prompt.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch(err => {
    console.error(`\n失败：${err.message}`);
    process.exit(1);
  });
