// OAuth 只回到配置的前端同源业务页面；不从请求 Host 推导可信来源。
const authPaths = new Set(['/login', '/register', '/change-password']);
const secretParams = /^(wechat_auth|user|tokens?|access_?token|refresh_?token|authcode|jyauthcode|code|state|error|redirect|redirecturl|returnurl|next)$/i;
function normalizeAuthRedirect(value, frontendUrl) {
  try {
    if (typeof value !== 'string' || !value || /[\\\u0000-\u001f\u007f]/.test(value) || value.startsWith('//')) return '';
    const base = new URL(frontendUrl);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) return '';
    if (!value.startsWith('/') && !/^https?:\/\//i.test(value)) return '';
    const url = new URL(value, base.origin);
    if (url.origin !== base.origin || url.username || url.password) return '';
    let path = url.pathname;
    for (let i = 0; i < 3; i++) {
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      path = decoded;
    }
    if (!path.startsWith('/') || path.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(path) || authPaths.has(path.replace(/\/$/, '')) || /^\/api(?:\/|$)/.test(path)) return '';
    for (const key of [...url.searchParams.keys()]) if (secretParams.test(key)) url.searchParams.delete(key);
    return url.pathname + url.search;
  } catch { return ''; }
}
function authCallbackUrl(frontendUrl, target, params) {
  const base = new URL(frontendUrl);
  const url = new URL(normalizeAuthRedirect(target, frontendUrl) || '/home', base.origin);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}
module.exports = { normalizeAuthRedirect, authCallbackUrl };
