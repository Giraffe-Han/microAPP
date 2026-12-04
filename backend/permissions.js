/**
 * 角色与权限定义（RBAC）
 *
 * 三个维度：
 * - 角色层级 level：只能管理层级严格低于自己的账号，root 仅能通过服务器命令行创建
 * - 功能权限 permissions：接口按权限点校验，不再手写角色名判断
 * - 数据范围 serviceScopes：业务管理员只能查看/处理指定服务（services_config 的 key）的数据，null 表示全部
 *
 * 角色提供默认权限；root 以外的后台账号可由上级在账号上保存 customPermissions 覆盖默认值，
 * 授予时不能超出操作人自己拥有的权限（见 userRoles.normalizePermissions）。
 *
 * dsl_admin / study_admin 为历史角色，保留原有标识以兼容已有账号与小程序端，
 * 其数据范围由角色默认值提供；新建业务管理员统一使用 service_admin + serviceScopes。
 */

const PERMISSIONS = {
  'dashboard:view': '查看数据概览',
  'application:read': '查看服务申请',
  'application:manage': '处理服务申请',
  'application:export': '导出服务申请',
  'service:config': '修改服务配置',
  'case:manage': '管理案例',
  'review:manage': '审核评价',
  'user:read': '查看用户列表',
  'user:manage': '编辑用户/重置密码/注销账号',
  'role:assign': '分配角色与数据范围',
  'account_request:manage': '处理账号找回/注销申请',
  'system:settings': '修改系统设置',
  'agreement:edit': '编辑用户协议/隐私政策',
  'medical:manage': '医疗配送管理',
  'audit:read': '查看操作日志'
};

const ALL_PERMISSIONS = Object.keys(PERMISSIONS);

// 用户管理页按分组展示权限勾选项
const PERMISSION_GROUPS = [
  { label: '申请与服务', permissions: ['dashboard:view', 'application:read', 'application:manage', 'application:export', 'service:config'] },
  { label: '内容与业务', permissions: ['case:manage', 'review:manage', 'medical:manage', 'agreement:edit', 'system:settings'] },
  { label: '账号与安全', permissions: ['user:read', 'user:manage', 'role:assign', 'account_request:manage', 'audit:read'] }
];

// 依赖关系：拥有左侧权限时自动具备右侧权限（否则页面无法加载列表）
const PERMISSION_IMPLIES = {
  'application:manage': ['application:read'],
  'application:export': ['application:read'],
  'user:manage': ['user:read'],
  'role:assign': ['user:read'],
  'account_request:manage': ['user:read']
};

const SERVICE_ADMIN_PERMISSIONS = [
  'dashboard:view',
  'application:read',
  'application:manage',
  'application:export',
  'service:config'
];

const ROLES = {
  root: {
    label: '超级管理员',
    level: 100,
    permissions: ALL_PERMISSIONS,
    defaultScopes: null
  },
  admin: {
    label: '平台管理员',
    level: 80,
    permissions: ALL_PERMISSIONS,
    defaultScopes: null
  },
  service_admin: {
    label: '业务管理员',
    level: 50,
    permissions: SERVICE_ADMIN_PERMISSIONS,
    defaultScopes: []
  },
  dsl_admin: {
    label: 'DSL管理员',
    level: 50,
    permissions: [...SERVICE_ADMIN_PERMISSIONS, 'medical:manage'],
    defaultScopes: ['13'],
    legacy: true
  },
  study_admin: {
    label: '研学管理员',
    level: 50,
    permissions: [...SERVICE_ADMIN_PERMISSIONS, 'review:manage'],
    defaultScopes: ['9'],
    legacy: true
  },
  user: {
    label: '普通用户',
    level: 0,
    permissions: [],
    defaultScopes: []
  }
};

// root 不允许通过接口分配，只能由 scripts/init-root.js 在服务器上创建
const API_ASSIGNABLE_ROLES = ['admin', 'service_admin', 'dsl_admin', 'study_admin', 'user'];

function getRoleDef(role) {
  return ROLES[role] || ROLES.user;
}

function getRoleLevel(userOrRole) {
  const role = typeof userOrRole === 'string' ? userOrRole : userOrRole?.role;
  return getRoleDef(role).level;
}

// 允许在账号上自定义权限的角色：root 固定拥有全部权限，普通用户没有后台权限
function isCustomizableRole(role) {
  const level = getRoleLevel(role);
  return level > 0 && level < ROLES.root.level;
}

