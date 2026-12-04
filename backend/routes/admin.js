/**
 * 管理相关路由
 * 权限统一按权限点校验（见 permissions.js），数据按账号的服务范围过滤
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const { randomUUID } = require('crypto');
const XLSX = require('xlsx');
const { logger } = require('../logger');
const {
  readUsersDB, writeUsersDB,
  readApplicationsDB, writeApplicationsDB,
  readCasesDB,
  readServicesConfig, writeServicesConfig,
  readReviewsDB, writeReviewsDB,
  readAccountRequestsDB, writeAccountRequestsDB,
  readAuditLogsDB
} = require('../storage');
const { authRequired, permissionRequired } = require('../middleware/auth');
const { sanitizeBody, requireFields, validateQuery } = require('../middleware/validation');
const { asyncHandler } = require('../middleware/error');
const {
  ROLES,
  getRoleLevel,
  hasPermission,
  getServiceScopes,
  canAccessService,
  filterByServiceScope,
  canManageUser,
  canAssignRole,
  getAssignableRoles,
  getPermissionCatalog,
  toPublicUser
} = require('../permissions');
const { audit, AUDIT_ACTIONS } = require('../audit');
const { listServiceOptions, applyRole, roleSnapshot, changeUserRole } = require('../userRoles');
const { validatePassword, generateTempPassword } = require('../passwordPolicy');

const router = express.Router();

// 所有管理路由都需要认证
router.use(authRequired);

/**
 * 获取仪表板统计数据
 */
router.get('/stats', permissionRequired('dashboard:view'), asyncHandler(async (req, res) => {
  const [applications, users, cases] = await Promise.all([
    readApplicationsDB(),
    readUsersDB(),
    readCasesDB()
  ]);

  // 根据数据范围过滤
  const filteredApplications = filterByServiceScope(applications, req.user);

  const stats = {
    totalOrders: filteredApplications.length,
    pendingOrders: filteredApplications.filter(app => app.status === '待处理').length,
    processingOrders: filteredApplications.filter(app => app.status === '处理中').length,
    completedOrders: filteredApplications.filter(app => app.status === '已完成').length,
    totalUsers: hasPermission(req.user, 'user:read') ? users.length : 0,
    totalCases: cases.length,
    recentOrders: filteredApplications
      .sort((a, b) => new Date(b.createTime) - new Date(a.createTime))
      .slice(0, 10)
  };

  res.json({
    success: true,
    stats
  });
}));

/**
 * 获取申请列表
 */
router.get('/applications', permissionRequired('application:read'), validateQuery({
  page: { type: 'number', min: 1 },
  limit: { type: 'number', min: 1, max: 100 },
  status: { type: 'string' },
  serviceId: { type: 'string' }
}), asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, status, serviceId } = req.query;

  // 根据数据范围过滤
  let applications = filterByServiceScope(await readApplicationsDB(), req.user);

  // 状态筛选
  if (status) {
    applications = applications.filter(app => app.status === status);
  }

  // 服务ID筛选
  if (serviceId) {
    applications = applications.filter(app => app.serviceId === serviceId);
  }

  // 排序
  applications.sort((a, b) => new Date(b.createTime) - new Date(a.createTime));

  // 分页
  const total = applications.length;
  const start = (page - 1) * limit;
  const paginated = applications.slice(start, start + limit);

  res.json({
    success: true,
    data: paginated,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  });
}));

/**
 * 更新申请状态
 */
router.post('/applications/:id', sanitizeBody, permissionRequired('application:manage'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, remark } = req.body;

  const applications = await readApplicationsDB();
  const appIndex = applications.findIndex(app => app.id === id);

  if (appIndex === -1) {
    return res.status(404).json({
      success: false,
      message: '申请不存在'
    });
  }

  const app = applications[appIndex];

  // 数据范围检查
  if (!canAccessService(req.user, app.serviceId)) {
    return res.status(403).json({
      success: false,
      message: '无权操作此申请'
    });
  }

  applications[appIndex] = {
    ...app,
    status: status || app.status,
    remark: remark !== undefined ? remark : app.remark,
    updateTime: new Date().toISOString()
  };

  await writeApplicationsDB(applications);

  logger.info('Application updated', {
    applicationId: id,
    status,
    adminId: req.user.id
  });
  audit(req, 'application.update', {
    targetType: 'application',
    targetId: id,
    detail: { serviceId: app.serviceId, from: app.status, to: applications[appIndex].status }
  });

  res.json({
    success: true,
    data: applications[appIndex]
  });
}));

