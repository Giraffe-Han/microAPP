/**
 * 密码规则（与后端 backend/passwordPolicy.js 保持一致，最终以后端校验为准）
 * 普通用户 8 位起，后台账号 10 位起，root 12 位起；需同时包含大写字母、小写字母、数字和特殊字符
 */
const MAX_LENGTH = 64

export function minPasswordLength(level = 0) {
  if (level >= 100) return 12
  if (level > 0) return 10
  return 8
}

export function passwordHint(level = 0) {
  return `${minPasswordLength(level)}-${MAX_LENGTH} 位，需包含大写字母、小写字母、数字和特殊字符`
}

/**
 * @returns {string} 不符合规则时返回提示文案，符合时返回空字符串
 */
export function checkPassword(password, { level = 0, accounts = [] } = {}) {
  const pwd = typeof password === 'string' ? password : ''
  if (pwd.length < minPasswordLength(level) || pwd.length > MAX_LENGTH) {
    return `密码需为 ${passwordHint(level)}`
  }
  if (!/^[\x21-\x7E]+$/.test(pwd)) {
    return '密码只能包含英文字母、数字和英文特殊字符，不能有空格或中文'
  }
  const missing = []
  if (!/[A-Z]/.test(pwd)) missing.push('大写字母')
  if (!/[a-z]/.test(pwd)) missing.push('小写字母')
  if (!/\d/.test(pwd)) missing.push('数字')
  if (!/[^A-Za-z0-9]/.test(pwd)) missing.push('特殊字符')
  if (missing.length) {
    return `密码还需包含${missing.join('、')}（特殊字符如 !@#$%&*）`
  }
  const lower = pwd.toLowerCase()
  const leaked = accounts
    .map(a => String(a || '').trim().toLowerCase())
    .some(a => a.length >= 4 && lower.includes(a))
  if (leaked) return '密码不能包含账号或手机号'
  return ''
}
