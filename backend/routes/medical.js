/**
 * 医疗配送模块路由
 * 包含：起降场管理、寄件人认证、常用联系人、配送订单、评价
 */
const express = require('express');
const { randomUUID } = require('crypto');
const { logger } = require('../logger');
const {
  readMedicalOrdersDB, mutateMedicalOrdersDB,
  readMedicalCertificationsDB, writeMedicalCertificationsDB,
  readMedicalPadsDB, writeMedicalPadsDB,
  readMedicalContactsDB, writeMedicalContactsDB,
  readMedicalRatingsDB, writeMedicalRatingsDB,
  readMedicalSmsLogsDB, writeMedicalSmsLogsDB
} = require('../storage');
const { authRequired, permissionRequired } = require('../middleware/auth');
const { hasPermission } = require('../permissions');
const { asyncHandler } = require('../middleware/error');
const { config } = require('../config');
const { createLogisticsService, prepareLogistics, publicOrder, normalizeOrder, businessError } = require('../medicalLogistics');
const logisticsService = createLogisticsService({
  options: config.logistics, readOrders: readMedicalOrdersDB,
  mutateOrders: mutateMedicalOrdersDB, http: require('axios'), log: logger,
  onTransition: notifyOrderStatus, isPaused: () => require('../runtimePaths').isMaintenance()
});

function findOrder(orders, id) {
  const order = orders.find(o => o.id === id);
  if (!order) throw businessError('订单不存在', 404);
  return normalizeOrder(order);
}

function mutateOrder(id, change) {
  return mutateMedicalOrdersDB(orders => {
    const order = findOrder(orders, id);
    change(order);
    return order;
  });
}

function requireManualDelivery(order) {
  if (order.logistics) throw businessError('该订单由物流平台同步配送进度，请联系配送联系人');
}

function orderView(order) { return publicOrder(order, config.logistics); }

const router = express.Router();
const medicalManage = permissionRequired('medical:manage');

// ==================== 工具函数 ====================

/**
 * 生成订单号: DK + 年月日 + 4位自增序号
 */
function generateOrderNo(orders) {
  const dateStr = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = 'DK' + dateStr;
  const seq = orders.reduce((max, order) => {
    const number = order.order_no || '';
    return number.startsWith(prefix) ? Math.max(max, Number(number.slice(prefix.length)) || 0) : max;
  }, 0) + 1;
  return prefix + String(seq).padStart(4, '0');
}

/**
 * 预估时间计算
 */
function calculateEstimate(distanceKm, urgency) {
  // 预估时间(分钟)
  const responseTime = { normal: 30, urgent: 15, critical: 5 };
  const prepTime = { normal: 20, urgent: 10, critical: 5 };
  const flySpeed = 60; // km/h
  const flyTime = (distanceKm / flySpeed) * 60;
  const totalMinutes = (responseTime[urgency] || 30) + (prepTime[urgency] || 20) + flyTime;

  return {
    estimatedMinutes: Math.round(totalMinutes)
  };
}

/**
 * 短信通知 - 一期日志模拟
 */
async function sendSmsNotification(phone, templateKey, params, orderId) {
  const templates = {
    order_created: `【低空综合服务平台】您的医疗配送订单 ${params.orderNo || ''} 已提交，等待配送。`,
    order_accepted: `【低空综合服务平台】您的医疗配送订单 ${params.orderNo || ''} 已被接单，正在安排配送。`,
    order_delivering: `【低空综合服务平台】您的医疗配送订单 ${params.orderNo || ''} 正在配送中。`,
    order_delivered: `【低空综合服务平台】您的医疗配送订单 ${params.orderNo || ''} 已送达 ${params.padName || ''}，请尽快前往取货。`,
    order_completed: `【低空综合服务平台】您的医疗配送订单 ${params.orderNo || ''} 已完成。`,
    order_cancelled: `【低空综合服务平台】您的医疗配送订单 ${params.orderNo || ''} 已取消。`,
    order_exception: `【低空综合服务平台】您的医疗配送订单 ${params.orderNo || ''} 出现异常，请关注后续处理。`,
    certification_result: `【低空综合服务平台】您的寄件人认证申请已${params.result || '处理'}。`
  };

  const content = templates[templateKey] || `【低空综合服务平台】通知: ${templateKey}`;

  // 一期: 日志模拟发送
  logger.info('[SMS模拟]', { phone, templateKey, content });

  // 记录发送日志
  const logs = await readMedicalSmsLogsDB();
  logs.push({
    id: randomUUID(),
    order_id: orderId || null,
    phone,
    template_key: templateKey,
    content,
    status: 'simulated',
    provider_msg: '一期日志模拟',
    created_at: new Date().toISOString()
  });
  await writeMedicalSmsLogsDB(logs);
}

// 状态已持久化后再通知；模拟通知失败不能把成功操作返回为失败。
async function notifyOrderStatus(order, phones = [order.sender.phone, order.receiver.phone]) {
  const template = { pending: 'order_created', delivering: 'order_delivering', completed: 'order_completed', cancelled: 'order_cancelled' }[order.status];
  if (!template) return;
  try {
    for (const phone of phones) {
      await sendSmsNotification(phone, template, { orderNo: order.order_no, padName: order.route.arrival_name }, order.id);
    }
  } catch { logger.warn('医疗订单模拟通知未完成', { orderId: order.id }); }
}