/**
 * 导出申请为 Excel
 */
router.get('/applications/export', permissionRequired('application:export'), asyncHandler(async (req, res) => {
  // 根据数据范围过滤
  const applications = filterByServiceScope(await readApplicationsDB(), req.user);

  // 准备导出数据
  const exportData = applications.map(app => ({
    '申请ID': app.id,
    '服务名称': app.serviceName,
    '联系人': app.contactName,
    '联系电话': app.contactPhone,
    '状态': app.status,
    '申请时间': app.createTime,
    '备注': app.remark || ''
  }));

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(exportData);
  XLSX.utils.book_append_sheet(workbook, worksheet, '申请列表');

  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

  res.setHeader('Content-Disposition', `attachment; filename=applications_${Date.now()}.xlsx`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

  logger.info('Applications exported', {
    count: applications.length,
    adminId: req.user.id
  });
  audit(req, 'application.export', { targetType: 'application', detail: { count: applications.length } });

  res.send(buffer);
}));

/**
 * 角色定义、当前账号可分配的角色与权限、可选服务范围（用户管理页使用）
 */
router.get('/roles', permissionRequired('user:read'), asyncHandler(async (req, res) => {
  const roles = Object.entries(ROLES).map(([role, def]) => ({
    role,
    label: def.label,
    level: def.level,
    legacy: !!def.legacy,
    defaultScopes: def.defaultScopes
  }));

  res.json({
    success: true,
    data: {
      roles,
      assignable: getAssignableRoles(req.user),
      permissions: getPermissionCatalog(req.user),
      services: await listServiceOptions()
    }
  });
}));

/**
 * 获取用户列表
 */
router.get('/users', permissionRequired('user:read'), asyncHandler(async (req, res) => {
  const users = await readUsersDB();
  const keyword = String(req.query.keyword || '').trim().toLowerCase();
  const role = String(req.query.role || '').trim();

  // 清理敏感信息，并标注当前账号能否管理该用户（前端据此显示操作按钮）
  const safeUsers = users.map(u => ({
    ...toPublicUser(u),
    manageable: u.id !== req.user.id && canManageUser(req.user, u)
  }));

  // 账号找回场景下按手机号/姓名/用户名检索
  let filtered = keyword
    ? safeUsers.filter(u => [u.phone, u.name, u.username]
      .some(field => String(field || '').toLowerCase().includes(keyword)))
    : safeUsers;

  if (role === 'backend') {
    filtered = filtered.filter(u => u.roleLevel > 0);
  } else if (role && ROLES[role]) {
    filtered = filtered.filter(u => (u.role || 'user') === role);
  }

  // 后台账号排在前面
  filtered.sort((a, b) => (b.roleLevel || 0) - (a.roleLevel || 0));

  res.json({
    success: true,
    data: filtered
  });
}));

/**
 * 新建后台账号（root/平台管理员使用）
 * 账号为登录名（手机号或用户名），密码由系统生成并仅在本次响应中返回一次，首次登录须修改
 */
router.post('/users', sanitizeBody, requireFields('account', 'role'), permissionRequired('role:assign'), asyncHandler(async (req, res) => {
  const account = String(req.body.account || '').trim();
  const name = String(req.body.name || '').trim();
  const { role, serviceScopes, permissions } = req.body;

  if (!/^[A-Za-z0-9_@.\-]{4,32}$/.test(account)) {
    return res.status(400).json({ success: false, message: '登录账号需为4-32位字母、数字或 _ @ . -' });
  }
  if (!ROLES[role] || role === 'user') {
    return res.status(400).json({ success: false, message: '请选择后台角色' });
  }
  if (!canAssignRole(req.user, role)) {
    return res.status(403).json({ success: false, message: '无权创建该角色的账号' });
  }

  const users = await readUsersDB();
  if (users.some(u => u.phone === account || u.username === account)) {
    return res.status(400).json({ success: false, message: '该账号已存在，可在列表中直接调整其角色' });
  }

  const tempPassword = generateTempPassword();
  const base = {
    id: randomUUID(),
    // 手机号格式的账号同时写入 phone，便于用户用手机号登录
    phone: /^1[3-9]\d{9}$/.test(account) ? account : '',
    username: account,
    password: '',
    passwordHash: await bcrypt.hash(tempPassword, 10),
    name: name || account,
    role: 'user',
    avatar: '',
    mustChangePassword: true,
    createdBy: req.user.id,
    createTime: new Date().toISOString()
  };

  const { user: created, error, status } = await applyRole(base, role, serviceScopes, permissions, req.user);
  if (error) {
    return res.status(status || 400).json({ success: false, message: error });
  }

  users.push(created);
  await writeUsersDB(users);

  logger.info('Backend account created', { userId: created.id, role, adminId: req.user.id });
  audit(req, 'user.create', {
    targetType: 'user',
    targetId: created.id,
    detail: { account, ...roleSnapshot(created) }
  });

  res.json({
    success: true,
    message: '账号已创建，请将临时密码告知使用人，首次登录须修改密码',
    data: toPublicUser(created),
    // 明文密码不落库、不写日志，仅此处返回一次
    password: tempPassword
  });
}));

/**
 * 更新用户角色、数据范围与自定义权限
 */
router.post('/users/:id/role', sanitizeBody, requireFields('role'), permissionRequired('role:assign'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { role, serviceScopes, permissions } = req.body;

  const result = await changeUserRole(req.user, id, role, serviceScopes, permissions);
  if (result.status === 200) {
    logger.info('User role updated', {
      userId: id,
      oldRole: result.before.role,
      newRole: result.after.role,
      adminId: req.user.id
    });
    audit(req, 'user.role', { targetType: 'user', targetId: id, detail: { before: result.before, after: result.after } });
  }
  res.status(result.status).json(result.body);
}));

