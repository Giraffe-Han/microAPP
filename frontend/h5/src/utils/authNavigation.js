// 登录返回目标只接受站内业务页面，不保存授权参数或令牌。
export const RETURN_KEY = 'authReturnTarget'
const TTL = 30 * 60 * 1000
const authPaths = new Set(['/login', '/register', '/change-password'])
const secretParams = /^(wechat_auth|user|tokens?|access_?token|refresh_?token|authcode|jyauthcode|code|state|error|redirect|redirecturl|returnurl|next)$/i

export function safeReturnTarget(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return ''
  try {
    const url = new URL(value, 'https://local.invalid')
    let path = url.pathname
    for (let i = 0; i < 3; i++) {
      const decoded = decodeURIComponent(path)
      if (decoded === path) break
      path = decoded
    }
    if (!path.startsWith('/') || path.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(path) || authPaths.has(path.replace(/\/$/, '')) || /^\/api(?:\/|$)/.test(path)) return ''
    for (const key of [...url.searchParams.keys()]) if (secretParams.test(key)) url.searchParams.delete(key)
    return url.pathname + url.search
  } catch { return '' }
}

function session() {
  try { return globalThis.sessionStorage } catch { return null }
}
export function clearReturnTarget() {
  try { session()?.removeItem(RETURN_KEY) } catch { /* 存储禁用时仍可使用 query */ }
}
export function rememberReturnTarget(value) {
  const target = safeReturnTarget(value)
  if (target) {
    try { session()?.setItem(RETURN_KEY, JSON.stringify({ target, expiresAt: Date.now() + TTL })) } catch { /* 无持久化也可登录 */ }
  }
  return target
}
export function getReturnTarget(query = {}) {
  if (Object.prototype.hasOwnProperty.call(query, 'redirect')) return safeReturnTarget(query.redirect)
  try {
    const saved = JSON.parse(session()?.getItem(RETURN_KEY) || 'null')
    if (saved && Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now()) return safeReturnTarget(saved.target)
  } catch { /* 无有效记录 */ }
  clearReturnTarget()
  return ''
}
export function loginLocation(value) {
  const target = rememberReturnTarget(value)
  return { path: '/login', query: target ? { redirect: target } : {}, replace: true }
}
export function authPageLocation(path, query = {}) {
  const target = getReturnTarget(query)
  if (target) rememberReturnTarget(target)
  return { path, query: target ? { redirect: target } : {} }
}
export function afterLoginLocation(query, user, fallback = '/home') {
  const target = getReturnTarget(query) || safeReturnTarget(fallback) || '/home'
  if (user?.mustChangePassword) {
    rememberReturnTarget(target)
    return { path: '/change-password', query: { forced: '1', redirect: target }, replace: true }
  }
  clearReturnTarget()
  return target
}
export function redirectExpiredLogin() {
  const location = globalThis.window?.location
  if (!location || !/^\/(medical|admin)(\/|$)/.test(location.pathname)) return
  const dest = loginLocation(location.pathname + location.search)
  location.replace('/login' + (dest.query.redirect ? '?redirect=' + encodeURIComponent(dest.query.redirect) : ''))
}
