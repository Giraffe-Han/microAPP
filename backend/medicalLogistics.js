/** 医疗订单物流适配：持久化待推送任务、幂等重试、取消及轮询。 */
const { randomUUID } = require('crypto');

const TERMINAL = new Set(['已完成', '已取消', '配送失败', '异常中断']);
const TEMP_LABELS = { normal: '常温', refrigerated: '冷藏', frozen: '冷冻', lightproof: '避光' };
const URGENCY_LABELS = { normal: '普通', urgent: '加急', critical: '特急' };

function businessError(message, status = 409) {
  return Object.assign(new Error(message), { status });
}

function formatShanghaiTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw businessError('配送计划时间无效', 400);
  return new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
}

function parsePlatformTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value.replace(' ', 'T') + '+08:00');
  return Number.isFinite(date.getTime()) && formatShanghaiTime(date) === value ? date.toISOString() : null;
}

function prepareLogistics(order, sourceSystem, now, estimatedMinutes) {
  if (!sourceSystem || !sourceSystem.trim()) throw businessError('尚未配置物流来源标识', 503);
  if (!Number.isFinite(estimatedMinutes) || !Number.isFinite(new Date(now).getTime())) throw businessError('配送计划时间无效', 400);
  const start = new Date(now).toISOString();
  const end = new Date(new Date(now).getTime() + Math.max(1, estimatedMinutes) * 60000).toISOString();
  order.estimated_delivery_time = end;
  const payload = {
    sourceSystem: sourceSystem.trim(), thirdOrderNo: order.order_no,
    orderTime: formatShanghaiTime(order.created_at),
    expectStartTime: formatShanghaiTime(start), expectEndTime: formatShanghaiTime(end),
    startSiteName: order.route.departure_name, endSiteName: order.route.arrival_name,
    senderName: order.sender.name, senderPhone: order.sender.phone, senderOrg: order.sender.org,
    receiverName: order.receiver.name, receiverPhone: order.receiver.phone, receiverOrg: order.receiver.org,
    cargoType: order.item.type_label || order.item.type,
    tempControl: (order.item.temp_requirement || []).map(t => TEMP_LABELS[t] || t).join('、'),
    urgency: URGENCY_LABELS[order.urgency] || order.urgency
  };
  // 新订单冻结平台校验过的航线组合；旧任务仍按原快照重试，不自动补航线。
  if (order.route.route_no || order.route.direction) {
    if (!order.route.route_no || !['FORWARD', 'REVERSE'].includes(order.route.direction) ||
      !order.route.start_site_no || !order.route.end_site_no) throw businessError('配送航线信息不完整', 400);
    Object.assign(payload, {
      routeNo: order.route.route_no, direction: order.route.direction,
      startSiteNo: order.route.start_site_no, endSiteNo: order.route.end_site_no
    });
  }
  // 预留真实重量，不把件数、箱数换算为公斤。
  const weight = Number(order.item.weight_kg ?? order.item.weight);
  if (Number.isFinite(weight) && weight > 0) payload.estWeightKg = weight;
  order.logistics = {
    source_system: payload.sourceSystem, third_order_no: order.order_no,
    expected_start_time: start, expected_end_time: end, payload,
    push_status: 'pending', push_attempts: 0, next_attempt_at: start,
    platform_status: null, waybill_no: null, last_synced_at: null,
    last_error: null, lease: null, cancel_request: null
  };
}

const STATUS_LABELS = { pending: '待配送', delivering: '配送中', completed: '已完成', cancelled: '已取消' };

// 旧状态在读取展示及单笔变更时兼容，不批量改库，也不创建新的推送任务。
function normalizeOrder(order) {
  const previous = order.status;
  if (['accepted', 'pickup'].includes(previous)) order.status = 'pending';
  if (previous === 'delivered') {
    order.status = 'completed';
    order.completion_info ||= { method: 'legacy_delivery', completed_at: order.operator?.delivered_at || order.updated_at };
  }
  if (previous === 'exception') {
    const stage = [...(order.timeline || [])].reverse().find(t => ['pending', 'accepted', 'pickup', 'delivering', 'delivered'].includes(t.status))?.status;
    order.status = ['delivering', 'delivered'].includes(stage) || order.logistics?.actual_takeoff_time ? 'delivering' : 'pending';
    order.exception_info ||= { type: 'OTHER', label: '历史异常', description: '请联系配送联系人核对', marked_at: order.updated_at };
  }
  order.status_label = STATUS_LABELS[order.status] || order.status_label;
  for (const entry of order.timeline || []) {
    if (['accepted', 'pickup'].includes(entry.status)) {
      entry.event ||= entry.status === 'accepted' ? 'received' : 'pickup';
      entry.status = 'pending';
      entry.label = entry.event === 'received' ? '订单已接收，待配送' : '已取件，待配送';
    } else if (entry.status === 'delivered') {
      entry.status = 'completed'; entry.label = '配送已完成';
    } else if (entry.status === 'pending' && entry.label === '待接单') entry.label = '待配送';
    else if (entry.status === 'exception') { entry.status = order.status; entry.event = 'exception'; }
  }
  return order;
}

