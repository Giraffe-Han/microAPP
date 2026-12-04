/**
 * 账号角色与数据范围调整
 * 新旧两套接口（/api/admin/users/:id/role 与 legacy /api/user/role）共用此逻辑，保证校验规则一致
 */
const { readUsersDB, writeUsersDB, readServicesConfig } = require('./storage');
const {
  ROLES,
  PERMISSIONS,
  PERMISSION_IMPLIES,
  canManageUser,
  canAssignRole,
  isCustomizableRole,
  getPermissions,
  toPublicUser
} = require('./permissions');

/**
 * 可分配为数据范围的服务：services_config 中的数字 key（_home/_system 等内部配置不算服务）
 */
async function listServiceOptions() {
  const config = await readServicesConfig();
  return Object.keys(config || {})
    .filter(key => /^\d+$/.test(key))
    .sort((a, b) => Number(a) - Number(b))
    .map(key => ({ id: key, name: config[key]?.name || `服务${key}` }));
}

/**
 * 校验并规整数据范围；返回 { scopes } 或 { error }
 */
async function normalizeServiceScopes(input) {
  const list = Array.isArray(input) ? input : [];
  const scopes = [...new Set(list.map(v => String(v).trim()).filter(Boolean))];
  if (!scopes.length) {
    return { error: '业务管理员至少需要指定一个负责的服务' };
  }
  const valid = new Set((await listServiceOptions()).map(s => s.id));
  const invalid = scopes.filter(s => !valid.has(s));
  if (invalid.length) {
    return { error: `服务不存在：${invalid.join(', ')}` };
  }
  return { scopes };
}

/**
 * 校验并规整自定义权限；返回 { permissions } 或 { error }
 * 自动补齐依赖权限（如处理申请隐含查看申请）
 */
function normalizePermissions(input) {
  if (!Array.isArray(input)) {
    return { error: '权限格式不正确' };
  }
  const list = [...new Set(input.map(v => String(v).trim()).filter(Boolean))];
  const invalid = list.filter(p => !PERMISSIONS[p]);
  if (invalid.length) {
    return { error: `无效的权限：${invalid.join(', ')}` };
  }
  for (const p of [...list]) {
    for (const dep of PERMISSION_IMPLIES[p] || []) {
      if (!list.includes(dep)) list.push(dep);
    }
  }
  if (!list.length) {
    return { error: '后台账号至少需要一项权限，如需取消后台权限请将角色改为普通用户' };
  }
  // 按权限目录顺序保存，便于审计对比
  const order = Object.keys(PERMISSIONS);
  list.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return { permissions: list };
}

function sameSet(a, b) {
  return a.length === b.length && a.every(x => b.includes(x));
}

/**
 * 在用户对象上应用角色、数据范围与自定义权限（仅 service_admin 保存 serviceScopes）
 * permissions：数组 = 自定义；null = 恢复角色默认；undefined = 角色不变时保留原有设置，角色变化时恢复默认
 * requester：操作人，结果账号的有效权限不得超出操作人自己的权限
 * 返回 { user } 或 { error }
 */
async function applyRole(user, role, serviceScopes, permissions, requester) {
  const next = { ...user, role };
  if (role === 'service_admin') {
    const { scopes, error } = await normalizeServiceScopes(serviceScopes);
    if (error) return { error };
    next.serviceScopes = scopes;
  } else {
    delete next.serviceScopes;
  }

  if (!isCustomizableRole(role)) {
    delete next.customPermissions;
  } else if (Array.isArray(permissions)) {
    const { permissions: list, error } = normalizePermissions(permissions);
    if (error) return { error };
    // 与角色默认一致时不单独保存，后续角色默认权限调整可自动生效
    if (sameSet(list, ROLES[role].permissions)) delete next.customPermissions;
    else next.customPermissions = list;
  } else if (permissions === null || role !== user.role) {
    delete next.customPermissions;
  }

  if (requester) {
    const own = getPermissions(requester);
    const exceeded = getPermissions(next).filter(p => !own.includes(p));
    if (exceeded.length) {
      return { error: `不能授予自己没有的权限：${exceeded.map(p => PERMISSIONS[p]).join('、')}`, status: 403 };
    }
  }
  return { user: next };
}

function roleSnapshot(user) {
  return {
    role: user.role,
    serviceScopes: user.serviceScopes || null,
    customPermissions: user.customPermissions || null
  };
}

/**
 * 调整账号角色与权限
 * 规则：不能改自己；只能调整层级低于自己的账号；只能授予层级低于自己的角色；
 *       只能授予自己拥有的权限；root 不能通过接口授予
 * @returns {{ status: number, body: object, before?: object, after?: object }}
 */
async function changeUserRole(requester, targetId, role, serviceScopes, permissions) {
  if (!ROLES[role]) {
    return { status: 400, body: { success: false, message: '无效的角色' } };
  }

  const users = await readUsersDB();
  const index = users.findIndex(u => u.id === targetId);
  if (index === -1) {
    return { status: 404, body: { success: false, message: '用户不存在' } };
  }

  const target = users[index];
  if (target.id === requester.id) {
    return { status: 403, body: { success: false, message: '不能修改自己的角色' } };
  }
  if (!canManageUser(requester, target)) {
    return { status: 403, body: { success: false, message: '只能调整权限级别低于自己的账号' } };
  }
  if (!canAssignRole(requester, role)) {
    return { status: 403, body: { success: false, message: '无权授予该角色' } };
  }

  const { user: updated, error, status } = await applyRole(target, role, serviceScopes, permissions, requester);
  if (error) {
    return { status: status || 400, body: { success: false, message: error } };
  }

  users[index] = updated;
  await writeUsersDB(users);

  return {
    status: 200,
    body: { success: true, message: '角色与权限已更新', data: toPublicUser(updated) },
    before: roleSnapshot(target),
    after: roleSnapshot(updated)
  };
}

module.exports = {
  listServiceOptions,
  normalizeServiceScopes,
  normalizePermissions,
  applyRole,
  roleSnapshot,
  changeUserRole
};