// ==================== 起降场管理 ====================

// 获取已启用起降场列表（C端，无需认证）
router.get('/pads', asyncHandler(async (req, res) => {
  const pads = await readMedicalPadsDB();
  const enabledPads = pads.filter(p => p.enabled && !p.deleted);
  res.json({ success: true, data: enabledPads });
}));

// 下单专用站点来源与后台本地起降场分离；关闭物流时保持原人工流程。
router.get('/delivery/sites', authRequired, asyncHandler(async (req, res) => {
  if (config.logistics.enabled) {
    return res.json({ success: true, data: { mode: 'platform', sites: await logisticsService.listSites() } });
  }
  const pads = await readMedicalPadsDB();
  res.json({ success: true, data: { mode: 'local', sites: pads.filter(p => p.enabled && !p.deleted) } });
}));

router.get('/delivery/ends', authRequired, asyncHandler(async (req, res) => {
  const data = await logisticsService.getRouteEnds(req.query.start_site_no);
  res.json({ success: true, data });
}));

// 获取全部起降场（管理端）
router.get('/pads/all', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const pads = await readMedicalPadsDB();
  const activePads = pads.filter(p => !p.deleted);
  res.json({ success: true, data: activePads });
}));

// 新增起降场
router.post('/pads', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const { name, address, latitude, longitude, contact_name, contact_phone, operating_hours, max_weight } = req.body;

  if (!name || !latitude || !longitude) {
    return res.status(400).json({ success: false, message: '名称和坐标为必填项' });
  }

  const pads = await readMedicalPadsDB();
  const newPad = {
    id: randomUUID(),
    name,
    address: address || '',
    latitude: parseFloat(latitude),
    longitude: parseFloat(longitude),
    contact_name: contact_name || '',
    contact_phone: contact_phone || '',
    operating_hours: operating_hours || '08:00-20:00',
    max_weight: parseFloat(max_weight) || 5.0,
    enabled: true,
    deleted: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  pads.push(newPad);
  await writeMedicalPadsDB(pads);

  logger.info('起降场已创建', { padId: newPad.id, name });
  res.json({ success: true, data: newPad });
}));

// 编辑起降场
router.put('/pads/:id', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const pads = await readMedicalPadsDB();
  const index = pads.findIndex(p => p.id === id && !p.deleted);

  if (index === -1) {
    return res.status(404).json({ success: false, message: '起降场不存在' });
  }

  const allowedFields = ['name', 'address', 'latitude', 'longitude', 'contact_name', 'contact_phone', 'operating_hours', 'max_weight', 'enabled'];
  for (const field of allowedFields) {
    if (req.body[field] !== undefined) {
      if (['latitude', 'longitude', 'max_weight'].includes(field)) {
        pads[index][field] = parseFloat(req.body[field]);
      } else if (field === 'enabled') {
        pads[index][field] = Boolean(req.body[field]);
      } else {
        pads[index][field] = req.body[field];
      }
    }
  }
  pads[index].updated_at = new Date().toISOString();

  await writeMedicalPadsDB(pads);
  res.json({ success: true, data: pads[index] });
}));

// 删除起降场（软删除）
router.delete('/pads/:id', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const pads = await readMedicalPadsDB();
  const index = pads.findIndex(p => p.id === id && !p.deleted);

  if (index === -1) {
    return res.status(404).json({ success: false, message: '起降场不存在' });
  }

  // 检查是否有关联订单
  const orders = await readMedicalOrdersDB();
  const hasOrders = orders.some(o =>
    (o.route.departure_pad_id === id || o.route.arrival_pad_id === id) &&
    !['cancelled', 'completed'].includes(o.status)
  );

  if (hasOrders) {
    return res.status(400).json({ success: false, message: '该起降场有进行中的订单，无法删除' });
  }

  pads[index].deleted = true;
  pads[index].updated_at = new Date().toISOString();
  await writeMedicalPadsDB(pads);

  res.json({ success: true, message: '删除成功' });
}));

// ==================== 寄件人认证 ====================

// 查询当前用户认证状态
router.get('/certification/status', authRequired, asyncHandler(async (req, res) => {
  const certs = await readMedicalCertificationsDB();
  const myCert = certs.find(c => c.user_id === req.user.id);

  if (!myCert) {
    return res.json({ success: true, data: { status: 'none' } });
  }

  // 隐藏敏感信息（历史数据兼容）
  const safeData = { ...myCert };
  delete safeData.id_card;
  delete safeData.id_card_images;
  res.json({ success: true, data: safeData });
}));