function getPermissions(user) {
  if (!user) return [];
  const def = getRoleDef(user.role);
  if (isCustomizableRole(user.role) && Array.isArray(user.customPermissions)) {
    return user.customPermissions.filter(p => PERMISSIONS[p]);
  }
  return def.permissions;
}

function hasPermission(user, permission) {
  return getPermissions(user).includes(permission);
}

/**
 * 数据范围：null 表示不限；数组表示仅限其中的服务ID
 * 仅 service_admin 读取账号上的 serviceScopes，历史角色使用角色默认范围
 */
function getServiceScopes(user) {
  if (!user) return [];
  const def = getRoleDef(user.role);
  if (def.defaultScopes === null) return null;
  if (user.role === 'service_admin') {
    return Array.isArray(user.serviceScopes) ? user.serviceScopes.map(String) : [];
  }
  return def.defaultScopes;
}

function canAccessService(user, serviceId) {
  const scopes = getServiceScopes(user);
  if (scopes === null) return true;
  return scopes.includes(String(serviceId));
}

function filterByServiceScope(list, user, field = 'serviceId') {
  const scopes = getServiceScopes(user);
  if (scopes === null) return list;
  return list.filter(item => scopes.includes(String(item?.[field])));
}

function canAccessAdmin(user) {
  return getRoleLevel(user) > 0 && getPermissions(user).length > 0;
}

/**
 * 是否可以管理目标账号：仅能管理层级严格低于自己的账号
 */
function canManageUser(requester, target) {
  if (!requester || !target) return false;
  return getRoleLevel(requester) > getRoleLevel(target);
}

/**
 * 是否可以把账号设为某角色：目标角色层级必须严格低于操作人
 */
function canAssignRole(requester, role) {
  if (!API_ASSIGNABLE_ROLES.includes(role)) return false;
  return getRoleLevel(requester) > getRoleLevel(role);
}

function getAssignableRoles(requester) {
  return API_ASSIGNABLE_ROLES
    .filter(role => canAssignRole(requester, role))
    .map(role => ({
      role,
      label: ROLES[role].label,
      level: ROLES[role].level,
      legacy: !!ROLES[role].legacy,
      needsScopes: role === 'service_admin',
      defaultScopes: ROLES[role].defaultScopes,
      customizable: isCustomizableRole(role),
      defaultPermissions: ROLES[role].permissions
    }));
}

/**
 * 权限目录：grantable 表示当前操作人能否把该权限授予他人（只能授予自己拥有的权限）
 */
function getPermissionCatalog(requester) {
  const own = new Set(getPermissions(requester));
  return PERMISSION_GROUPS.map(group => ({
    label: group.label,
    permissions: group.permissions.map(key => ({
      key,
      label: PERMISSIONS[key],
      implies: PERMISSION_IMPLIES[key] || [],
      grantable: own.has(key)
    }))
  }));
}

function sanitizeUser(user) {
  if (!user) return null;
  const { password, passwordHash, refreshToken, refreshTokenExpiresAt, wxSessionKey, ...safe } = user;
  return safe;
}

/**
 * 返回给前端的用户信息：去敏感字段，并附带权限信息供前端渲染菜单
 * 前端仅用于展示，真正的校验始终在服务端
 */
function toPublicUser(user) {
  if (!user) return null;
  const def = getRoleDef(user.role);
  return {
    ...sanitizeUser(user),
    roleLabel: def.label,
    roleLevel: def.level,
    permissions: getPermissions(user),
    permissionsCustomized: isCustomizableRole(user.role) && Array.isArray(user.customPermissions),
    serviceScopes: getServiceScopes(user),
    canAccessAdmin: canAccessAdmin(user)
  };
}

module.exports = {
  PERMISSIONS,
  PERMISSION_GROUPS,
  PERMISSION_IMPLIES,
  ROLES,
  API_ASSIGNABLE_ROLES,
  getRoleDef,
  getRoleLevel,
  isCustomizableRole,
  getPermissions,
  getPermissionCatalog,
  hasPermission,
  getServiceScopes,
  canAccessService,
  filterByServiceScope,
  canAccessAdmin,
  canManageUser,
  canAssignRole,
  getAssignableRoles,
  sanitizeUser,
  toPublicUser
};