/**
 * 判断是否可以操作目标账号：只能操作权限级别低于自己的账号
 */
function assertOperable(target, requester) {
  if (canManageUser(requester, target)) return null;
  return '只能操作权限级别低于自己的账号';
}

/**
 * 更新用户信息（账号找回：管理员协助修正手机号、姓名、用户名）
 */
router.put('/users/:id', sanitizeBody, permissionRequired('user:manage'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { name, phone, username, avatar } = req.body;

  const users = await readUsersDB();
  const userIndex = users.findIndex(u => u.id === id);

  if (userIndex === -1) {
    return res.status(404).json({
      success: false,
      message: '用户不存在'
    });
  }

  const target = users[userIndex];

  const forbidden = target.id === req.user.id ? null : assertOperable(target, req.user);
  if (forbidden) {
    return res.status(403).json({ success: false, message: forbidden });
  }

  const updates = {};

  if (phone !== undefined) {
    const nextPhone = String(phone).trim();
    if (nextPhone && !/^1[3-9]\d{9}$/.test(nextPhone)) {
      return res.status(400).json({ success: false, message: '手机号格式不正确' });
    }
    if (nextPhone && users.some(u => u.id !== id && (u.phone === nextPhone || u.username === nextPhone))) {
      return res.status(400).json({ success: false, message: '该手机号已被其他账号使用' });
    }
    updates.phone = nextPhone;
  }

  if (username !== undefined) {
    const nextUsername = String(username).trim();
    if (nextUsername && users.some(u => u.id !== id && (u.username === nextUsername || u.phone === nextUsername))) {
      return res.status(400).json({ success: false, message: '该用户名已被其他账号使用' });
    }
    updates.username = nextUsername;
  }

  if (name !== undefined) updates.name = String(name).trim();
  if (avatar !== undefined) updates.avatar = avatar;

  users[userIndex] = { ...target, ...updates };
  await writeUsersDB(users);

  logger.info('Admin updated user profile', {
    userId: id,
    fields: Object.keys(updates),
    adminId: req.user.id
  });
  audit(req, 'user.update', { targetType: 'user', targetId: id, detail: { fields: Object.keys(updates) } });

  res.json({
    success: true,
    message: '用户信息已更新',
    data: toPublicUser(users[userIndex])
  });
}));