function changeState(order, status, label, now, operator = 'logistics') {
  if (order.status === status) return;
  order.status = status;
  order.status_label = label;
  order.timeline ||= [];
  order.timeline.push({ status, label, time: now, operator });
  order.updated_at = now;
}

function applyQueryResult(order, result, now) {
  const sync = order.logistics;
  sync.platform_status = result.status;
  sync.last_synced_at = now;
  sync.waybill_no = result.waybillNo;
  for (const [remote, local] of Object.entries({
    aircraftNo: 'aircraft_no', routeName: 'route_name', confirmTime: 'confirm_time',
    actualTakeoffTime: 'actual_takeoff_time', actualLandingTime: 'actual_landing_time',
    planStartTime: 'plan_start_time', planEndTime: 'plan_end_time'
  })) {
    const value = remote.endsWith('Time') ? parsePlatformTime(result[remote]) : (typeof result[remote] === 'string' ? result[remote] : null);
    // 晚响应缺失字段时保留已同步的有效信息，尤其不能丢失实际起飞进度。
    if (value !== null || sync[local] === undefined) sync[local] = value;
  }
  normalizeOrder(order);
  // 异常是独立标记；配送进度仍由平台同步，终态及签收记录不回退。
  if (['completed', 'cancelled'].includes(order.status)) return;
  if (result.status === '配送中' && order.status === 'pending') {
    changeState(order, 'delivering', '配送中', sync.actual_takeoff_time || now);
  } else if (result.status === '已完成') {
    changeState(order, 'completed', '已完成', now);
    order.operator ||= {};
    order.operator.delivered_at ||= sync.actual_landing_time || now;
    order.operator.completed_at = now;
    order.operator.completed_by = 'logistics';
    order.completion_info = { method: 'logistics', completed_at: now };
  } else if (result.status === '已取消') {
    const request = sync.cancel_request;
    const stage = order.status;
    changeState(order, 'cancelled', '已取消', now);
    order.cancel_info = request ? { ...request, cancelled_at: now } : {
      cancelled_by: 'logistics', cancelled_at: now, reason_label: '物流平台取消', cancel_stage: stage
    };
    sync.cancel_request = null;
  } else if (['配送失败', '异常中断'].includes(result.status)) {
    if (order.status === 'pending' && sync.actual_takeoff_time) changeState(order, 'delivering', '配送中', sync.actual_takeoff_time);
    const exception = { type: 'LOGISTICS', label: result.status, description: '请联系配送联系人了解详情', marked_by: 'logistics', marked_at: now };
    if (!order.exception_info || order.exception_info.type === 'LOGISTICS') order.exception_info = exception;
    else order.logistics.exception_info = exception;
    order.timeline ||= [];
    order.timeline.push({ status: order.status, event: 'exception', label: result.status, time: now, operator: 'logistics' });
    order.updated_at = now;
  }
}

// 保留旧调用契约但停用24小时自动完成；只兼容已经送达的历史记录，不伪造签收。
function completeOverdueOrders(orders) {
  let completed = 0;
  for (const order of orders) {
    const previous = order.status;
    normalizeOrder(order);
    if (previous === 'delivered' && order.status === 'completed') completed++;
  }
  return completed;
}

// 对外响应不暴露请求快照、租约及取消内部数据。
function publicOrder(order, options = {}) {
  const result = normalizeOrder(JSON.parse(JSON.stringify(order)));
  if (result.logistics) {
    delete result.logistics.payload;
    delete result.logistics.lease;
    delete result.logistics.cancel_request;
    result.logistics.cancel_pending = Boolean(order.logistics.cancel_request);
    result.logistics.contact_name = options.contactName || '';
    result.logistics.contact_phone = options.contactPhone || '';
  }
  return result;
}

