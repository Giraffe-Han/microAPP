/**
 * 权限判断：基于 /api/auth/me 返回的 permissions / serviceScopes 渲染界面
 * 仅用于展示控制，真正的校验在服务端
 */

export function hasPermission(user, permission) {
  return !!user && Array.isArray(user.permissions) && user.permissions.includes(permission)
}

// serviceScopes 为 null 表示不限服务
export function canAccessService(user, serviceId) {
  if (!user || !Array.isArray(user.permissions)) return false
  if (user.serviceScopes === null) return true
  return Array.isArray(user.serviceScopes) && user.serviceScopes.includes(String(serviceId))
}

export function canAccessAdmin(user) {
  if (!user) return false
  if (typeof user.canAccessAdmin === 'boolean') return user.canAccessAdmin
  return Array.isArray(user.permissions) && user.permissions.length > 0
}