/**
 * 重置用户密码（账号找回核心操作）
 * 不传 password 时生成临时密码，明文仅在本次响应中返回一次
 */
router.post('/users/:id/reset-password', sanitizeBody, permissionRequired('user:manage'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { password } = req.body;

  const users = await readUsersDB();
  const userIndex = users.findIndex(u => u.id === id);

  if (userIndex === -1) {
    return res.status(404).json({
      success: false,
      message: '用户不存在'
    });
  }

  const target = users[userIndex];

  if (target.id === req.user.id) {
    return res.status(403).json({ success: false, message: '请通过“修改密码”修改自己的密码' });
  }
  const forbidden = assertOperable(target, req.user);
  if (forbidden) {
    return res.status(403).json({ success: false, message: forbidden });
  }

  const isCustom = password !== undefined && String(password).trim() !== '';
  const newPassword = isCustom ? String(password) : generateTempPassword();

  if (isCustom) {
    const invalid = validatePassword(newPassword, {
      level: getRoleLevel(target),
      accounts: [target.phone, target.username]
    });
    if (invalid) {
      return res.status(400).json({ success: false, message: invalid });
    }
  }

  users[userIndex] = {
    ...target,
    password: '',
    passwordHash: await bcrypt.hash(newPassword, 10),
    // 重置后强制目标账号在各端重新登录
    refreshToken: '',
    refreshTokenExpiresAt: null,
    passwordResetAt: new Date().toISOString(),
    passwordResetBy: req.user.id,
    // 强制用户下次登录后设置自己的新密码
    mustChangePassword: true
  };
  delete users[userIndex].passwordLockedReason;
  delete users[userIndex].mustChangePasswordReason;

  await writeUsersDB(users);

  logger.info('Admin reset user password', {
    userId: id,
    custom: isCustom,
    adminId: req.user.id
  });
  audit(req, 'user.reset_password', { targetType: 'user', targetId: id, detail: { custom: isCustom } });

  res.json({
    success: true,
    message: '密码已重置，用户需重新登录并设置自己的新密码',
    // 明文密码不落库、不写日志，仅此处返回一次
    password: newPassword
  });
}));

/**
 * 注销用户账号（后台人工注销）
 * 一期采用人工核实后由管理员执行：删除账号登录凭证与个人资料。
 * 只能注销权限级别低于自己的账号，root 账号因此不会被接口注销。
 */
router.delete('/users/:id', sanitizeBody, permissionRequired('user:manage'), asyncHandler(async (req, res) => {
  const { id } = req.params;

  const users = await readUsersDB();
  const userIndex = users.findIndex(u => u.id === id);

  if (userIndex === -1) {
    return res.status(404).json({
      success: false,
      message: '用户不存在'
    });
  }

  const target = users[userIndex];

  // 不允许注销自己，防止误操作导致当前管理员失联
  if (target.id === req.user.id) {
    return res.status(403).json({
      success: false,
      message: '不可注销当前登录的管理员账号'
    });
  }

  const forbidden = assertOperable(target, req.user);
  if (forbidden) {
    return res.status(403).json({ success: false, message: forbidden });
  }

  const cancelled = {
    phone: target.phone || '',
    username: target.username || '',
    name: target.name || '',
    role: target.role || 'user'
  };

  users.splice(userIndex, 1);
  await writeUsersDB(users);

  logger.info('Admin cancelled user account', {
    userId: id,
    adminId: req.user.id,
    cancelled
  });
  audit(req, 'user.cancel', { targetType: 'user', targetId: id, detail: cancelled });

  res.json({
    success: true,
    message: '账号已注销，该用户的登录凭证与个人资料已删除'
  });
}));

/**
 * 获取服务配置（业务管理员只返回其负责的服务）
 */
router.get('/services/config', permissionRequired('service:config'), asyncHandler(async (req, res) => {
  const config = await readServicesConfig();
  const scopes = getServiceScopes(req.user);

  if (scopes === null) {
    return res.json({ success: true, data: config });
  }

  const data = {};
  for (const key of scopes) {
    if (config[key]) data[key] = config[key];
  }
  res.json({ success: true, data });
}));