// 提交认证申请
router.post('/certification/apply', authRequired, asyncHandler(async (req, res) => {
  const { real_name, phone, org_type, org_name, org_address, position } = req.body;

  if (!real_name || !phone || !org_type || !org_name) {
    return res.status(400).json({ success: false, message: '请填写完整的认证信息' });
  }

  const certs = await readMedicalCertificationsDB();
  const existing = certs.find(c => c.user_id === req.user.id);

  if (existing && existing.status === 'approved') {
    return res.status(400).json({ success: false, message: '您已通过认证' });
  }
  if (existing && existing.status === 'pending') {
    return res.status(400).json({ success: false, message: '您的认证正在审核中' });
  }

  const newCert = {
    id: randomUUID(),
    user_id: req.user.id,
    real_name,
    phone,
    org_type,
    org_name,
    org_address: org_address || '',
    position: position || '',
    status: 'pending',
    auth_agreement: true,
    auth_signed_at: new Date().toISOString(),
    review: { reviewed_by: null, reviewed_at: null, reject_reason: null },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  // 如果有之前驳回的记录，替换
  if (existing) {
    const index = certs.findIndex(c => c.user_id === req.user.id);
    certs[index] = newCert;
  } else {
    certs.push(newCert);
  }

  await writeMedicalCertificationsDB(certs);
  res.json({ success: true, message: '认证申请已提交，请等待审核' });
}));

// 重新提交认证（驳回后）
router.post('/certification/resubmit', authRequired, asyncHandler(async (req, res) => {
  const certs = await readMedicalCertificationsDB();
  const existing = certs.find(c => c.user_id === req.user.id);

  if (!existing || existing.status !== 'rejected') {
    return res.status(400).json({ success: false, message: '无需重新提交' });
  }

  const { real_name, phone, org_type, org_name, org_address, position } = req.body;

  if (!real_name || !phone || !org_type || !org_name) {
    return res.status(400).json({ success: false, message: '请填写完整的认证信息' });
  }

  const index = certs.findIndex(c => c.user_id === req.user.id);
  certs[index] = {
    ...certs[index],
    real_name, phone,
    org_type, org_name,
    org_address: org_address || '',
    position: position || '',
    status: 'pending',
    review: { reviewed_by: null, reviewed_at: null, reject_reason: null },
    updated_at: new Date().toISOString()
  };

  await writeMedicalCertificationsDB(certs);
  res.json({ success: true, message: '认证已重新提交' });
}));

// 管理端：获取认证列表
router.get('/certifications', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const { status, page = 1, limit = 20 } = req.query;
  let certs = await readMedicalCertificationsDB();

  if (status) {
    certs = certs.filter(c => c.status === status);
  }

  certs.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const total = certs.length;
  const start = (parseInt(page) - 1) * parseInt(limit);
  const paginated = certs.slice(start, start + parseInt(limit));

  // 隐藏身份证号
  const safeData = paginated.map(c => ({ ...c, id_card: c.id_card ? '***' : '' }));

  res.json({ success: true, data: safeData, total, page: parseInt(page), limit: parseInt(limit) });
}));

// 管理端：批量导入寄件人认证人员（导入即视为已通过）
router.post('/certifications/import', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const { items } = req.body;

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ success: false, message: '导入数据为空' });
  }
  if (items.length > 500) {
    return res.status(400).json({ success: false, message: '单次最多导入500条' });
  }

  const certs = await readMedicalCertificationsDB();
  const now = new Date().toISOString();
  const phoneRegex = /^1[3-9]\d{9}$/;

  let created = 0;
  let skipped = 0;
  const failed = [];

  items.forEach((raw, idx) => {
    const rowNo = idx + 1;
    const real_name = (raw.real_name || '').toString().trim();
    const phone = (raw.phone || '').toString().trim();
    const org_type = (raw.org_type || '').toString().trim();
    const org_name = (raw.org_name || '').toString().trim();
    const org_address = (raw.org_address || '').toString().trim();
    const position = (raw.position || '').toString().trim();

    if (!real_name || !phone) {
      failed.push({ row: rowNo, phone, reason: '姓名和手机号必填' });
      return;
    }
    if (!phoneRegex.test(phone)) {
      failed.push({ row: rowNo, phone, reason: '手机号格式错误' });
      return;
    }

    const existing = certs.find(c => c.phone === phone);
    // 已通过认证的同手机号跳过，避免覆盖
    if (existing && existing.status === 'approved') {
      skipped++;
      return;
    }

    const newCert = {
      id: randomUUID(),
      user_id: existing?.user_id || null,
      real_name,
      phone,
      org_type: org_type || '医疗机构',
      org_name,
      org_address,
      position,
      status: 'approved',
      auth_agreement: true,
      auth_signed_at: now,
      review: { reviewed_by: req.user.id, reviewed_at: now, reject_reason: null, source: 'batch_import' },
      created_at: now,
      updated_at: now
    };

    if (existing) {
      const i = certs.findIndex(c => c.phone === phone);
      certs[i] = newCert;
    } else {
      certs.push(newCert);
    }
    created++;
  });

  await writeMedicalCertificationsDB(certs);
  logger.info('批量导入寄件人认证', { created, skipped, failedCount: failed.length, operator: req.user.id });

  res.json({ success: true, data: { total: items.length, created, skipped, failed } });
}));

// 管理端：通过认证
router.post('/certifications/:id/approve', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const certs = await readMedicalCertificationsDB();
  const index = certs.findIndex(c => c.id === id);

  if (index === -1) {
    return res.status(404).json({ success: false, message: '认证记录不存在' });
  }
  if (certs[index].status !== 'pending') {
    return res.status(400).json({ success: false, message: '该认证不在待审核状态' });
  }

  certs[index].status = 'approved';
  certs[index].review = {
    reviewed_by: req.user.id,
    reviewed_at: new Date().toISOString(),
    reject_reason: null
  };
  certs[index].updated_at = new Date().toISOString();

  await writeMedicalCertificationsDB(certs);

  // 发送通知
  await sendSmsNotification(certs[index].phone, 'certification_result', { result: '通过' });

  res.json({ success: true, message: '认证已通过' });
}));

