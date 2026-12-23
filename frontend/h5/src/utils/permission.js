/**
 * 前端权限判断：基于 /api/auth/me 返回的 permissions / serviceScopes 渲染界面
 * 仅用于展示控制，真正的校验在服务端
 */

export function getStoredUser() {
  try {
    const str = localStorage.getItem('user')
    return str ? JSON.parse(str) : null
  } catch (e) {
    return null
  }
}

// 旧版本登录时缓存的 user 不含 permissions，需要先从服务端刷新
export function hasPermissionInfo(user) {
  return !!user && Array.isArray(user.permissions)
}

export function hasPermission(user, permission) {
  return hasPermissionInfo(user) && user.permissions.includes(permission)
}

// serviceScopes 为 null 表示不限服务
export function canAccessService(user, serviceId) {
  if (!hasPermissionInfo(user)) return false
  if (user.serviceScopes === null) return true
  return Array.isArray(user.serviceScopes) && user.serviceScopes.includes(String(serviceId))
}

export function hasFullScope(user) {
  return hasPermissionInfo(user) && user.serviceScopes === null
}

export function canAccessAdmin(user) {
  if (!user) return false
  if (typeof user.canAccessAdmin === 'boolean') return user.canAccessAdmin
  return hasPermissionInfo(user) && user.permissions.length > 0
}

export function isRoot(user) {
  return !!user && user.role === 'root'
}

// 赛事（DSL）服务ID
export const COMPETITION_SERVICE_ID = '13'

export const ADMIN_MENUS = [
  { path: '/admin/dashboard', label: '数据概览', icon: '◻', visible: u => hasPermission(u, 'dashboard:view') },
  {
    path: '/admin/orders',
    label: '订单管理',
    icon: '◎',
    // 只负责赛事的管理员在赛事管理中处理报名，不显示通用订单
    visible: u => hasPermission(u, 'application:read') &&
      (hasFullScope(u) || (u.serviceScopes || []).some(id => id !== COMPETITION_SERVICE_ID))
  },
  { path: '/admin/cases', label: '案例管理', icon: '◈', visible: u => hasPermission(u, 'case:manage') },
  { path: '/admin/users', label: '用户与权限', icon: '◉', visible: u => hasPermission(u, 'user:read') },
  { path: '/admin/account-requests', label: '账号申请', icon: '▤', visible: u => hasPermission(u, 'account_request:manage') },
  {
    path: '/admin/competition',
    label: '赛事管理',
    icon: '◆',
    visible: u => hasPermission(u, 'application:read') && canAccessService(u, COMPETITION_SERVICE_ID)
  },
  { path: '/admin/config', label: '服务配置', icon: '◇', visible: u => hasPermission(u, 'service:config') },
  { path: '/admin/settings', label: '系统设置', icon: '⚙', visible: u => hasPermission(u, 'system:settings') },
  { path: '/admin/reviews', label: '评价管理', icon: '★', visible: u => hasPermission(u, 'review:manage') },
  { path: '/admin/audit-logs', label: '操作日志', icon: '☰', visible: u => hasPermission(u, 'audit:read') },
  { path: '/admin/medical/orders', label: '配送订单管理', icon: '✚', group: '医疗配送', visible: u => hasPermission(u, 'medical:manage') },
  { path: '/admin/medical/certifications', label: '认证审核', icon: '✔', group: '医疗配送', visible: u => hasPermission(u, 'medical:manage') },
  { path: '/admin/medical/pads', label: '起降场管理', icon: '▣', group: '医疗配送', visible: u => hasPermission(u, 'medical:manage') }
]

export function getVisibleMenus(user) {
  return ADMIN_MENUS.filter(m => m.visible(user))
}

export function canAccessAdminPath(user, path) {
  const menu = ADMIN_MENUS.find(m => m.path === path)
  // 未登记在菜单中的后台页面只要求具备后台权限，接口层仍会校验
  return menu ? menu.visible(user) : canAccessAdmin(user)
}

export function firstAdminPath(user) {
  return getVisibleMenus(user)[0]?.path || null
}