/**
 * 更新服务配置（业务管理员只能合并其负责的服务）
 */
router.post('/services/config', sanitizeBody, permissionRequired('service:config'), asyncHandler(async (req, res) => {
  const servicesConfig = await readServicesConfig();
  const newConfig = req.body || {};
  const scopes = getServiceScopes(req.user);

  let changed;
  if (scopes === null) {
    Object.assign(servicesConfig, newConfig);
    changed = Object.keys(newConfig);
  } else {
    changed = Object.keys(newConfig).filter(key => scopes.includes(key) && newConfig[key] && typeof newConfig[key] === 'object');
    if (!changed.length) {
      return res.status(403).json({
        success: false,
        message: '无权修改此服务配置'
      });
    }
    for (const key of changed) {
      servicesConfig[key] = { ...servicesConfig[key], ...newConfig[key] };
    }
  }

  await writeServicesConfig(servicesConfig);

  logger.info('Services config updated', {
    adminId: req.user.id,
    keys: changed
  });
  audit(req, 'service.config', { targetType: 'service', targetId: changed.join(','), detail: { keys: changed } });

  res.json({
    success: true,
    message: '配置更新成功'
  });
}));

/**
 * 获取研学展示数据
 */
router.get('/study/showcase', asyncHandler(async (req, res) => {
  const config = await readServicesConfig();
  const showcase = config['9']?.studyShowcase || [];

  res.json({
    success: true,
    data: showcase
  });
}));

/**
 * 更新研学展示数据
 */
router.post('/study/showcase', sanitizeBody, permissionRequired('service:config'), asyncHandler(async (req, res) => {
  const { showcase } = req.body;

  if (!canAccessService(req.user, '9')) {
    return res.status(403).json({ success: false, message: '无权修改研学服务配置' });
  }

  if (!Array.isArray(showcase)) {
    return res.status(400).json({
      success: false,
      message: '展示数据必须是数组'
    });
  }

  const servicesConfig = await readServicesConfig();

  if (!servicesConfig['9']) {
    servicesConfig['9'] = {};
  }

  servicesConfig['9'].studyShowcase = showcase;

  await writeServicesConfig(servicesConfig);

  logger.info('Study showcase updated', {
    count: showcase.length,
    adminId: req.user.id
  });
  audit(req, 'service.config', { targetType: 'service', targetId: '9', detail: { field: 'studyShowcase', count: showcase.length } });

  res.json({
    success: true,
    message: '研学展示更新成功'
  });
}));

/**
 * 获取所有评价（管理员）
 */
router.get('/reviews', permissionRequired('review:manage'), asyncHandler(async (req, res) => {
  const { section, status, page = 1, limit = 20 } = req.query;

  let reviews = await readReviewsDB();

  if (section) {
    reviews = reviews.filter(r => r.section === section);
  }
  if (status) {
    reviews = reviews.filter(r => r.status === status);
  }

  reviews.sort((a, b) => new Date(b.createTime) - new Date(a.createTime));

  const total = reviews.length;
  const start = (parseInt(page) - 1) * parseInt(limit);
  const paginated = reviews.slice(start, start + parseInt(limit));

  res.json({
    success: true,
    data: paginated,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / parseInt(limit))
    }
  });
}));

/**
 * 审核评价（通过/拒绝）
 */
router.post('/reviews/:id', sanitizeBody, permissionRequired('review:manage'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  if (!status || !['approved', 'rejected'].includes(status)) {
    return res.status(400).json({
      success: false,
      message: '状态必须为 approved 或 rejected'
    });
  }

  const reviews = await readReviewsDB();
  const index = reviews.findIndex(r => r.id === id);

  if (index === -1) {
    return res.status(404).json({
      success: false,
      message: '评价不存在'
    });
  }

  reviews[index] = {
    ...reviews[index],
    status,
    reviewTime: new Date().toISOString()
  };

  await writeReviewsDB(reviews);

  logger.info('Review updated', {
    reviewId: id,
    status,
    adminId: req.user.id
  });
  audit(req, 'review.moderate', { targetType: 'review', targetId: id, detail: { status } });

  res.json({
    success: true,
    data: reviews[index]
  });
}));