// 管理端：驳回认证
router.post('/certifications/:id/reject', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { reason } = req.body;

  if (!reason) {
    return res.status(400).json({ success: false, message: '请填写驳回原因' });
  }

  const certs = await readMedicalCertificationsDB();
  const index = certs.findIndex(c => c.id === id);

  if (index === -1) {
    return res.status(404).json({ success: false, message: '认证记录不存在' });
  }
  if (certs[index].status !== 'pending') {
    return res.status(400).json({ success: false, message: '该认证不在待审核状态' });
  }

  certs[index].status = 'rejected';
  certs[index].review = {
    reviewed_by: req.user.id,
    reviewed_at: new Date().toISOString(),
    reject_reason: reason
  };
  certs[index].updated_at = new Date().toISOString();

  await writeMedicalCertificationsDB(certs);

  // 发送通知
  await sendSmsNotification(certs[index].phone, 'certification_result', { result: '驳回，原因: ' + reason });

  res.json({ success: true, message: '已驳回' });
}));

// ==================== 常用联系人 ====================

// 获取联系人列表
router.get('/contacts', authRequired, asyncHandler(async (req, res) => {
  const contacts = await readMedicalContactsDB();
  const myContacts = contacts.filter(c => c.user_id === req.user.id);
  res.json({ success: true, data: myContacts });
}));

// 新增联系人
router.post('/contacts', authRequired, asyncHandler(async (req, res) => {
  const { name, phone, org_name, label, is_default } = req.body;

  if (!name || !phone) {
    return res.status(400).json({ success: false, message: '姓名和电话为必填项' });
  }

  const contacts = await readMedicalContactsDB();
  const myContacts = contacts.filter(c => c.user_id === req.user.id);

  if (myContacts.length >= 20) {
    return res.status(400).json({ success: false, message: '常用联系人最多20个' });
  }

  const newContact = {
    id: randomUUID(),
    user_id: req.user.id,
    name,
    phone,
    org_name: org_name || '',
    label: label || '',
    is_default: is_default || false,
    created_at: new Date().toISOString()
  };

  contacts.push(newContact);
  await writeMedicalContactsDB(contacts);
  res.json({ success: true, data: newContact });
}));

// 编辑联系人
router.put('/contacts/:id', authRequired, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const contacts = await readMedicalContactsDB();
  const index = contacts.findIndex(c => c.id === id && c.user_id === req.user.id);

  if (index === -1) {
    return res.status(404).json({ success: false, message: '联系人不存在' });
  }

  const { name, phone, org_name, label, is_default } = req.body;
  if (name !== undefined) contacts[index].name = name;
  if (phone !== undefined) contacts[index].phone = phone;
  if (org_name !== undefined) contacts[index].org_name = org_name;
  if (label !== undefined) contacts[index].label = label;
  if (is_default !== undefined) contacts[index].is_default = is_default;

  await writeMedicalContactsDB(contacts);
  res.json({ success: true, data: contacts[index] });
}));

// 删除联系人
router.delete('/contacts/:id', authRequired, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const contacts = await readMedicalContactsDB();
  const index = contacts.findIndex(c => c.id === id && c.user_id === req.user.id);

  if (index === -1) {
    return res.status(404).json({ success: false, message: '联系人不存在' });
  }

  contacts.splice(index, 1);
  await writeMedicalContactsDB(contacts);
  res.json({ success: true, message: '删除成功' });
}));

// ==================== 配送订单 ====================

// 预估费用与时间
async function resolveDeliveryRoute(fields) {
  if (config.logistics.enabled) {
    const { start_site_no, end_site_no, route_no, direction } = fields;
    if (![start_site_no, end_site_no, route_no].every(v => typeof v === 'string' && v.trim() && v.length <= 128) ||
      !['FORWARD', 'REVERSE'].includes(direction)) throw businessError('请选择有效起送点和目的地及对应航线', 400);
    if (start_site_no === end_site_no) throw businessError('出发与到达不能为同一起降场', 400);
    // 创建订单前重新核对平台可下单组合，不信任客户端名称、距离或缓存航线。
    const result = await logisticsService.getRouteEnds(start_site_no);
    const end = result.ends.find(e => e.site.siteNo === end_site_no);
    const route = end?.routes.find(r => r.routeNo === route_no && r.direction === direction);
    if (!result.startSite || !route) throw businessError('配送航线已失效，请刷新目的地后重新选择', 400);
    return {
      departure_pad_id: null, arrival_pad_id: null,
      departure_name: result.startSite.name, arrival_name: end.site.name,
      start_site_no, end_site_no, route_no: route.routeNo, direction: route.direction,
      route_name: route.routeName, length_m: route.lengthM,
      distance_km: route.lengthM / 1000
    };
  }
  const { departure_pad_id, arrival_pad_id } = fields;
  if (!departure_pad_id || !arrival_pad_id) throw businessError('请选择起降场', 400);
  const pads = await readMedicalPadsDB();
  const departure = pads.find(p => p.id === departure_pad_id && p.enabled && !p.deleted);
  const arrival = pads.find(p => p.id === arrival_pad_id && p.enabled && !p.deleted);
  if (!departure || !arrival) throw businessError('起降场无效或已停用', 400);
  if (departure_pad_id === arrival_pad_id) throw businessError('出发与到达不能为同一起降场', 400);
  const dLat = (arrival.latitude - departure.latitude) * Math.PI / 180;
  const dLon = (arrival.longitude - departure.longitude) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(departure.latitude * Math.PI / 180) *
    Math.cos(arrival.latitude * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return { departure_pad_id, arrival_pad_id, departure_name: departure.name, arrival_name: arrival.name,
    distance_km: 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) };
}