function createLogisticsService({ options, readOrders, mutateOrders, http, clock = () => new Date().toISOString(), log = console, onTransition = async () => {}, isPaused = () => false }) {
  let timer = null;
  let ticking = false;
  const interval = options.pollIntervalMs || 60000;
  const leaseMs = Math.max(60000, (options.timeoutMs || 5000) * 3);
  const retryDelay = attempts => Math.min(300000, 60000 * 2 ** Math.min(3, Math.max(0, attempts - 1)));

  function requireEnabled() {
    if (!options.enabled || !options.baseUrl || !options.sourceSystem) throw businessError('物流对接尚未启用，请联系管理员', 503);
  }

  // 站点、航线只从配置的物流平台读取，不接受客户端提供请求地址。
  async function catalog(path, params) {
    requireEnabled();
    if (isPaused()) throw businessError('平台维护中', 503);
    let response;
    try {
      response = await http.request({
        method: 'GET', url: options.baseUrl.replace(/\/+$/, '') + '/openapi/miniapp/' + path,
        params, timeout: options.timeoutMs || 5000, maxRedirects: 0, maxContentLength: 1048576
      });
    } catch { throw businessError('配送站点或航线暂时无法加载，请稍后重试', 502); }
    const body = response.data;
    if (body?.success !== true || Number(body.code) !== 200) throw businessError('配送站点或航线暂时无法加载，请稍后重试', 502);
    return body.result;
  }

  function siteView(site) {
    if (!site || typeof site.siteNo !== 'string' || !site.siteNo.trim() || site.siteNo.length > 128 ||
      typeof site.name !== 'string' || !site.name.trim()) throw businessError('物流平台站点信息无效，请稍后重试', 502);
    return { siteNo: site.siteNo, name: site.name, siteType: site.siteType, region: site.region, lng: site.lng, lat: site.lat };
  }

  async function listSites() {
    const sites = await catalog('site/list');
    if (!Array.isArray(sites)) throw businessError('物流平台站点列表格式异常', 502);
    return sites.map(siteView);
  }

  async function getRouteEnds(startSiteNo) {
    if (typeof startSiteNo !== 'string' || !startSiteNo.trim() || startSiteNo.length > 128) throw businessError('请选择有效起送点', 400);
    const result = await catalog('route/ends', { startSiteNo });
    if (!result || !Array.isArray(result.ends)) throw businessError('物流平台航线列表格式异常', 502);
    // 平台允许无效或停用起点返回空降点，不把空列表当网络故障。
    const startSite = result.startSite ? siteView(result.startSite) : null;
    if (startSite && startSite.siteNo !== startSiteNo) throw businessError('物流平台起送点信息不匹配', 502);
    if (!startSite && result.ends.length) throw businessError('物流平台起送点信息缺失', 502);
    const ends = result.ends.map(end => {
      const site = siteView(end?.site);
      if (!Array.isArray(end.routes)) throw businessError('物流平台航线信息无效', 502);
      const routes = end.routes.map(route => {
        if (typeof route?.routeNo !== 'string' || !route.routeNo.trim() || route.routeNo.length > 128 ||
          !['FORWARD', 'REVERSE'].includes(route.direction) || typeof route.lengthM !== 'number' ||
          !Number.isFinite(route.lengthM) || route.lengthM <= 0) throw businessError('物流平台航线信息无效', 502);
        return { routeNo: route.routeNo, direction: route.direction, routeName: route.routeName, routeType: route.routeType, lengthM: route.lengthM };
      });
      return { site, routes };
    }).filter(end => end.site.siteNo !== startSiteNo && end.routes.length);
    return { startSite, ends };
  }

  async function notify(order) {
    try { await onTransition(order); }
    catch { log.warn('医疗订单状态通知暂未完成', { orderId: order.id }); }
  }

  async function claim(id, operation, cancelInfo, force = false) {
    const now = clock();
    return mutateOrders(orders => {
      const order = orders.find(o => o.id === id);
      if (!order) throw businessError('订单不存在', 404);
      normalizeOrder(order);
      const sync = order.logistics;
      if (operation === 'cancel' && order.status === 'cancelled') return { local: true, order };
      if (operation === 'cancel' && order.status !== 'pending' && !sync?.cancel_request) throw businessError('当前状态不可取消，请联系配送联系人');
      if (['completed', 'cancelled'].includes(order.status)) return null;
      if (sync?.lease && new Date(sync.lease.expires_at).getTime() > new Date(now).getTime()) {
        if (operation === 'cancel') throw businessError('订单正在同步，请稍后重试取消');
        return null;
      }
      if (operation === 'cancel' && (!sync || !sync.push_attempts)) {
        const stage = order.status;
        changeState(order, 'cancelled', '已取消', now, cancelInfo.cancelled_by);
        order.cancel_info = { ...cancelInfo, cancelled_at: now, cancel_stage: stage };
        if (sync) { sync.cancel_request = null; sync.push_status = 'cancelled'; }
        return { local: true, changed: true, order };
      }
      if (!sync) return null;
      if (operation === 'push') {
        if (sync.cancel_request || ['synced', 'cancelled'].includes(sync.push_status)) return null;
        if (sync.push_status === 'rejected' && !force) return null;
        if (!force && new Date(sync.next_attempt_at).getTime() > new Date(now).getTime()) return null;
      }
      if (operation === 'query' && (sync.cancel_request || sync.push_status !== 'synced' || TERMINAL.has(sync.platform_status) || new Date(sync.next_attempt_at).getTime() > new Date(now).getTime())) return null;
      if (operation === 'cancel') {
        if (TERMINAL.has(sync.platform_status) && sync.platform_status !== '已取消') throw businessError('运单已开始配送或已结束，请联系配送联系人');
        sync.cancel_request ||= { ...cancelInfo, requested_at: now, cancel_stage: order.status };
      }
      const token = randomUUID();
      sync.lease = { token, operation, expires_at: new Date(new Date(now).getTime() + leaseMs).toISOString() };
      if (operation === 'push') {
        sync.push_status = 'pushing';
        sync.push_attempts++;
      }
      return { token, order: JSON.parse(JSON.stringify(order)) };
    });
  }

  async function finish(id, token, change) {
    return mutateOrders(orders => {
      const order = orders.find(o => o.id === id);
      if (!order || order.logistics?.lease?.token !== token) return null;
      change(order, clock());
      order.logistics.lease = null;
      return publicOrder(order, options);
    });
  }

  async function request(operation, sync) {
    requireEnabled();
    const url = options.baseUrl.replace(/\/+$/, '') + '/openapi/miniapp/waybill/' + operation;
    let response;
    try {
      response = await http.request({
        method: operation === 'query' ? 'GET' : 'POST', url,
        timeout: options.timeoutMs || 5000, maxRedirects: 0,
        maxContentLength: 65536,
        ...(operation === 'query' ? { params: { sourceSystem: sync.source_system, thirdOrderNo: sync.third_order_no } } : {
          data: operation === 'push' ? sync.payload : { sourceSystem: sync.source_system, thirdOrderNo: sync.third_order_no, reason: sync.cancel_request.reason_detail || sync.cancel_request.reason_label || '用户取消' },
          headers: { 'Content-Type': 'application/json' }
        })
      });
    } catch (err) {
      // 不记录 axios 错误对象，它可能携带完整手机号和请求体。
      if (err.response?.data && typeof err.response.data === 'object') response = err.response;
      else throw Object.assign(businessError('物流平台连接失败，系统将稍后重试', 502), { retryable: true });
    }
    const body = response.data;
    if (!body || typeof body !== 'object' || typeof body.success !== 'boolean' || !Number.isFinite(Number(body.code))) {
      throw Object.assign(businessError('物流平台响应格式异常', 502), { retryable: true });
    }
    if (body.success !== true || ![200, 1002].includes(Number(body.code))) {
      const code = Number(body.code);
      const message = operation === 'cancel' && code === 1003 ? '运单已开始配送或已结束，请联系配送联系人' :
        operation === 'cancel' && code === 1001 ? '平台暂未找到运单，取消尚未确认，系统将继续核对' :
        code === 400 ? '物流平台参数校验失败，请联系管理员核对订单' : '物流平台处理失败，系统将稍后重试';
      throw Object.assign(businessError(message, code === 400 ? 400 : 409), { platformCode: code, retryable: code !== 400 && code !== 1003 });
    }
    return body;
  }

  async function run(id, operation, cancelInfo, force = false) {
    if (isPaused()) throw businessError('平台维护中', 503);
    const claimed = await claim(id, operation, cancelInfo, force);
    if (!claimed) return { skipped: true };
    if (claimed.local) {
      const data = publicOrder(claimed.order, options);
      if (claimed.changed) await notify(data);
      return { success: true, data };
    }
    const { token, order } = claimed;
    const sync = order.logistics;
    try {
      const body = await request(operation, sync);
      const result = body.result;
      if (operation === 'query' && result === null) throw Object.assign(businessError('平台暂未查到运单，保留原订单状态', 502), { retryable: true });
      if (!result || typeof result.waybillNo !== 'string' || !result.waybillNo.trim() ||
        (sync.waybill_no && result.waybillNo !== sync.waybill_no) ||
        (operation === 'query' && (result.sourceSystem !== sync.source_system || result.thirdOrderNo !== sync.third_order_no || typeof result.status !== 'string')) ||
        (operation === 'cancel' && result.status !== '已取消')) {
        throw Object.assign(businessError('物流平台返回的运单信息不匹配', 502), { retryable: true });
      }
      let transitioned = false;
      const data = await finish(id, token, (current, now) => {
        const before = current.status;
        const state = current.logistics;
        state.last_error = null;
        state.error_count = 0;
        state.next_attempt_at = new Date(new Date(now).getTime() + interval).toISOString();
        if (operation === 'push') {
          state.push_status = 'synced';
          state.waybill_no = result.waybillNo;
          state.pushed_at = now;
          state.platform_status = null;
          // 接收是同步事件，不增加主状态；待配送一直保留到平台开始配送。
          current.operator ||= {};
          current.operator.accepted_by = 'logistics';
          current.operator.accepted_at = now;
          current.timeline ||= [];
          current.timeline.push({ status: current.status, event: 'received', label: '物流平台已接收订单', time: now, operator: 'logistics' });
          current.updated_at = now;
        } else if (operation === 'query') {
          applyQueryResult(current, result, now);
        } else {
          state.waybill_no = result.waybillNo;
          state.platform_status = '已取消';
          state.last_synced_at = now;
          const info = state.cancel_request;
          changeState(current, 'cancelled', '已取消', now, info.cancelled_by);
          current.cancel_info = { ...info, cancelled_at: now };
          state.cancel_request = null;
        }
        transitioned = current.status !== before;
      });
      if (!data) throw Object.assign(businessError('订单同步结果仍在核对，请稍后查看', 409), { retryable: true });
      if (transitioned) await notify(data);
      return { success: true, data };
    } catch (err) {
      const message = err.status ? err.message : '物流同步结果暂未保存，系统将重新核对';
      await finish(id, token, (current, now) => {
        const state = current.logistics;
        state.last_error = message;
        state.error_count = (state.error_count || 0) + 1;
        state.next_attempt_at = new Date(new Date(now).getTime() + retryDelay(state.error_count)).toISOString();
        if (operation === 'push') state.push_status = err.retryable === false ? 'rejected' : 'failed';
        if (operation === 'cancel' && err.retryable === false) state.cancel_request = null;
      });
      log.warn('医疗物流同步未完成', { orderId: id, operation, code: err.platformCode || 'NETWORK' });
      if (operation === 'cancel') throw businessError(message, err.status || 502);
      return { success: false, message };
    }
  }

  async function push(id, force = false) {
    requireEnabled();
    return run(id, 'push', null, force);
  }

  async function cancel(id, info) {
    if (!info || String(info.reason_detail || info.reason_label || '').length > 500) throw businessError('取消原因不能超过500字', 400);
    return run(id, 'cancel', info);
  }

  async function tick() {
    if (ticking || !options.enabled || isPaused()) return;
    ticking = true;
    try {
      const orders = await readOrders();
      for (const order of orders) {
        if (isPaused()) break;
        const sync = order.logistics;
        if (!sync || ['completed', 'cancelled'].includes(publicOrder(order).status)) continue;
        if (new Date(sync.next_attempt_at).getTime() > new Date(clock()).getTime()) continue;
        if (sync.cancel_request) {
          try { await cancel(order.id, sync.cancel_request); } catch { /* 保留取消任务，下个周期重试 */ }
        } else if (['pending', 'failed', 'pushing'].includes(sync.push_status)) {
          await push(order.id);
        } else if (sync.push_status === 'synced' && !TERMINAL.has(sync.platform_status)) {
          await run(order.id, 'query');
        }
      }
    } catch {
      log.warn('医疗物流轮询暂不可用，将在下个周期重试');
    } finally {
      ticking = false;
    }
  }

  function start() {
    if (!options.enabled || timer || isPaused()) return;
    requireEnabled();
    void tick();
    timer = setInterval(() => { void tick(); }, interval);
    timer.unref?.();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { push, cancel, tick, start, stop, listSites, getRouteEnds };
}

module.exports = { createLogisticsService, prepareLogistics, publicOrder, completeOverdueOrders, formatShanghaiTime, parsePlatformTime, applyQueryResult, businessError, normalizeOrder };