/**
 * 删除评价
 */
router.delete('/reviews/:id', permissionRequired('review:manage'), asyncHandler(async (req, res) => {
  const { id } = req.params;

  const reviews = await readReviewsDB();
  const index = reviews.findIndex(r => r.id === id);

  if (index === -1) {
    return res.status(404).json({
      success: false,
      message: '评价不存在'
    });
  }

  reviews.splice(index, 1);
  await writeReviewsDB(reviews);

  logger.info('Review deleted', {
    reviewId: id,
    adminId: req.user.id
  });
  audit(req, 'review.moderate', { targetType: 'review', targetId: id, detail: { op: 'delete' } });

  res.json({
    success: true,
    message: '评价已删除'
  });
}));

/**
 * 账号找回 / 注销 申请管理（后台人工处理）
 * 前端仅提交申请，管理员在此查看并标记处理结果（核实后配合用户管理的重置密码 / 注销操作）。
 */
const ACCOUNT_REQUEST_TYPES = { recovery: '账号找回', cancellation: '账号注销' };
const ACCOUNT_REQUEST_STATUS = ['pending', 'processed', 'rejected'];

// 列表（可按 type / status 过滤，最新在前）
router.get('/account-requests', permissionRequired('account_request:manage'), asyncHandler(async (req, res) => {
  const { type, status } = req.query;
  let list = await readAccountRequestsDB();
  if (type && ACCOUNT_REQUEST_TYPES[type]) list = list.filter(r => r.type === type);
  if (status && ACCOUNT_REQUEST_STATUS.includes(status)) list = list.filter(r => r.status === status);
  list = list.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ success: true, data: list });
}));

// 更新处理状态 / 备注
router.put('/account-requests/:id', sanitizeBody, permissionRequired('account_request:manage'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, remark } = req.body || {};
  if (status && !ACCOUNT_REQUEST_STATUS.includes(status)) {
    return res.status(400).json({ success: false, message: '状态不正确' });
  }
  const requests = await readAccountRequestsDB();
  const idx = requests.findIndex(r => r.id === id);
  if (idx === -1) {
    return res.status(404).json({ success: false, message: '申请不存在' });
  }
  const target = requests[idx];
  const nextStatus = status || target.status;
  requests[idx] = {
    ...target,
    status: nextStatus,
    remark: remark !== undefined ? String(remark) : target.remark,
    handledAt: nextStatus === 'pending' ? null : new Date().toISOString(),
    handledBy: nextStatus === 'pending' ? null : req.user.id
  };
  await writeAccountRequestsDB(requests);

  logger.info('Account request updated', { id, status: nextStatus, adminId: req.user.id });
  audit(req, 'account_request.handle', { targetType: 'account_request', targetId: id, detail: { type: target.type, status: nextStatus } });
  res.json({ success: true, message: '已更新', data: requests[idx] });
}));

/**
 * 操作日志（最新在前，可按操作类型 / 操作人 / 关键词过滤）
 */
router.get('/audit-logs', permissionRequired('audit:read'), asyncHandler(async (req, res) => {
  const { action, actorId, keyword } = req.query;
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));

  let logs = await readAuditLogsDB();
  logs = Array.isArray(logs) ? logs.slice().reverse() : [];

  if (action) logs = logs.filter(l => l.action === action);
  if (actorId) logs = logs.filter(l => l.actorId === actorId);
  if (keyword) {
    const kw = String(keyword).toLowerCase();
    logs = logs.filter(l => [l.actorName, l.targetId, l.ip, JSON.stringify(l.detail || {})]
      .some(field => String(field || '').toLowerCase().includes(kw)));
  }

  const total = logs.length;
  const data = logs.slice((page - 1) * limit, page * limit)
    .map(l => ({ ...l, actionLabel: AUDIT_ACTIONS[l.action] || l.action }));

  res.json({
    success: true,
    data,
    actions: AUDIT_ACTIONS,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  });
}));

module.exports = router;