router.get('/orders/estimate', authRequired, asyncHandler(async (req, res) => {
  const route = await resolveDeliveryRoute(req.query);
  const estimate = calculateEstimate(route.distance_km, req.query.urgency || 'normal');
  res.json({ success: true, data: {
    distance_km: Math.round(route.distance_km * 10) / 10,
    estimated_minutes: estimate.estimatedMinutes
  } });
}));

// 创建配送订单
router.post('/orders', authRequired, asyncHandler(async (req, res) => {
  // 检查寄件人认证状态
  const certs = await readMedicalCertificationsDB();
  const myCert = certs.find(c => c.user_id === req.user.id && c.status === 'approved');
  if (!myCert) {
    return res.status(403).json({ success: false, message: '您尚未通过寄件人认证，无法下单' });
  }

  const {
    sender_name, sender_phone, sender_org,
    receiver_name, receiver_phone, receiver_org,
    departure_pad_id, arrival_pad_id,
    item_type, item_quantity, item_unit, temp_requirements, item_images, item_description,
    urgency
  } = req.body;

  // 校验必填
  if (!sender_name || !sender_phone || !sender_org ||
    !receiver_name || !receiver_phone || !receiver_org ||
    !item_type || !item_quantity || !item_unit || !urgency) {
    return res.status(400).json({ success: false, message: '请填写完整的订单信息' });
  }

  // 校验收货人也已通过认证（通过手机号匹配）
  const receiverCert = certs.find(c => c.phone === receiver_phone && c.status === 'approved');
  if (!receiverCert) {
    return res.status(400).json({ success: false, message: '收货人尚未完成身份认证，请通知对方先在平台完成认证后再下单' });
  }

  // 校验图片
  if (!item_images || !Array.isArray(item_images) || item_images.length < 1 || item_images.length > 3) {
    return res.status(400).json({ success: false, message: '请上传1-3张物品照片' });
  }

  // 校验数量
  const quantity = parseInt(item_quantity);
  if (!Number.isFinite(quantity) || quantity < 1 || quantity > 999) {
    return res.status(400).json({ success: false, message: '物品数量需在1-999之间' });
  }

  const deliveryRoute = await resolveDeliveryRoute(req.body);
  const distanceKm = deliveryRoute.distance_km;

  const tempReqs = temp_requirements || [];
  const estimate = calculateEstimate(distanceKm, urgency);

  const now = new Date().toISOString();
  const estimatedDeliveryTime = new Date(Date.now() + estimate.estimatedMinutes * 60000).toISOString();

  // 物品类型标签映射
  const typeLabels = { blood: '血液制品', sample: '检验样本', medicine: '药品制剂', equipment: '医疗器械', other: '其他' };
  const urgencyLabels = { normal: '普通', urgent: '加急', critical: '特急' };
  const tempLabels = { normal: '常温', refrigerated: '冷藏(2-8℃)', frozen: '冷冻(-20℃)', lightproof: '避光' };

  const newOrder = {
    id: randomUUID(),
    order_no: null,
    sender: {
      user_id: req.user.id,
      name: sender_name,
      phone: sender_phone,
      org: sender_org,
      certification_id: myCert.id
    },
    receiver: {
      user_id: receiverCert.user_id || null,
      name: receiver_name,
      phone: receiver_phone,
      org: receiver_org,
      certification_id: receiverCert.id
    },
    route: { ...deliveryRoute, distance_km: Math.round(distanceKm * 10) / 10 },
    item: {
      type: item_type,
      type_label: typeLabels[item_type] || item_type,
      quantity,
      unit: item_unit,
      temp_requirement: tempReqs,
      temp_labels: tempReqs.map(t => tempLabels[t] || t),
      images: item_images,
      description: item_description || ''
    },
    urgency,
    urgency_label: urgencyLabels[urgency] || urgency,
    estimated_delivery_time: estimatedDeliveryTime,
    status: 'pending',
    status_label: '待配送',
    timeline: [
      { status: 'pending', label: '待配送', time: now, operator: 'system' }
    ],
    operator: {
      accepted_by: null, accepted_at: null,
      pickup_at: null,
      delivered_by: null, delivered_at: null,
      completed_by: null, completed_at: null
    },
    cancel_info: null,
    exception_info: null,
    rating: null,
    remark: '',
    timeout_warned: false,
    created_at: now,
    updated_at: now
  };

  const orderNo = await mutateMedicalOrdersDB(orders => {
    newOrder.order_no = generateOrderNo(orders);
    // 下单和推送快照一并持久化；网络请求必须在原子变更提交之后。
    if (config.logistics.enabled) {
      prepareLogistics(newOrder, config.logistics.sourceSystem, now, estimate.estimatedMinutes);
    }
    orders.push(newOrder);
    return newOrder.order_no;
  });

  // 无需管理员二次确认，不等待物流响应阻塞下单；重启后由持久化任务补推。
  if (newOrder.logistics) {
    void logisticsService.push(newOrder.id).catch(() => {
      logger.warn('医疗订单自动推送暂未完成，保留任务等待重试', { orderId: newOrder.id });
    });
  }
  await notifyOrderStatus(newOrder);

  logger.info('医疗配送订单已创建', { orderId: newOrder.id, orderNo });
  res.json({ success: true, message: newOrder.logistics ? '订单已提交，系统正在推送物流平台' : '订单已提交（物流对接未启用）', data: { id: newOrder.id, order_no: orderNo } });
}));

