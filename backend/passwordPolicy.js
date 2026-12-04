/**
 * 统一密码策略
 * 注册、自助改密、管理员重置、init-root 都走这里，避免各处规则不一致
 *
 * - 长度：普通用户 8 位起，后台账号 10 位起，root 12 位起，上限 64 位（bcrypt 只取前 72 字节）
 * - 必须同时包含大写字母、小写字母、数字和特殊字符
 * - 只允许可见 ASCII 字符（不含空格、中文），避免各端输入法/编码差异导致登录不上
 * - 不能包含账号/手机号，不能是历史默认密码
 */
const { randomInt } = require('crypto');

// 历史代码中硬编码过的管理员默认密码，命中即视为已泄露
const KNOWN_DEFAULT_PASSWORDS = ['admin', 'dkjjfwy2026DSL', 'dkyxAdmin'];

const MAX_LENGTH = 64;
const ROOT_LEVEL = 100;

function minLengthFor(level = 0) {
  if (level >= ROOT_LEVEL) return 12;
  if (level > 0) return 10;
  return 8;
}

function describePasswordRule(level = 0) {
  return `密码需为 ${minLengthFor(level)}-${MAX_LENGTH} 位，且同时包含大写字母、小写字母、数字和特殊字符`;
}

/**
 * 校验密码强度
 * @param {string} password
 * @param {{ level?: number, accounts?: string[] }} options level 为账号角色层级；accounts 为该账号的登录名/手机号
 * @returns {string|null} 不符合时返回提示文案
 */
function validatePassword(password, { level = 0, accounts = [] } = {}) {
  const pwd = typeof password === 'string' ? password : '';
  const minLength = minLengthFor(level);

  if (pwd.length < minLength || pwd.length > MAX_LENGTH) {
    return describePasswordRule(level);
  }
  if (!/^[\x21-\x7E]+$/.test(pwd)) {
    return '密码只能包含英文字母、数字和英文特殊字符，不能有空格或中文';
  }
  const missing = [];
  if (!/[A-Z]/.test(pwd)) missing.push('大写字母');
  if (!/[a-z]/.test(pwd)) missing.push('小写字母');
  if (!/\d/.test(pwd)) missing.push('数字');
  if (!/[^A-Za-z0-9]/.test(pwd)) missing.push('特殊字符');
  if (missing.length) {
    return `密码还需包含${missing.join('、')}（特殊字符如 !@#$%&*）`;
  }

  const lower = pwd.toLowerCase();
  const leaked = accounts
    .map(a => String(a || '').trim().toLowerCase())
    .some(a => a.length >= 4 && lower.includes(a));
  if (leaked) {
    return '密码不能包含账号或手机号';
  }
  if (KNOWN_DEFAULT_PASSWORDS.some(p => p.toLowerCase() === lower)) {
    return '不能使用历史默认密码';
  }
  return null;
}

// 临时密码字符集：剔除易混淆字符（0/O、1/l/I 等），便于管理员口述/转录给用户
const TEMP_CHAR_SETS = [
  'ABCDEFGHJKMNPQRSTUVWXYZ',
  'abcdefghjkmnpqrstuvwxyz',
  '23456789',
  '!@#$%&*?+='
];

/**
 * 生成符合策略的临时密码：每类字符至少一个，其余随机，最后打乱顺序
 */
function generateTempPassword(length = 14) {
  const all = TEMP_CHAR_SETS.join('');
  const chars = TEMP_CHAR_SETS.map(set => set[randomInt(set.length)]);
  while (chars.length < length) {
    chars.push(all[randomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

module.exports = {
  KNOWN_DEFAULT_PASSWORDS,
  MAX_LENGTH,
  minLengthFor,
  describePasswordRule,
  validatePassword,
  generateTempPassword
};