// C端：我的订单列表
router.get('/orders/my', authRequired, asyncHandler(async (req, res) => {
  const { status, page = 1, limit = 20 } = req.query;
  let orders = await readMedicalOrdersDB();

  orders = orders.filter(o => o.sender.user_id === req.user.id);

  if (status) {
    orders = orders.filter(o => orderView(o).status === status);
  }

  orders.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const total = orders.length;
  const start = (parseInt(page) - 1) * parseInt(limit);
  const paginated = orders.slice(start, start + parseInt(limit)).map(orderView);

  res.json({ success: true, data: paginated, total, page: parseInt(page), limit: parseInt(limit) });
}));

// C端：收件人订单列表（寄给我的）
router.get('/orders/received', authRequired, asyncHandler(async (req, res) => {
  const { status, page = 1, limit = 20 } = req.query;
  let orders = await readMedicalOrdersDB();

  // 通过 receiver.user_id 或者手机号匹配（兼容旧数据）
  const certs = await readMedicalCertificationsDB();
  const myCert = certs.find(c => c.user_id === req.user.id && c.status === 'approved');
  const myPhone = myCert ? myCert.phone : null;

  orders = orders.filter(o => {
    if (o.receiver?.user_id === req.user.id) return true;
    if (myPhone && o.receiver?.phone === myPhone) return true;
    return false;
  });

  if (status) {
    orders = orders.filter(o => orderView(o).status === status);
  }

  orders.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const total = orders.length;
  const start = (parseInt(page) - 1) * parseInt(limit);
  const paginated = orders.slice(start, start + parseInt(limit)).map(orderView);

  res.json({ success: true, data: paginated, total, page: parseInt(page), limit: parseInt(limit) });
}));

// C端：收件人签收确认，重新在原子变更内核对权限和状态。
router.post('/orders/:id/confirm-receipt', authRequired, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const certs = await readMedicalCertificationsDB();
  const myCert = certs.find(c => c.user_id === req.user.id && c.status === 'approved');
  const order = await mutateOrder(id, order => {
    const isReceiver = order.receiver?.user_id === req.user.id || (myCert?.phone && order.receiver?.phone === myCert.phone);
    if (!isReceiver) throw businessError('只有收件人才能确认签收', 403);
    if (order.status !== 'completed') throw businessError('订单当前状态不可签收', 400);
    if (order.receipt_info) return;
    const now = new Date().toISOString();
    // 签收独立记账，不覆盖物流完成来源和时间，不重复追加记录。
    order.receipt_info = { confirmed_by: req.user.id, confirmed_at: now, confirm_method: 'manual' };
    order.timeline ||= [];
    order.timeline.push({ status: 'completed', event: 'receipt', label: '收件人已确认签收', time: now, operator: req.user.id });
    order.updated_at = now;
  });
  res.json({ success: true, message: '签收成功', data: orderView(order) });
}));

// 订单详情
router.get('/orders/:id', authRequired, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const orders = await readMedicalOrdersDB();
  const order = orders.find(o => o.id === id);

  if (!order) {
    return res.status(404).json({ success: false, message: '订单不存在' });
  }

  // 普通用户只能看自己的订单（寄件人或收件人）
  if (!hasPermission(req.user, 'medical:manage') && order.sender.user_id !== req.user.id && order.receiver?.user_id !== req.user.id) {
    return res.status(403).json({ success: false, message: '无权查看此订单' });
  }

  res.json({ success: true, data: orderView(order) });
}));

// 取消以物流平台最终响应为准，网络不确定时保留待核对任务。
router.post('/orders/:id/cancel', authRequired, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { reason_type, reason_detail } = req.body;
  const isAdmin = hasPermission(req.user, 'medical:manage');
  const order = findOrder(await readMedicalOrdersDB(), id);
  if (!isAdmin && order.sender.user_id !== req.user.id) throw businessError('无权操作此订单', 403);
  if (!['pending', 'cancelled'].includes(order.status)) throw businessError('当前状态不可取消，请联系配送联系人');
  const labels = { not_needed: '不需要了', info_error: '信息填写错误，重新下单', wait_too_long: '等待时间过长', other_delivery: '找到其他配送方式', other: '其他原因' };
  const result = await logisticsService.cancel(id, {
    cancelled_by: isAdmin ? 'admin' : 'user',
    reason_type: reason_type || 'other', reason_label: labels[reason_type] || '其他原因',
    reason_detail: typeof reason_detail === 'string' ? reason_detail : ''
  });
  if (!result.success) throw businessError('当前状态不可取消，请联系配送联系人');
  res.json({ success: true, message: '订单已取消', data: result.data });
}));

// 再次下单（获取复制数据）
router.post('/orders/:id/reorder', authRequired, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const orders = await readMedicalOrdersDB();
  const order = orders.find(o => o.id === id && o.sender.user_id === req.user.id);

  if (!order) {
    return res.status(404).json({ success: false, message: '订单不存在' });
  }

  // 返回可复制的字段
  res.json({
    success: true,
    data: {
      sender_name: order.sender.name,
      sender_phone: order.sender.phone,
      sender_org: order.sender.org,
      receiver_name: order.receiver.name,
      receiver_phone: order.receiver.phone,
      receiver_org: order.receiver.org,
      departure_pad_id: order.route.departure_pad_id,
      arrival_pad_id: order.route.arrival_pad_id,
      start_site_no: order.route.start_site_no,
      end_site_no: order.route.end_site_no,
      // 再次下单只恢复地点，航线须重新查询，不复用旧航线快照。
      item_type: order.item.type,
      item_quantity: order.item.quantity,
      item_unit: order.item.unit,
      temp_requirements: order.item.temp_requirement
    }
  });
}));

// 管理端：全部订单列表
router.get('/orders', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const { status, urgency, page = 1, limit = 20, search, departure_pad_id } = req.query;
  let orders = await readMedicalOrdersDB();

  if (status) orders = orders.filter(o => orderView(o).status === status);
  if (urgency) orders = orders.filter(o => o.urgency === urgency);
  if (departure_pad_id) orders = orders.filter(o => o.route.departure_pad_id === departure_pad_id);
  if (search) {
    const s = search.toLowerCase();
    orders = orders.filter(o =>
      o.order_no.toLowerCase().includes(s) ||
      o.sender.name.toLowerCase().includes(s) ||
      o.sender.phone.includes(s) ||
      o.receiver.name.toLowerCase().includes(s)
    );
  }

  orders.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const total = orders.length;
  const start = (parseInt(page) - 1) * parseInt(limit);
  const paginated = orders.slice(start, start + parseInt(limit)).map(orderView);

  // 统计待配送数量，包含旧确认和取件订单。
  const allOrders = await readMedicalOrdersDB();
  const pendingCount = allOrders.filter(o => orderView(o).status === 'pending').length;

  res.json({ success: true, data: paginated, total, page: parseInt(page), limit: parseInt(limit), pendingCount });
}));

// 旧客户端入口明确拒绝，不再生成“已确认/待取件”状态，也不补推历史订单。
for (const action of ['accept', 'pickup']) {
  router.post(`/orders/:id/${action}`, authRequired, medicalManage, asyncHandler(async () => {
    throw businessError('无需后台确认或标记取件，请按待配送、配送中、已完成管理订单');
  }));
}

router.post('/orders/:id/logistics/retry', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const order = findOrder(await readMedicalOrdersDB(), req.params.id);
  if (!order.logistics || order.status !== 'pending') throw businessError('当前订单不可重试推送');
  if (order.logistics.push_status === 'rejected' && order.route.route_no) {
    // 参数拒绝后先查询最新组合，只验证原航线；不偷偷换航线或重建快照。
    try { await resolveDeliveryRoute(order.route); }
    catch (error) {
      if (error.status === 400) throw businessError('原配送航线已失效，请核对或取消订单后重新下单', 400);
      throw error;
    }
  }
  const result = await logisticsService.push(order.id, true);
  res.json({ success: result.success === true, message: result.message || (result.skipped ? '订单正在同步或已经推送' : '推送成功') });
}));

// 历史未接入订单保留人工操作；物流订单禁止人工覆盖配送和完成状态。
for (const [action, allowed, status, label] of [
  ['deliver', ['pending'], 'delivering', '配送中'],
  ['delivered', ['delivering'], 'completed', '已完成'],
  ['complete', ['delivering'], 'completed', '已完成']
]) {
  router.post(`/orders/:id/${action}`, authRequired, medicalManage, asyncHandler(async (req, res) => {
    const order = await mutateOrder(req.params.id, order => {
      requireManualDelivery(order);
      if (!allowed.includes(order.status)) throw businessError('当前状态不允许此操作', 400);
      const now = new Date().toISOString();
      order.status = status;
      order.status_label = label;
      order.operator ||= {};
      order.timeline ||= [];
      if (status === 'completed') {
        order.operator.delivered_at = now;
        order.operator.delivered_by = req.user.id;
        order.operator.completed_at = now;
        order.operator.completed_by = req.user.id;
        order.completion_info = { method: 'admin', completed_at: now };
      }
      order.timeline.push({ status, label, time: now, operator: req.user.id });
      order.updated_at = now;
    });
    await notifyOrderStatus(order);
    res.json({ success: true, message: label });
  }));
}

// 人工异常独立于主状态，保留原因，同时继续同步平台实际配送进度。
router.post('/orders/:id/exception', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const { exception_type, description } = req.body;
  const labels = { WEATHER: '天气原因', EQUIPMENT: '设备故障', AIRSPACE: '空域限制', ITEM_ISSUE: '物品问题', RECEIVER: '取货人问题', OTHER: '其他' };
  if (!Object.prototype.hasOwnProperty.call(labels, exception_type)) throw businessError('请选择异常类型', 400);
  const order = await mutateOrder(req.params.id, order => {
    if (['completed', 'cancelled'].includes(order.status)) throw businessError('已完成/已取消订单不可标记异常', 400);
    const now = new Date().toISOString();
    if (order.logistics && order.exception_info?.type === 'LOGISTICS') order.logistics.exception_info = order.exception_info;
    order.exception_info = { type: exception_type, label: labels[exception_type], description: description || '', marked_by: req.user.id, marked_at: now };
    order.timeline ||= [];
    order.timeline.push({ status: order.status, event: 'exception', label: '异常：' + labels[exception_type], time: now, operator: req.user.id });
    order.updated_at = now;
  });
  res.json({ success: true, message: '已标记异常', data: orderView(order) });
}));

// ==================== 评价 ====================

// 提交评价
router.post('/orders/:id/rate', authRequired, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rating, tags, comment } = req.body;

  if (!rating || rating < 1 || rating > 5) {
    return res.status(400).json({ success: false, message: '评分需在1-5之间' });
  }

  const orders = await readMedicalOrdersDB();
  const order = orders.find(o => o.id === id && o.sender.user_id === req.user.id);

  if (!order) return res.status(404).json({ success: false, message: '订单不存在' });
  if (orderView(order).status !== 'completed') return res.status(400).json({ success: false, message: '仅已完成订单可评价' });
  if (order.rating) return res.status(400).json({ success: false, message: '该订单已评价' });

  const ratings = await readMedicalRatingsDB();
  const newRating = {
    id: randomUUID(),
    order_id: id,
    user_id: req.user.id,
    rating: parseInt(rating),
    tags: tags || [],
    comment: comment || '',
    created_at: new Date().toISOString()
  };
  ratings.push(newRating);
  await writeMedicalRatingsDB(ratings);

  // 仅修改最新订单的评价关联，不覆盖轮询或签收产生的新状态。
  await mutateOrder(id, latest => {
    if (latest.rating) throw businessError('该订单已评价', 400);
    latest.rating = newRating.id;
  });

  res.json({ success: true, data: newRating });
}));

// 获取订单评价
router.get('/orders/:id/rating', authRequired, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const ratings = await readMedicalRatingsDB();
  const rating = ratings.find(r => r.order_id === id);

  if (!rating) {
    return res.json({ success: true, data: null });
  }
  res.json({ success: true, data: rating });
}));

// 管理端：评价统计
router.get('/ratings/stats', authRequired, medicalManage, asyncHandler(async (req, res) => {
  const ratings = await readMedicalRatingsDB();

  const total = ratings.length;
  const avgRating = total > 0 ? (ratings.reduce((sum, r) => sum + r.rating, 0) / total).toFixed(1) : 0;
  const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  ratings.forEach(r => { distribution[r.rating] = (distribution[r.rating] || 0) + 1; });

  res.json({
    success: true,
    data: { total, avgRating: parseFloat(avgRating), distribution, recent: ratings.slice(-10).reverse() }
  });
}));

// ==================== 超时检查定时任务 ====================

async function checkOrderTimeouts() {
  if (require('../runtimePaths').isMaintenance()) return;
  try {
    await mutateMedicalOrdersDB(orders => {
      const now = new Date().toISOString();
      for (const order of orders) {
        // 只写超时提示，不批量迁移旧状态，不按时间伪造配送完成或签收。
        const view = orderView(order);
        if (view.status !== 'pending') continue;
        order.timeout_warnings ||= {};
        const received = order.logistics?.push_status === 'synced';
        const key = received ? 'received_wait' : 'pending';
        const label = order.logistics && !received ? '物流平台接收超时提醒' : '待配送超时提醒';
        const from = received ? order.logistics.pushed_at || order.created_at : order.created_at;
        const timeout = received ? 3600000 : ({ normal: 30, urgent: 15, critical: 5 }[order.urgency] || 30) * 60000;
        if (from && !order.timeout_warnings[key] && new Date(now).getTime() - new Date(from).getTime() > timeout) {
          order.timeout_warnings[key] = now;
          order.timeline ||= [];
          order.timeline.push({ status: 'pending', event: 'timeout_warn', label, time: now, operator: 'system' });
        }
      }
    });
  } catch (err) {
    logger.error('超时检查任务出错', { error: err.message });
  }
}

let timeoutTimer;
function startTimeoutChecker() {
  if (require('../runtimePaths').isMaintenance() || timeoutTimer) return;
  void checkOrderTimeouts();
  timeoutTimer = setInterval(checkOrderTimeouts, 60000);
  timeoutTimer.unref?.();
  logisticsService.start();
}

function stopMedicalTasks() {
  clearInterval(timeoutTimer);
  timeoutTimer = null;
  logisticsService.stop();
}

module.exports = { router, startTimeoutChecker, stopMedicalTasks };
