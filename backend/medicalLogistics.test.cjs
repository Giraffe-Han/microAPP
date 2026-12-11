// 全部使用虚构订单、内存存储与模拟 HTTP，不加载 .env、不连接真实数据库或物流平台。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const adapter = require('./medicalLogistics');
const { createLogisticsService, prepareLogistics, publicOrder, completeOverdueOrders, applyQueryResult, formatShanghaiTime, parsePlatformTime } = adapter;
const NOW = '2026-12-07T00:00:00.000Z';
const OPTIONS = { enabled: true, baseUrl: 'http://mock.invalid/logistics/', sourceSystem: 'TEST-ONLY', timeoutMs: 5000, pollIntervalMs: 60000, autoCompleteHours: 24 };
const clone = value => JSON.parse(JSON.stringify(value));
const quiet = { info() {}, warn() {}, error() {} };
const ok = (result = { waybillNo: 'TEST-WB-1' }, code = 200) => ({ data: { success: true, code, result } });
const fail = code => ({ data: { success: false, code, message: '外部原始信息不能展示', result: null } });
const cancelInfo = { cancelled_by: 'user', reason_label: '不需要了', reason_detail: '测试取消' };
const remote = (status, extra = {}) => ({ waybillNo: 'TEST-WB-1', sourceSystem: OPTIONS.sourceSystem, thirdOrderNo: 'DK202612070001', status, ...extra });
function order(overrides = {}) {
  return {
    id: 'order-1', order_no: 'DK202612070001', status: 'pending', status_label: '待配送',
    sender: { user_id: 'sender-1', name: '测试寄件人', phone: '10000000001', org: '测试机构甲' },
    receiver: { user_id: 'receiver-1', name: '测试收件人', phone: '10000000002', org: '测试机构乙' },
    route: { departure_name: '测试起点', arrival_name: '测试终点', distance_km: 12 },
    item: { type: 'sample', type_label: '检验样本', quantity: 3, unit: '箱', temp_requirement: ['refrigerated'], temp_labels: ['冷藏'] },
    urgency: 'urgent', created_at: '2026-12-06T23:00:00.000Z', updated_at: NOW,
    operator: { accepted_at: NOW }, timeline: [], ...overrides
  };
}
function prepared(overrides = {}) {
  const value = order(overrides);
  prepareLogistics(value, OPTIONS.sourceSystem, NOW, 37);
  return value;
}
function memoryStore(initial) {
  let data = clone(initial);
  let queue = Promise.resolve();
  return {
    read: async () => clone(data),
    mutate(change) {
      const pending = queue.then(() => {
        const snapshot = clone(data);
        const result = change(snapshot);
        assert.ok(!result || typeof result.then !== 'function', '原子回调必须同步');
        data = snapshot;
        return result === undefined ? undefined : clone(result);
      });
      queue = pending.catch(() => {});
      return pending;
    }
  };
}
function harness(initial = [prepared()], replies = [], overrides = {}) {
  const store = memoryStore(initial);
  const requests = [], warnings = [], notifications = [];
  let now = NOW;
  const http = { request: async request => {
    requests.push(clone(request));
    assert.match(request.url, /^http:\/\/mock\.invalid\//);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (typeof reply === 'function') return reply(request);
    assert.ok(reply, '测试必须提供明确的模拟响应');
    return reply;
  } };
  const make = () => createLogisticsService({
    options: { ...OPTIONS, ...overrides }, readOrders: store.read, mutateOrders: store.mutate, http,
    clock: () => now, log: { warn: (...args) => warnings.push(args) },
    onTransition: async value => notifications.push(value.status)
  });
  return { store, requests, warnings, notifications, service: make(), make, now: () => now,
    advance: (ms = 60000) => { now = new Date(new Date(now).getTime() + ms).toISOString(); } };
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
async function current(h) { return (await h.store.read())[0]; }

test('冻结确认时刻与公式估算时间，数量不当作重量，统一东八区', () => {
  const value = prepared();
  assert.equal(value.logistics.payload.thirdOrderNo, value.order_no);
  assert.equal(value.logistics.payload.expectStartTime, '2026-12-07 08:00:00');
  assert.equal(value.logistics.payload.expectEndTime, '2026-12-07 08:37:00');
  assert.equal(value.logistics.payload.orderTime, '2026-12-07 07:00:00');
  assert.equal(value.logistics.payload.tempControl, '冷藏');
  assert.equal(value.logistics.payload.urgency, '加急');
  assert.equal(value.logistics.payload.estWeightKg, undefined);
  value.item.weight_kg = 0.4;
  prepareLogistics(value, OPTIONS.sourceSystem, NOW, 37);
  assert.equal(value.logistics.payload.estWeightKg, 0.4);
  assert.equal(parsePlatformTime('2026-12-07 08:00:00'), NOW);
  assert.equal(parsePlatformTime('2026-02-30 08:00:00'), null);
  assert.equal(parsePlatformTime('2026-12-07T08:00:00'), null);
  assert.throws(() => formatShanghaiTime('bad'), /时间无效/);
  assert.throws(() => prepareLogistics(value, ' ', NOW, 37), /来源标识/);
  assert.throws(() => prepareLogistics(value, OPTIONS.sourceSystem, NOW, NaN), /时间无效/);
});

for (const code of [200, 1002]) {
  test(`推送 ${code} 保存关联运单，但不猜测配送状态`, async () => {
    const h = harness([prepared()], [ok({ waybillNo: 'TEST-WB-1', idempotent: code === 1002 }, code)]);
    assert.equal((await h.service.push('order-1')).success, true);
    const value = await current(h);
    assert.equal(value.status, 'pending');
    assert.equal(value.logistics.push_status, 'synced');
    assert.equal(value.logistics.waybill_no, 'TEST-WB-1');
    assert.equal(value.logistics.platform_status, null);
    assert.equal(h.requests[0].timeout, 5000);
    assert.equal(h.requests[0].maxRedirects, 0);
    assert.equal(h.requests[0].maxContentLength, 65536);
    assert.equal((await h.service.push('order-1', true)).skipped, true);
    assert.equal(h.requests.length, 1);
  });
}

test('响应丢失后重启补推，保持同一单号和计划快照；退避期间不重试', async () => {
  const h = harness([prepared()], [new Error('模拟超时'), ok({ waybillNo: 'TEST-WB-1' }, 1002)]);
  assert.equal((await h.service.push('order-1')).success, false);
  assert.equal((await current(h)).logistics.push_status, 'failed');
  await h.make().tick();
  assert.equal(h.requests.length, 1);
  h.advance();
  await h.make().tick();
  assert.deepEqual(h.requests[1].data, h.requests[0].data);
  assert.equal((await current(h)).logistics.push_status, 'synced');
  assert.equal((await current(h)).logistics.push_attempts, 2);
});

test('参数校验失败停止自动推送，只能管理员显式重试', async () => {
  const h = harness([prepared()], [fail(400), ok()]);
  const result = await h.service.push('order-1');
  assert.match(result.message, /参数校验/);
  assert.equal((await current(h)).logistics.push_status, 'rejected');
  h.advance(3600000);
  await h.service.tick();
  assert.equal(h.requests.length, 1);
  assert.equal((await h.service.push('order-1', true)).success, true);
});

test('业务响应异常、未知运单及身份不匹配都保留本地配送状态', async () => {
  const value = prepared({ status: 'delivering' });
  value.logistics.push_status = 'synced';
  const h = harness([value], [ok(null), ok(remote('已取消', { thirdOrderNo: 'WRONG' })), { data: 'bad' }, fail(1001)]);
  for (let i = 0; i < 4; i++) {
    h.advance(300000);
    await h.service.tick();
    const latest = await current(h);
    assert.equal(latest.status, 'delivering');
    assert.ok(latest.logistics.last_error);
    assert.equal(latest.logistics.lease, null);
  }
  assert.equal(h.requests[0].method, 'GET');
  assert.deepEqual(h.requests[0].params, { sourceSystem: OPTIONS.sourceSystem, thirdOrderNo: value.order_no });
});

test('配送中含降落时间不等于完成；平台完成直接已完成并停止终态轮询', async () => {
  const value = prepared();
  value.logistics.push_status = 'synced';
  const h = harness([value], [ok(remote('配送中', { aircraftNo: 'TEST-AIR', routeName: '测试航线', actualTakeoffTime: '2026-12-07 08:00:00', actualLandingTime: '2026-12-07 08:05:00' })), ok(remote('已完成'))]);
  await h.service.tick();
  assert.equal((await current(h)).status, 'delivering');
  assert.equal((await current(h)).logistics.aircraft_no, 'TEST-AIR');
  h.advance();
  await h.service.tick();
  const latest = await current(h);
  assert.equal(latest.status, 'completed');
  assert.equal(latest.completion_info.method, 'logistics');
  assert.equal(latest.operator.completed_at, '2026-12-07T00:01:00.000Z');
  assert.equal(latest.receipt_info, undefined);
  h.advance();
  await h.service.tick();
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.notifications, ['delivering', 'completed']);
});

for (const status of ['配送失败', '异常中断', '已取消']) {
  test(`平台终态 ${status} 映射且停止查询`, async () => {
    const value = prepared();
    value.logistics.push_status = 'synced';
    const h = harness([value], [ok(remote(status))]);
    await h.service.tick();
    const latest = await current(h);
    assert.equal(latest.status, status === '已取消' ? 'cancelled' : 'pending');
    if (status === '已取消') assert.equal(latest.cancel_info.cancel_stage, 'pending');
    else { assert.equal(latest.exception_info.label, status); assert.equal(latest.completion_info, undefined); }
    h.advance();
    await h.service.tick();
    assert.equal(h.requests.length, 1);
  });
}

test('未推送订单本地取消；重复取消幂等，不重复通知也不发 HTTP', async () => {
  const h = harness([prepared()], []);
  assert.equal((await h.service.cancel('order-1', cancelInfo)).success, true);
  assert.equal((await current(h)).logistics.push_status, 'cancelled');
  assert.equal((await h.service.cancel('order-1', cancelInfo)).success, true);
  await h.service.tick();
  assert.equal(h.requests.length, 0);
  assert.deepEqual(h.notifications, ['cancelled']);
});

for (const code of [200, 1002]) {
  test(`已尝试推送时，收到取消 ${code} 才改本地状态`, async () => {
    const value = prepared();
    value.logistics.push_attempts = 1;
    value.logistics.push_status = 'failed';
    const gate = deferred(), entered = deferred();
    const h = harness([value], [() => { entered.resolve(); return gate.promise; }]);
    const pending = h.service.cancel('order-1', cancelInfo);
    await entered.promise;
    assert.equal((await current(h)).status, 'pending');
    assert.ok((await current(h)).logistics.cancel_request);
    assert.equal(h.requests[0].data.thirdOrderNo, value.order_no);
    gate.resolve(ok({ waybillNo: 'TEST-WB-1', status: '已取消' }, code));
    assert.equal((await pending).success, true);
    assert.equal((await current(h)).status, 'cancelled');
    assert.equal((await current(h)).logistics.cancel_request, null);
  });
}

test('取消超时与不存在保留待核对任务，重启后仅重试取消不补推', async () => {
  const value = prepared();
  value.logistics.push_attempts = 1;
  value.logistics.push_status = 'failed';
  const h = harness([value], [new Error('超时'), fail(1001), ok({ waybillNo: 'TEST-WB-1', status: '已取消' }, 1002)]);
  await assert.rejects(h.service.cancel('order-1', cancelInfo), /连接失败/);
  h.advance();
  await h.make().tick();
  assert.equal((await current(h)).status, 'pending');
  assert.ok((await current(h)).logistics.cancel_request);
  h.advance(120000);
  await h.make().tick();
  assert.equal((await current(h)).status, 'cancelled');
  assert.ok(h.requests.every(r => r.url.endsWith('/cancel')));
});

test('取消不可取消 1003 清理取消意图，后续恢复查询；原始平台信息不泄漏', async () => {
  const value = prepared();
  value.logistics.push_status = 'synced';
  value.logistics.push_attempts = 1;
  const h = harness([value], [fail(1003), ok(remote('配送中'))]);
  await assert.rejects(h.service.cancel('order-1', cancelInfo), /联系配送联系人/);
  assert.equal((await current(h)).status, 'pending');
  assert.equal((await current(h)).logistics.cancel_request, null);
  assert.doesNotMatch(JSON.stringify(await current(h)), /外部原始信息/);
  h.advance();
  await h.service.tick();
  assert.equal((await current(h)).status, 'delivering');
});

test('取消待核对期间标记人工异常不丢弃取消任务', async () => {
  const value = prepared();
  value.logistics.push_status = 'synced'; value.logistics.push_attempts = 1;
  const h = harness([value], [fail(1001), ok({ waybillNo: 'TEST-WB-1', status: '已取消' })]);
  await assert.rejects(h.service.cancel('order-1', cancelInfo));
  await h.store.mutate(orders => { orders[0].status = 'exception'; orders[0].exception_info = { type: 'OTHER' }; });
  h.advance();
  await h.service.tick();
  assert.equal((await current(h)).status, 'cancelled');
});

test('跨实例租约避免重复推送和推送中取消；过期租约可恢复', async () => {
  const gate = deferred(), entered = deferred();
  const h = harness([prepared()], [() => { entered.resolve(); return gate.promise; }]);
  const push = h.service.push('order-1');
  await entered.promise;
  assert.equal((await h.make().push('order-1')).skipped, true);
  await assert.rejects(h.service.cancel('order-1', cancelInfo), /正在同步/);
  gate.resolve(ok());
  await push;
  assert.equal(h.requests.length, 1);
  const value = prepared();
  value.logistics.push_status = 'pushing'; value.logistics.push_attempts = 1;
  value.logistics.lease = { token: 'dead-process', expires_at: NOW, operation: 'push' };
  const recovered = harness([value], [ok({ waybillNo: 'TEST-WB-1' }, 1002)]);
  await recovered.service.tick();
  assert.equal((await current(recovered)).logistics.push_status, 'synced');
});

test('过期 HTTP 响应不能覆盖新租约结果，也不能误报取消成功', async () => {
  const value = prepared(); value.logistics.push_status = 'synced'; value.logistics.push_attempts = 1;
  const gate = deferred(), entered = deferred();
  const h = harness([value], [() => { entered.resolve(); return gate.promise; }, ok({ waybillNo: 'TEST-WB-1', status: '已取消' })]);
  const first = h.service.cancel('order-1', cancelInfo);
  const rejected = assert.rejects(first, /仍在核对/);
  await entered.promise;
  h.advance(61000);
  await h.make().tick();
  gate.resolve(ok({ waybillNo: 'TEST-WB-1', status: '已取消' }));
  await rejected;
  assert.equal((await current(h)).status, 'cancelled');
  assert.equal(h.notifications.length, 1);
});

test('查询期间签收、取消及人工异常不被晚响应回退；新订单不丢失', async () => {
  for (const status of ['completed', 'cancelled', 'exception']) {
    const value = prepared(); value.logistics.push_status = 'synced';
    const gate = deferred(), entered = deferred();
    const h = harness([value], [() => { entered.resolve(); return gate.promise; }]);
    const tick = h.service.tick();
    await entered.promise;
    await h.store.mutate(orders => {
      orders[0].status = status;
      if (status === 'exception') orders[0].exception_info = { type: 'WEATHER' };
      orders.push(order({ id: 'new-order', order_no: 'DK202612070002', status: 'pending' }));
    });
    gate.resolve(ok(remote('已完成')));
    await tick;
    assert.equal((await current(h)).status, status === 'exception' ? 'completed' : status);
    if (status === 'exception') assert.equal((await current(h)).exception_info.type, 'WEATHER');
    assert.equal((await h.store.read()).length, 2);
  }
});

test('旧送达记录直接兼容已完成，等待与异常不能靠24小时自动完成或伪造签收', () => {
  const delivered = prepared({ status: 'delivered', operator: { delivered_at: NOW } });
  const pending = prepared({ id: 'pending', status: 'pending', operator: { delivered_at: NOW } });
  const exception = prepared({ id: 'ex', status: 'exception', timeline: [{ status: 'delivering' }], operator: { delivered_at: NOW } });
  const values = [delivered, pending, exception];
  assert.equal(completeOverdueOrders(values, NOW), 1);
  assert.equal(delivered.status, 'completed');
  assert.equal(delivered.completion_info.method, 'legacy_delivery');
  assert.equal(delivered.receipt_info, undefined);
  assert.equal(delivered.operator.completed_by, undefined);
  assert.equal(completeOverdueOrders(values, '2026-12-09T00:00:00.000Z'), 0);
  assert.equal(pending.status, 'pending');
  assert.equal(exception.status, 'delivering');
  assert.ok(exception.exception_info);
});

test('平台完成直接同步已完成，对外响应隐藏请求快照和内部任务', () => {
  const value = prepared();
  applyQueryResult(value, remote('已完成'), NOW);
  value.logistics.cancel_request = cancelInfo;
  value.logistics.lease = { token: 'internal' };
  const view = publicOrder(value, { contactName: '测试联系人', contactPhone: '10000000003', autoCompleteHours: 48 });
  assert.equal(view.logistics.payload, undefined);
  assert.equal(view.logistics.lease, undefined);
  assert.equal(view.logistics.cancel_request, undefined);
  assert.equal(view.logistics.cancel_pending, true);
  assert.equal(view.auto_complete_hours, undefined);
  assert.equal(view.status, 'completed');
  assert.equal(view.receipt_info, undefined);
  assert.equal(view.logistics.contact_name, '测试联系人');
  assert.ok(value.logistics.payload);
});

test('开关关闭不发 HTTP；本地未推送订单仍可取消', async () => {
  const h = harness([prepared()], [], { enabled: false });
  await h.service.tick();
  await assert.rejects(h.service.push('order-1'), /尚未启用/);
  assert.equal((await h.service.cancel('order-1', cancelInfo)).success, true);
  assert.equal(h.requests.length, 0);
});

for (const status of ['配送失败', '异常中断']) {
  test(`${status} 在起飞前后保留有效进度，异常不生成完成或取消`, () => {
    for (const [local, takeoff, expected] of [
      ['pending', false, 'pending'], ['pending', true, 'delivering'], ['delivering', false, 'delivering']
    ]) {
      const value = prepared({ status: local });
      if (takeoff) value.logistics.actual_takeoff_time = NOW;
      applyQueryResult(value, remote(status), NOW);
      assert.equal(value.status, expected);
      assert.equal(value.exception_info.label, status);
      assert.equal(value.timeline.at(-1).event, 'exception');
      assert.equal(value.timeline.at(-1).status, expected);
      assert.equal(value.completion_info, undefined);
      assert.equal(value.cancel_info, undefined);
      assert.equal(value.receipt_info, undefined);
      if (takeoff) assert.equal(value.logistics.actual_takeoff_time, NOW);
    }
    const value = prepared();
    applyQueryResult(value, remote(status, { actualTakeoffTime: '2026-12-07 08:00:00' }), NOW);
    assert.equal(value.status, 'delivering');
  });
}

test('配送中不因平台待配送或未知状态回退，保留已同步起降时间', () => {
  const value = prepared();
  applyQueryResult(value, remote('配送中', { actualTakeoffTime: '2026-12-07 08:00:00', actualLandingTime: '2026-12-07 08:05:00' }), NOW);
  for (const status of ['待配送', '未识别的新状态']) {
    applyQueryResult(value, remote(status, { actualTakeoffTime: '无效时间' }), NOW);
    assert.equal(value.status, 'delivering');
    assert.equal(value.logistics.actual_takeoff_time, NOW);
    assert.equal(value.logistics.actual_landing_time, '2026-12-07T00:05:00.000Z');
  }
});

for (const status of ['completed', 'cancelled', 'delivered']) {
  test(`终态 ${status} 不被晚到平台进度、取消或异常响应回退`, () => {
    const value = prepared({ status, operator: { delivered_at: NOW }, receipt_info: { confirmed_at: NOW } });
    const before = publicOrder(value);
    for (const platform of ['待配送', '配送中', '已完成', '已取消', '配送失败', '异常中断']) {
      applyQueryResult(value, remote(platform), '2026-12-08T00:00:00.000Z');
      assert.equal(value.status, status === 'delivered' ? 'completed' : status);
      assert.deepEqual(value.receipt_info, before.receipt_info);
      assert.deepEqual(value.completion_info, before.completion_info);
      assert.equal(value.exception_info, undefined);
    }
  });
}

// 用 vm 注入依赖，只读取源代码，不加载配置或业务 JSON。
function loadSource(relative, mocks, extra = {}, append = '') {
  const filename = path.join(__dirname, relative);
  const sandbox = { module: { exports: {} }, __dirname: path.dirname(filename), console: quiet, URL,
    require: id => { if (!(id in mocks)) throw new Error(`测试禁止加载未隔离依赖：${id}`); return mocks[id]; }, ...extra };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + append, sandbox, { filename });
  return sandbox.module.exports;
}
function storageHarness(usePg = false, initial = []) {
  const file = path.join(__dirname, 'medical_orders.json');
  const files = new Map([[file, JSON.stringify(initial)]]);
  let pgData = clone(initial), queue = Promise.resolve(), failRename = false;
  const statements = [], writes = [];
  const mockFs = {
    existsSync: name => files.has(name),
    readFileSync: name => { assert.ok(files.has(name)); return files.get(name); },
    writeFileSync: (name, text) => { writes.push(name); files.set(name, text); },
    renameSync: (from, to) => { if (failRename) throw new Error('模拟原子替换失败'); files.set(to, files.get(from)); files.delete(from); }
  };
  const pg = {
    USE_POSTGRES: usePg,
    query: async () => ({ rows: [{ data: clone(pgData) }] }),
    withTransaction(work) {
      const run = queue.then(async () => {
        let snapshot = clone(pgData);
        const client = { query: async (sql, params) => {
          statements.push(sql);
          if (sql.startsWith('SELECT')) return { rows: [{ data: clone(snapshot) }] };
          if (sql.startsWith('UPDATE')) snapshot = JSON.parse(params[0]);
          return { rows: [] };
        } };
        const result = await work(client);
        pgData = snapshot;
        return result;
      });
      queue = run.catch(() => {});
      return run;
    }
  };
  mockFs.unlinkSync = name => { if (!files.delete(name)) throw Object.assign(new Error('不存在'), { code: 'ENOENT' }); };
  const mocks = { fs: mockFs, path, './db/pg': pg, './cache': { cache: {}, CacheKeys: {} }, './logger': { logger: quiet },
    './runtimePaths': { resolvePaths: () => ({ DATA_DIR: __dirname, release: false }), isMaintenance: () => false },
    './atomicJson': { atomicJson: (file, value) => require('./atomicJson').atomicJson(file, value, mockFs) } };
  const make = () => loadSource('storage.js', mocks);
  return { storage: make(), make, files, file, statements, writes, setPg: value => { pgData = value; }, setRenameFail: value => { failRename = value; } };
}
for (const pg of [false, true]) {
  test(`${pg ? 'PG 行锁' : 'JSON 串行原子替换'} 并发变更、回调回滚与失败后继续`, async () => {
    const h = storageHarness(pg, [order()]);
    await Promise.all(Array.from({ length: 20 }, (_, i) => h.storage.mutateMedicalOrdersDB(orders => { orders.push(order({ id: `new-${i}` })); })));
    assert.equal((await h.storage.readMedicalOrdersDB()).length, 21);
    await assert.rejects(h.storage.mutateMedicalOrdersDB(orders => { orders[0].status = 'cancelled'; throw new Error('回滚'); }), /回滚/);
    assert.equal((await h.storage.readMedicalOrdersDB())[0].status, 'pending');
    await assert.rejects(h.storage.mutateMedicalOrdersDB(async orders => { orders[0].status = 'completed'; }), /不能包含异步/);
    await h.storage.mutateMedicalOrdersDB(orders => { orders[0].status = 'delivering'; });
    assert.equal((await h.storage.readMedicalOrdersDB())[0].status, 'delivering');
    if (pg) assert.ok(h.statements.some(sql => sql.includes('FOR UPDATE')));
    else assert.ok(h.writes.every(name => name.endsWith('.tmp')));
  });
}

test('JSON 损坏、非数组和替换失败不能清空原订单；PG 历史字符串兼容', async () => {
  const h = storageHarness(false, [order()]);
  h.files.set(h.file, '{bad');
  await assert.rejects(h.storage.readMedicalOrdersDB());
  await assert.rejects(h.storage.mutateMedicalOrdersDB(orders => orders.push(order())));
  assert.equal(h.files.get(h.file), '{bad');
  h.files.set(h.file, '{}');
  await assert.rejects(h.storage.mutateMedicalOrdersDB(() => {}), /格式无效/);
  h.files.set(h.file, JSON.stringify([order()]));
  const before = h.files.get(h.file);
  h.setRenameFail(true);
  await assert.rejects(h.storage.mutateMedicalOrdersDB(orders => { orders[0].status = 'completed'; }), /替换失败/);
  assert.equal(h.files.get(h.file), before);
  h.setRenameFail(false);
  await h.storage.mutateMedicalOrdersDB(orders => { orders[0].status = 'delivering'; });
  const p = storageHarness(true);
  p.setPg(JSON.stringify([order()]));
  await p.storage.mutateMedicalOrdersDB(orders => { orders[0].status = 'delivering'; });
  assert.equal((await p.storage.readMedicalOrdersDB())[0].status, 'delivering');
  p.setPg({ wrong: true });
  await assert.rejects(p.storage.mutateMedicalOrdersDB(() => {}), /格式无效/);
});

test('PG 事务始终使用同一连接，成功提交、失败回滚并释放', async () => {
  const calls = [];
  const client = { query: async sql => calls.push(sql), release: () => calls.push('RELEASE') };
  const pg = loadSource('db/pg.js', { pg: { Pool: class { async connect() { return client; } } } }, { process: { env: { USE_POSTGRES: '1' } } });
  assert.equal(await pg.withTransaction(async connection => { assert.equal(connection, client); await connection.query('WORK'); return 42; }), 42);
  assert.deepEqual(calls, ['BEGIN', 'WORK', 'COMMIT', 'RELEASE']);
  calls.length = 0;
  await assert.rejects(pg.withTransaction(async () => { throw new Error('失败'); }), /失败/);
  assert.deepEqual(calls, ['BEGIN', 'ROLLBACK', 'RELEASE']);
});

function configWith(env = {}) {
  return loadSource('config.js', { crypto: {}, fs: { existsSync() { throw new Error('禁止访问密钥文件'); } }, path,
    './runtimePaths': { resolvePaths: () => ({ UPLOAD_DIR: '/synthetic/uploads' }) } }, {
    process: { env: { JWT_SECRET: 'test-only-not-a-real-secret-000000000000', ...env } }
  });
}
test('物流配置默认关闭，启用必须显式填地址和来源，拒绝非 HTTP 地址及凭据', () => {
  assert.equal(configWith().config.logistics.enabled, false);
  assert.throws(() => configWith({ LOGISTICS_ENABLED: '1' }).validateConfig(), /LOGISTICS_BASE_URL/);
  assert.throws(() => configWith({ LOGISTICS_ENABLED: '1', LOGISTICS_BASE_URL: OPTIONS.baseUrl }).validateConfig(), /LOGISTICS_SOURCE_SYSTEM/);
  for (const url of ['file:///test', 'http://name:secret@mock.invalid', 'http://mock.invalid?a=1', 'http://mock.invalid#part']) {
    assert.throws(() => configWith({ LOGISTICS_ENABLED: '1', LOGISTICS_BASE_URL: url, LOGISTICS_SOURCE_SYSTEM: 'TEST' }).validateConfig(), /HTTP\/HTTPS/);
  }
  const { config, validateConfig } = configWith({ LOGISTICS_ENABLED: '1', LOGISTICS_BASE_URL: OPTIONS.baseUrl, LOGISTICS_SOURCE_SYSTEM: ' TEST ', LOGISTICS_TIMEOUT_MS: '999999', LOGISTICS_POLL_INTERVAL_MS: 'Infinity', MEDICAL_AUTO_COMPLETE_HOURS: 'bad' });
  assert.equal(config.logistics.sourceSystem, 'TEST');
  assert.equal(config.logistics.timeoutMs, 15000);
  assert.equal(config.logistics.pollIntervalMs, 60000);
  assert.equal(config.logistics.autoCompleteHours, 24);
  assert.ok(validateConfig().warnings.some(message => message.includes('HTTP 无鉴权')));
});

const platformStart = { siteNo: 'site-1', name: '平台测试起点' };
const platformEnd = { siteNo: 'site-2', name: '平台测试终点' };
const platformRoute = { routeNo: '022', direction: 'FORWARD', routeName: '测试航线', lengthM: 4475.33 };
const platformEnds = () => ({ startSite: clone(platformStart), ends: [{ site: clone(platformEnd), routes: [clone(platformRoute)] }] });

function routesHarness(initial = [], enabled = true, replies = [], settings = {}) {
  const store = memoryStore(initial), handlers = new Map(), sms = [], requests = [], catalogRequests = [];
  let mutating = false;
  const certifications = settings.certifications || [
    { id: 'cert-1', user_id: 'sender-1', phone: '10000000001', status: 'approved' },
    { id: 'cert-2', user_id: 'receiver-1', phone: '10000000002', status: 'approved' }
  ];
  const router = {};
  for (const method of ['get', 'post', 'put', 'delete', 'patch']) router[method] = (url, ...fns) => handlers.set(`${method} ${url}`, fns.at(-1));
  const storage = {
    readMedicalOrdersDB: store.read,
    mutateMedicalOrdersDB: change => store.mutate(orders => {
      if (settings.failMutation) throw new Error('模拟订单保存失败');
      mutating = true;
      try { return change(orders); } finally { mutating = false; }
    }),
    readMedicalCertificationsDB: async () => clone(certifications),
    readMedicalPadsDB: async () => [
      { id: 'pad-1', name: '测试起点', latitude: 28, longitude: 120, enabled: true },
      { id: 'pad-2', name: '测试终点', latitude: 28.1, longitude: 120.1, enabled: true }
    ],
    readMedicalSmsLogsDB: async () => clone(sms),
    writeMedicalSmsLogsDB: async logs => { sms.splice(0, sms.length, ...clone(logs)); },
    readMedicalRatingsDB: async () => [], writeMedicalRatingsDB: async () => {}
  };
  const exported = loadSource('routes/medical.js', {
    express: { Router: () => router }, crypto: require('node:crypto'), '../logger': { logger: quiet }, '../storage': storage,
    '../middleware/auth': { authRequired() {}, permissionRequired: () => () => {} },
    '../permissions': { hasPermission: user => user.admin === true }, '../middleware/error': { asyncHandler: fn => fn },
    '../config': { config: { logistics: { ...OPTIONS, enabled, ...settings.options } } }, '../medicalLogistics': adapter,
    '../runtimePaths': { isMaintenance: () => settings.paused === true },
    axios: { request: async request => {
      assert.equal(mutating, false, 'HTTP 不得位于原子变更内');
      assert.match(request.url, /^http:\/\/mock\.invalid\//);
      if (/\/(site\/list|route\/ends)$/.test(request.url)) {
        catalogRequests.push(clone(request));
        let reply = settings.catalogReplies ? settings.catalogReplies.shift() :
          ok(request.url.endsWith('/site/list') ? [platformStart, platformEnd] : platformEnds());
        if (reply instanceof Error) throw reply;
        assert.ok(reply, '站点航线请求必须提供模拟响应');
        return typeof reply === 'function' ? reply(request) : reply;
      }
      const saved = (await store.read()).find(o => o.order_no === (request.data?.thirdOrderNo || request.params?.thirdOrderNo));
      assert.ok(saved?.logistics?.payload, '发请求前订单与快照已共同落库');
      requests.push(clone(request));
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      assert.ok(reply, '必须使用明确模拟响应');
      return typeof reply === 'function' ? reply(request) : reply;
    } }
  }, {}, '\nmodule.exports.checkOrderTimeouts = checkOrderTimeouts; module.exports.logisticsService = logisticsService;');
  async function call(method, url, { user = { id: 'admin-1', admin: true }, body = {}, id = 'order-1', query = {} } = {}) {
    const response = { statusCode: 200, data: null, status(code) { this.statusCode = code; return this; }, json(data) { this.data = clone(data); } };
    const handler = handlers.get(`${method} ${url}`);
    assert.ok(handler, `路由存在：${method} ${url}`);
    await handler({ params: { id }, user, body, query }, response);
    return response;
  }
  return { store, call, sms, requests, catalogRequests, ...exported };
}

const createBody = { sender_name: '测试寄件人', sender_phone: '10000000001', sender_org: '甲', receiver_name: '测试收件人', receiver_phone: '10000000002', receiver_org: '乙', departure_pad_id: 'pad-1', arrival_pad_id: 'pad-2', start_site_no: 'site-1', end_site_no: 'site-2', route_no: '022', direction: 'FORWARD', item_type: 'sample', item_quantity: 1, item_unit: '箱', temp_requirements: [], item_images: ['/test.png'], urgency: 'urgent' };
const createAsSender = { user: { id: 'sender-1' }, body: createBody };

test('下单即保存推送任务并自动推送，并发创建无重号且无需管理员确认', async () => {
  const h = routesHarness([], true, Array.from({ length: 12 }, (_, i) => ok({ waybillNo: `TEST-WB-${i}` })));
  const results = await Promise.all(Array.from({ length: 12 }, () => h.call('post', '/orders', createAsSender)));
  assert.ok(results.every(r => r.data.success && /正在推送/.test(r.data.message)));
  await flush();
  const values = await h.store.read();
  assert.equal(new Set(values.map(o => o.order_no)).size, 12);
  assert.equal(h.requests.length, 12);
  assert.equal(new Set(h.requests.map(r => r.data.thirdOrderNo)).size, 12);
  assert.ok(values.every(o => o.status === 'pending' && o.logistics.push_status === 'synced'));
  assert.ok(values.every(o => o.operator.accepted_by === 'logistics'));
  assert.ok(values.every(o => o.logistics.payload.thirdOrderNo === o.order_no));
  assert.ok(values.every(o => o.logistics.expected_start_time === o.created_at));
  assert.ok(values.every(o => o.timeline.at(-1).label === '物流平台已接收订单'));
  assert.ok(values.every(o => o.logistics.platform_status === null));
});

test('物流响应等待中下单仍返回成功，任务与快照先持久化，后台确认不可重建任务', async () => {
  const gate = deferred();
  const h = routesHarness([], true, [() => gate.promise]);
  const response = await h.call('post', '/orders', createAsSender);
  assert.equal(response.data.success, true);
  const id = response.data.data.id;
  const value = (await h.store.read())[0];
  assert.equal(value.status, 'pending');
  assert.equal(value.logistics.push_status, 'pushing');
  assert.equal(h.requests.length, 1);
  assert.equal(value.operator.accepted_by, null);
  await assert.rejects(h.call('post', '/orders/:id/accept', { id }), /无需后台确认/);
  await h.call('post', '/orders/:id/logistics/retry', { id });
  assert.equal(h.requests.length, 1);
  assert.deepEqual((await h.store.read())[0].logistics.payload, value.logistics.payload);
  gate.resolve(ok());
  await flush();
  assert.equal((await h.store.read())[0].status, 'pending');
  await assert.rejects(h.call('post', '/orders/:id/accept', { id }), /无需后台确认/);
});

test('自动推送超时不丢单，保留原单号重试；成功前不显示已确认', async () => {
  const h = routesHarness([], true, [new Error('模拟超时'), ok(undefined, 1002)]);
  const response = await h.call('post', '/orders', createAsSender);
  await flush();
  const value = (await h.store.read())[0];
  assert.equal(response.data.success, true);
  assert.equal(value.status, 'pending');
  assert.equal(value.logistics.push_status, 'failed');
  assert.equal(value.operator.accepted_by, null);
  assert.equal(value.timeline.length, 1);
  const retry = await h.call('post', '/orders/:id/logistics/retry', { id: value.id });
  assert.equal(retry.data.success, true);
  assert.deepEqual(h.requests[1].data, h.requests[0].data);
  assert.equal((await h.store.read()).length, 1);
  assert.equal((await h.store.read())[0].status, 'pending');
});

test('自动推送参数拒绝不丢单、不自动循环重试，管理员可重试待配送订单', async () => {
  const h = routesHarness([], true, [fail(400), ok()]);
  const response = await h.call('post', '/orders', createAsSender);
  await flush();
  const value = (await h.store.read())[0];
  assert.equal(response.data.success, true);
  assert.equal(value.status, 'pending');
  assert.equal(value.logistics.push_status, 'rejected');
  await h.logisticsService.tick();
  assert.equal(h.requests.length, 1);
  await assert.rejects(h.call('post', '/orders/:id/accept', { id: value.id }), /无需后台确认/);
  assert.equal((await h.call('post', '/orders/:id/logistics/retry', { id: value.id })).data.success, true);
  assert.equal((await h.store.read())[0].logistics.push_status, 'synced');
});

test('双方身份审核仍为下单前置条件，验证失败不落库也不推送', async () => {
  for (const certifications of [[], [
    { id: 'cert-1', user_id: 'sender-1', phone: '10000000001', status: 'approved' },
    { id: 'cert-2', user_id: 'receiver-1', phone: '10000000002', status: 'pending' }
  ]]) {
    const h = routesHarness([], true, [], { certifications });
    const response = await h.call('post', '/orders', createAsSender);
    assert.ok([400, 403].includes(response.statusCode));
    assert.equal(response.data.success, false);
    assert.equal((await h.store.read()).length, 0);
    assert.equal(h.requests.length, 0);
  }
});

test('订单提交或推送快照创建失败均无半成品订单或外部推送', async () => {
  for (const settings of [{ failMutation: true }, { options: { sourceSystem: '' } }]) {
    const h = routesHarness([], true, [], settings);
    await assert.rejects(h.call('post', '/orders', createAsSender));
    await flush();
    assert.equal((await h.store.read()).length, 0);
    assert.equal(h.requests.length, 0);
  }
});

test('开关关闭新订单不推送，返回明确说明，保留人工管理', async () => {
  const h = routesHarness([], false);
  const response = await h.call('post', '/orders', createAsSender);
  const value = (await h.store.read())[0];
  assert.equal(response.data.success, true);
  assert.match(response.data.message, /未启用/);
  assert.equal(value.status, 'pending');
  assert.equal(value.logistics, undefined);
  await h.call('post', '/orders/:id/deliver', { id: value.id });
  assert.equal((await h.store.read())[0].status, 'delivering');
  await h.call('post', '/orders/:id/complete', { id: value.id });
  assert.equal((await h.store.read())[0].status, 'completed');
  assert.equal(h.requests.length, 0);
});

test('维护期不查航线也不新建订单，恢复后仅补推已有持久化任务', async () => {
  const settings = { paused: true };
  const h = routesHarness([order({ id: 'legacy', order_no: 'LEGACY-ONLY', status: 'pending' }), prepared()], true, [ok()], settings);
  await assert.rejects(h.call('post', '/orders', createAsSender), /维护中/);
  assert.equal(h.requests.length, 0);
  assert.equal(h.catalogRequests.length, 0);
  assert.equal((await h.store.read()).length, 2);
  settings.paused = false;
  await h.logisticsService.tick();
  assert.equal(h.requests.length, 1);
  const latest = await h.store.read();
  assert.equal(latest[0].logistics, undefined);
  assert.equal(latest[0].status, 'pending');
  assert.equal(latest[1].status, 'pending');
});

test('旧确认和取件接口拒绝操作，不产生旧状态或补推历史订单', async () => {
  const h = routesHarness([order({ status: 'accepted' })], true);
  for (const action of ['accept', 'pickup']) await assert.rejects(h.call('post', `/orders/:id/${action}`), /无需后台确认/);
  assert.equal((await h.store.read())[0].status, 'accepted');
  assert.equal((await h.store.read())[0].logistics, undefined);
  await h.logisticsService.tick();
  assert.equal(h.requests.length, 0);
  const view = await h.call('get', '/orders/:id');
  assert.equal(view.data.data.status, 'pending');
});

test('自动接收后仍待配送，平台配送与完成同步无需管理员，签收独立记录', async () => {
  const value = prepared({ status: 'pending', operator: {}, timeline: [{ status: 'pending', label: '待配送', time: NOW }] });
  const h = harness([value], [ok(), ok(remote('配送中')), ok(remote('已完成'))]);
  await h.service.push(value.id);
  assert.equal((await current(h)).status, 'pending');
  h.advance();
  await h.service.tick();
  assert.equal((await current(h)).status, 'delivering');
  h.advance();
  await h.service.tick();
  assert.equal((await current(h)).status, 'completed');
  assert.deepEqual(h.notifications, ['delivering', 'completed']);
  const routes = routesHarness(await h.store.read());
  await routes.call('post', '/orders/:id/confirm-receipt', { user: { id: 'receiver-1' } });
  assert.equal((await routes.store.read())[0].completion_info.method, 'logistics');
  assert.equal((await routes.store.read())[0].receipt_info.confirmed_by, 'receiver-1');
});

test('自动推送返回前管理员标记异常，晚响应不得回退人工异常', async () => {
  const gate = deferred();
  const h = routesHarness([], true, [() => gate.promise]);
  const response = await h.call('post', '/orders', createAsSender);
  await h.call('post', '/orders/:id/exception', { id: response.data.data.id, body: { exception_type: 'WEATHER', description: '测试天气异常' } });
  gate.resolve(ok());
  await flush();
  const value = (await h.store.read())[0];
  assert.equal(value.status, 'pending');
  assert.equal(value.exception_info.type, 'WEATHER');
  assert.equal(value.logistics.push_status, 'synced');
  assert.equal(value.operator.accepted_by, 'logistics');
  assert.equal(value.timeline.filter(t => t.event === 'exception').length, 1);
  assert.equal(value.timeline.filter(t => t.event === 'received').length, 1);
});

test('自动推送成功后管理员仍可取消，不把物流取消当作本地操作', async () => {
  const h = routesHarness([], true, [ok(), ok({ waybillNo: 'TEST-WB-1', status: '已取消' })]);
  const response = await h.call('post', '/orders', createAsSender);
  await flush();
  const cancelled = await h.call('post', '/orders/:id/cancel', { id: response.data.data.id, body: { reason_type: 'other', reason_detail: '管理员测试取消' } });
  assert.equal(cancelled.data.success, true);
  assert.equal(cancelled.data.data.status, 'cancelled');
  assert.equal(h.requests.length, 2);
  assert.match(h.requests[1].url, /\/cancel$/);
  assert.equal((await h.store.read())[0].cancel_info.cancelled_by, 'admin');
});

test('待配送物流订单超时提示接收异常，不再提示等待后台确认', async () => {
  const h = routesHarness([prepared({ status: 'pending', created_at: NOW })]);
  await h.checkOrderTimeouts();
  const timeline = (await h.store.read())[0].timeline;
  assert.ok(timeline.some(t => t.label === '物流平台接收超时提醒'));
  assert.ok(!timeline.some(t => t.label === '待确认超时提醒'));
});

test('管理端自动推送订单不显示确认入口，待配送失败允许重试且保留取消异常操作', () => {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/h5/src/views/admin/medical/OrderList.vue'), 'utf8');
  assert.match(source, /v-if="order.status === 'pending' && !order.logistics"/);
  assert.match(source, /v-if="currentOrder.status === 'pending' && !currentOrder.logistics"/);
  assert.match(source, /@click="handleCancel\(order\)"/);
  assert.match(source, /@click="handleException\(order\)"/);
  const h = adminView({});
  assert.equal(h.canRetry({ status: 'pending', logistics: { push_status: 'failed' } }), true);
  assert.equal(h.canRetry({ status: 'pending', logistics: { push_status: 'rejected' } }), true);
  assert.equal(h.canRetry({ status: 'pending', logistics: { push_status: 'pushing' } }), false);
  assert.equal(h.canRetry({ status: 'pending', logistics: { push_status: 'failed', cancel_pending: true } }), false);
});

test('关闭对接时保留人工操作，已接入订单不能手工覆盖配送状态', async () => {
  const legacy = routesHarness([order({ status: 'pending' })], false);
  await legacy.call('post', '/orders/:id/deliver');
  assert.equal((await legacy.store.read())[0].status, 'delivering');
  await legacy.call('post', '/orders/:id/complete');
  assert.equal((await legacy.store.read())[0].status, 'completed');
  assert.equal(legacy.requests.length, 0);
  const integrated = routesHarness([prepared()]);
  for (const action of ['deliver', 'delivered', 'complete']) {
    await assert.rejects(integrated.call('post', `/orders/:id/${action}`), /物流平台同步/);
  }
});

test('取消路由检查身份；失败不报告取消成功，成功后双方模拟通知', async () => {
  const value = prepared(); value.logistics.push_attempts = 1; value.logistics.push_status = 'synced';
  const h = routesHarness([value], true, [fail(1003), ok({ waybillNo: 'TEST-WB-1', status: '已取消' })]);
  await assert.rejects(h.call('post', '/orders/:id/cancel', { user: { id: 'other' } }), /无权/);
  await assert.rejects(h.call('post', '/orders/:id/cancel'), /联系配送联系人/);
  assert.equal((await h.store.read())[0].status, 'pending');
  const success = await h.call('post', '/orders/:id/cancel');
  assert.equal(success.data.success, true);
  assert.equal(success.data.data.status, 'cancelled');
  assert.equal(h.sms.filter(log => log.template_key === 'order_cancelled').length, 2);
});

test('签收仅收件人可操作且幂等，不改完成来源；异常不会按时间变成完成', async () => {
  const value = prepared({ status: 'completed', operator: { completed_at: NOW, completed_by: 'logistics' }, completion_info: { method: 'logistics', completed_at: NOW } });
  const h = routesHarness([value]);
  for (const user of [{ id: 'admin-1', admin: true }, { id: 'sender-1' }]) {
    await assert.rejects(h.call('post', '/orders/:id/confirm-receipt', { user }), /只有收件人/);
  }
  await h.call('post', '/orders/:id/confirm-receipt', { user: { id: 'receiver-1' } });
  const signed = (await h.store.read())[0];
  await h.call('post', '/orders/:id/confirm-receipt', { user: { id: 'receiver-1' } });
  assert.deepEqual((await h.store.read())[0].receipt_info, signed.receipt_info);
  assert.equal((await h.store.read())[0].timeline.length, 1);
  assert.equal(signed.status, 'completed');
  assert.equal(signed.completion_info.method, 'logistics');
  assert.equal(signed.operator.completed_at, NOW);
  assert.equal(signed.operator.completed_by, 'logistics');
  assert.equal(signed.receipt_info.confirmed_by, 'receiver-1');
  const ex = routesHarness([prepared({ status: 'delivering', created_at: '2026-12-01T00:00:00.000Z' })]);
  await ex.call('post', '/orders/:id/exception', { body: { exception_type: 'OTHER', description: '测试异常' } });
  await ex.checkOrderTimeouts();
  assert.equal((await ex.store.read())[0].status, 'delivering');
  assert.equal((await ex.store.read())[0].completion_info, undefined);
  await assert.rejects(ex.call('post', '/orders/:id/confirm-receipt', { user: { id: 'receiver-1' } }), /不可签收/);
});

test('旧送达订单按四状态展示，读取和定时任务不批量改库，不暴露内部快照', async () => {
  const value = prepared({ status: 'delivered', operator: { delivered_at: '2026-12-01T00:00:00.000Z' } });
  const h = routesHarness([value]);
  await h.checkOrderTimeouts();
  const latest = (await h.store.read())[0];
  assert.equal(latest.status, 'delivered');
  assert.equal(latest.completion_info, undefined);
  assert.equal(latest.receipt_info, undefined);
  for (const [url, user] of [['/orders', { id: 'admin-1', admin: true }], ['/orders/my', { id: 'sender-1' }], ['/orders/received', { id: 'receiver-1' }]]) {
    const response = await h.call('get', url, { user });
    assert.equal(response.data.data[0].logistics.payload, undefined);
  }
  const detail = await h.call('get', '/orders/:id', { user: { id: 'sender-1' } });
  assert.equal(detail.data.data.logistics.payload, undefined);
  assert.equal(h.sms.filter(log => log.template_key === 'order_completed').length, 0);
});

for (const [url, user] of [['/orders', { id: 'admin-1', admin: true }], ['/orders/my', { id: 'sender-1' }], ['/orders/received', { id: 'receiver-1' }]]) {
  test(`${url} 四状态筛选、分页和历史兼容一致，读取不改原数据`, async () => {
    const values = [
      order({ id: 'pending', timeline: [{ status: 'pending', label: '待接单' }] }),
      order({ id: 'accepted', status: 'accepted', status_label: '已确认', timeline: [{ status: 'accepted', label: '已确认' }] }),
      order({ id: 'pickup', status: 'pickup', status_label: '待取件', timeline: [{ status: 'pickup', label: '待取件' }] }),
      order({ id: 'delivering', status: 'delivering' }),
      order({ id: 'delivered', status: 'delivered', operator: { delivered_at: NOW } }),
      order({ id: 'completed', status: 'completed' }),
      order({ id: 'cancelled', status: 'cancelled' }),
      order({ id: 'ex-pending', status: 'exception', timeline: [{ status: 'accepted' }, { status: 'exception', label: '历史异常' }] }),
      order({ id: 'ex-delivering', status: 'exception', timeline: [{ status: 'delivering' }, { status: 'exception', label: '历史异常' }] })
    ];
    const h = routesHarness(values);
    const labels = { pending: '待配送', delivering: '配送中', completed: '已完成', cancelled: '已取消' };
    for (const [status, count] of [['pending', 4], ['delivering', 2], ['completed', 2], ['cancelled', 1]]) {
      const response = await h.call('get', url, { user, query: { status } });
      assert.equal(response.data.total, count);
      assert.ok(response.data.data.every(o => o.status === status && o.status_label === labels[status]));
      assert.ok(response.data.data.every(o => o.timeline.every(t => Object.hasOwn(labels, t.status))));
      if (url === '/orders') assert.equal(response.data.pendingCount, 4);
    }
    const first = await h.call('get', url, { user, query: { status: 'pending', page: 1, limit: 2 } });
    const second = await h.call('get', url, { user, query: { status: 'pending', page: 2, limit: 2 } });
    assert.equal(first.data.total, 4);
    assert.equal(second.data.total, 4);
    assert.equal(first.data.data.length, 2);
    assert.equal(second.data.data.length, 2);
    assert.equal(new Set([...first.data.data, ...second.data.data].map(o => o.id)).size, 4);
    const all = await h.call('get', url, { user });
    assert.equal(all.data.total, 9);
    assert.ok(all.data.data.every(o => Object.hasOwn(labels, o.status)));
    assert.ok(all.data.data.filter(o => o.id.startsWith('ex-')).every(o => o.exception_info));
    assert.equal(all.data.data.find(o => o.id === 'delivered').receipt_info, undefined);
    assert.deepEqual(await h.store.read(), values);
    assert.equal(h.requests.length, 0);
  });
}

test('人工与平台异常双向保留，主状态继续同步完成且不伪造签收', async () => {
  for (const first of ['admin', 'logistics']) {
    const value = prepared();
    if (first === 'logistics') applyQueryResult(value, remote('配送失败'), NOW);
    const h = routesHarness([value]);
    await h.call('post', '/orders/:id/exception', { body: { exception_type: 'WEATHER', description: '人工原因保留' } });
    await h.store.mutate(values => {
      if (first === 'admin') applyQueryResult(values[0], remote('异常中断'), NOW);
      applyQueryResult(values[0], remote('配送中'), NOW);
      applyQueryResult(values[0], remote('已完成'), NOW);
    });
    const latest = (await h.store.read())[0];
    assert.equal(latest.status, 'completed');
    assert.equal(latest.exception_info.type, 'WEATHER');
    assert.equal(latest.exception_info.description, '人工原因保留');
    assert.equal(latest.logistics.exception_info.type, 'LOGISTICS');
    assert.equal(latest.completion_info.method, 'logistics');
    assert.equal(latest.receipt_info, undefined);
    await assert.rejects(h.call('post', '/orders/:id/exception', { body: { exception_type: 'OTHER' } }), /不可标记异常/);
  }
});

test('无物流历史异常单可继续人工配送，单笔操作兼容不影响其他旧订单', async () => {
  const h = routesHarness([order({ status: 'exception', exception_info: { type: 'LOGISTICS', label: '历史异常' } }), order({ id: 'untouched', status: 'accepted' })]);
  await h.call('post', '/orders/:id/exception', { body: { exception_type: 'OTHER', description: '核对历史异常' } });
  assert.equal((await h.store.read())[0].status, 'pending');
  assert.equal((await h.store.read())[0].logistics, undefined);
  await h.call('post', '/orders/:id/deliver');
  await h.call('post', '/orders/:id/delivered');
  const values = await h.store.read();
  assert.equal(values[0].status, 'completed');
  assert.equal(values[0].completion_info.method, 'admin');
  assert.equal(values[1].status, 'accepted');
  assert.equal(h.requests.length, 0);
});

test('管理端只有四状态筛选，异常统计独立于配送进度', () => {
  const h = adminView({});
  assert.deepEqual(clone(h.statusOptions), [
    { text: '全部状态', value: '' }, { text: '待配送', value: 'pending' },
    { text: '配送中', value: 'delivering' }, { text: '已完成', value: 'completed' }, { text: '已取消', value: 'cancelled' }
  ]);
  h.orders.value = [order(), order({ status: 'delivering', exception_info: { type: 'WEATHER' } }), order({ status: 'completed', logistics: { exception_info: { type: 'LOGISTICS' } } }), order({ status: 'cancelled' })];
  h.computeStats();
  assert.equal(h.stats.pending, 1);
  assert.equal(h.stats.delivering, 1);
  assert.equal(h.stats.exception, 2);
  for (const status of ['delivering', 'completed', 'cancelled']) {
    assert.equal(h.canRetry({ status, logistics: { push_status: 'failed' } }), false);
    assert.equal(h.canCancel({ status }), false);
  }
});

test('前端详情请求代次隔离，晚到旧请求不能覆盖新订单', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/h5/src/stores/medical.js'), 'utf8')
    .replace(/^import .*$/gm, '').replace('export const useMedicalStore', 'const useMedicalStore');
  const gates = [deferred(), deferred()];
  const sandbox = { module: { exports: {} }, defineStore: (_name, definition) => definition, axios: { get: () => gates.shift().promise }, console: quiet };
  const firstGate = gates[0], secondGate = gates[1];
  vm.runInNewContext(source + '\nmodule.exports = useMedicalStore;', sandbox);
  const definition = sandbox.module.exports;
  const store = { ...definition.state(), ...definition.actions };
  const first = store.fetchOrderDetail('old'), second = store.fetchOrderDetail('new');
  secondGate.resolve({ data: { success: true, data: { id: 'new' } } });
  await second;
  firstGate.resolve({ data: { success: true, data: { id: 'old' } } });
  await first;
  assert.equal(store.currentOrder.id, 'new');
});

test('不同存储实例通过 PG 短事务协作，不依赖单个进程内队列', async () => {
  const h = storageHarness(true, [order()]);
  const second = h.make();
  await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? h.storage : second).mutateMedicalOrdersDB(orders => {
    orders.push(order({ id: `instance-${i}` }));
  })));
  assert.equal((await second.readMedicalOrdersDB()).length, 21);
});

test('取消返回的运单号或状态不匹配时不误报成功', async () => {
  const value = prepared();
  value.logistics.push_status = 'synced'; value.logistics.push_attempts = 1; value.logistics.waybill_no = 'TEST-WB-1';
  const h = harness([value], [ok({ waybillNo: 'OTHER-WB', status: '已取消' }), ok({ waybillNo: 'TEST-WB-1', status: '待配送' })]);
  await assert.rejects(h.service.cancel('order-1', cancelInfo), /不匹配/);
  assert.equal((await current(h)).status, 'pending');
  h.advance();
  await h.service.tick();
  assert.equal((await current(h)).status, 'pending');
  assert.ok((await current(h)).logistics.cancel_request);
});

test('状态通知失败不会回滚已经成功的物流同步', async () => {
  const value = prepared(); value.logistics.push_status = 'synced';
  const h = harness([value], [ok(remote('已完成'))]);
  const service = createLogisticsService({ options: OPTIONS, readOrders: h.store.read, mutateOrders: h.store.mutate,
    http: { request: async () => ok(remote('已完成')) }, clock: () => NOW, log: quiet,
    onTransition: async () => { throw new Error('模拟通知失败'); } });
  await service.tick();
  assert.equal((await current(h)).status, 'completed');
  assert.equal((await current(h)).logistics.last_error, null);
});

test('后台重试参数校验失败提示核对订单，不误导为自动重试', async () => {
  const h = routesHarness([prepared()], true, [fail(400)]);
  const response = await h.call('post', '/orders/:id/logistics/retry');
  assert.equal(response.data.success, false);
  assert.match(response.data.message, /参数校验失败.*核对订单/);
  assert.doesNotMatch(response.data.message, /系统将.*重试/);
  assert.equal((await h.store.read())[0].status, 'pending');
  assert.equal((await h.store.read())[0].logistics.push_status, 'rejected');
});

test('同一轮询服务不重入，推送失败按 60/120/240/300 秒退避', async () => {
  const h = harness([prepared()], Array.from({ length: 4 }, () => new Error('模拟超时')));
  for (const delay of [60000, 120000, 240000, 300000]) {
    await h.service.tick();
    const latest = await current(h);
    assert.equal(latest.logistics.push_status, 'failed');
    assert.equal(new Date(latest.logistics.next_attempt_at).getTime() - new Date(h.now()).getTime(), delay);
    // 推进至下一次应执行时刻前 1ms，不得提前发请求。
    const count = h.requests.length;
    h.advance(delay - 1);
    await h.service.tick();
    assert.equal(h.requests.length, count);
    h.advance(1);
  }
  assert.equal(h.requests.length, 4);
  const gate = deferred(), entered = deferred();
  const serialized = harness([prepared()], [() => { entered.resolve(); return gate.promise; }]);
  const first = serialized.service.tick();
  await entered.promise;
  await serialized.service.tick();
  assert.equal(serialized.requests.length, 1);
  gate.resolve(ok());
  await first;
});

test('取消原因超限不产生取消任务，旧48小时配置不再自动完成待配送或配送中订单', async () => {
  const h = harness([prepared()]);
  await assert.rejects(h.service.cancel('order-1', { ...cancelInfo, reason_detail: '字'.repeat(501) }), /500字/);
  assert.equal((await current(h)).status, 'pending');
  assert.equal((await current(h)).logistics.cancel_request, null);
  for (const status of ['pending', 'delivering']) {
    const value = prepared({ status, operator: { delivered_at: NOW } });
    assert.equal(completeOverdueOrders([value], '2026-12-09T00:00:00.000Z', 48), 0);
    assert.equal(value.status, status);
    assert.equal(value.completion_info, undefined);
    assert.equal(value.receipt_info, undefined);
  }
});

function adminView(http) {
  const filename = path.join(__dirname, '../frontend/h5/src/views/admin/medical/OrderList.vue');
  const source = fs.readFileSync(filename, 'utf8').match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '');
  const timers = new Map(), listeners = new Map(), watches = [], messages = [];
  let mount, unmount, timerId = 0;
  const document = { hidden: false, addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name) };
  const sandbox = { module: { exports: {} }, axios: http, ref: value => ({ value }), reactive: value => value,
    onMounted: callback => { mount = callback; }, onBeforeUnmount: callback => { unmount = callback; }, watch: (value, callback) => watches.push(callback),
    showSuccessToast: message => messages.push(message), showFailToast: message => messages.push(message), showConfirmDialog: async () => {},
    document, setInterval: (callback, interval) => { timers.set(++timerId, { callback, interval }); return timerId; }, clearInterval: id => timers.delete(id) };
  vm.runInNewContext(source + '\nmodule.exports = { orders, currentOrder, detailVisible, filters, fetchOrders, loadMore, showDetail, refreshDetail, canRetry, canCancel, handleDeliver, handleComplete, handleRetry, handleCancel, statusOptions, stats, computeStats };', sandbox);
  return { ...sandbox.module.exports, mount: () => mount(), unmount: () => unmount(), timers, listeners, document, watches, messages };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test('管理端列表与详情只查询我方，60/15 秒刷新并在卸载时清理', async () => {
  const requests = [];
  const h = adminView({ get: async (url, config) => {
    requests.push({ url, config });
    return url === '/api/medical/orders' ? { data: { success: true, data: [order()], total: 1 } } : { data: { success: true, data: order() } };
  } });
  h.mount();
  await flush();
  h.showDetail(order());
  await flush();
  assert.deepEqual([...h.timers.values()].map(t => t.interval), [60000, 15000]);
  for (const timer of h.timers.values()) timer.callback();
  await flush();
  assert.ok(requests.every(r => r.url.startsWith('/api/medical/')));
  assert.equal(requests[0].config.params.limit, 20);
  h.document.hidden = true;
  const count = requests.length;
  for (const timer of h.timers.values()) timer.callback();
  await flush();
  assert.equal(requests.length, count);
  h.unmount();
  assert.equal(h.timers.size, 0);
  assert.equal(h.listeners.size, 0);
});

test('管理端筛选和切换详情时，旧响应不会覆盖新页面；卸载后不再更新', async () => {
  const a = deferred(), b = deferred(), detailA = deferred(), detailB = deferred();
  const replies = [a, b, detailA, detailB];
  const h = adminView({ get: () => replies.shift().promise });
  const first = h.fetchOrders();
  h.filters.keyword = '新筛选';
  const second = h.fetchOrders();
  b.resolve({ data: { success: true, data: [order({ id: 'new' })], total: 1 } });
  await second;
  a.resolve({ data: { success: true, data: [order({ id: 'old' })], total: 1 } });
  await first;
  assert.equal(h.orders.value[0].id, 'new');
  h.showDetail(order({ id: 'detail-old' }));
  h.showDetail(order({ id: 'detail-new' }));
  detailB.resolve({ data: { success: true, data: order({ id: 'detail-new', status: 'delivering' }) } });
  await flush();
  detailA.resolve({ data: { success: true, data: order({ id: 'detail-old' }) } });
  await flush();
  assert.equal(h.currentOrder.value.id, 'detail-new');
  assert.equal(h.currentOrder.value.status, 'delivering');
  h.unmount();
  assert.equal(h.canRetry({ status: 'pending', logistics: { push_status: 'failed' } }), true);
  assert.equal(h.canRetry({ status: 'pending', logistics: { push_status: 'failed', cancel_pending: true } }), false);
  assert.equal(h.canCancel({ status: 'pending', logistics: { platform_status: '配送中' } }), false);
});

test('管理端展示配送、推送及取消的真实处理结果，不再调用确认接口', async () => {
  const requests = [];
  const h = adminView({
    get: async () => ({ data: { success: true, data: [order()], total: 1 } }),
    post: async (url, body) => {
      requests.push({ url, body });
      if (url.endsWith('/cancel')) throw { response: { data: { message: '取消结果待核对' } } };
      const message = url.endsWith('/deliver') ? '配送中' : url.endsWith('/complete') ? '已完成' : '推送成功';
      return { data: { success: true, message } };
    }
  });
  await h.handleDeliver(order());
  await h.handleComplete(order({ status: 'delivering' }));
  await h.handleRetry(prepared());
  await h.handleCancel(order());
  assert.deepEqual(h.messages, ['配送中', '已完成', '推送成功', '取消结果待核对']);
  assert.ok(requests[2].url.endsWith('/logistics/retry'));
  assert.equal(requests[3].body.reason_detail, '后台管理员取消订单');
  assert.ok(requests.every(r => !r.url.endsWith('/accept') && !r.url.endsWith('/pickup')));
});

test('下单站点代理与本地管理分离，平台编号原样保留且不写业务库', async () => {
  const h = routesHarness();
  const sites = await h.call('get', '/delivery/sites');
  assert.equal(sites.data.data.mode, 'platform');
  assert.equal(sites.data.data.sites[0].siteNo, 'site-1');
  const ends = await h.call('get', '/delivery/ends', { query: { start_site_no: 'site-1' } });
  assert.equal(ends.data.data.ends[0].routes[0].routeNo, '022');
  assert.equal(h.catalogRequests.length, 2);
  assert.equal(h.catalogRequests[0].method, 'GET');
  assert.equal(h.catalogRequests[0].maxRedirects, 0);
  assert.equal(h.catalogRequests[0].timeout, 5000);
  assert.deepEqual(h.catalogRequests[1].params, { startSiteNo: 'site-1' });
  assert.equal((await h.store.read()).length, 0);
  assert.equal(h.requests.length, 0);
});

test('物流关闭下单用本地站点，平台航线代理不发任何网络', async () => {
  const h = routesHarness([], false);
  const sites = await h.call('get', '/delivery/sites');
  assert.equal(sites.data.data.mode, 'local');
  assert.equal(sites.data.data.sites[0].id, 'pad-1');
  await assert.rejects(h.call('get', '/delivery/ends', { query: { start_site_no: 'site-1' } }), /尚未启用/);
  assert.equal(h.catalogRequests.length, 0);
  const estimate = await h.call('get', '/orders/estimate', { query: createBody });
  assert.ok(estimate.data.data.distance_km > 10);
  assert.equal(h.catalogRequests.length, 0);
});

test('平台无效或停用起点返回空列表，不能据此创建订单', async () => {
  const empty = { startSite: null, ends: [] };
  const h = routesHarness([], true, [], { catalogReplies: [ok(empty), ok(empty)] });
  assert.deepEqual((await h.call('get', '/delivery/ends', { query: { start_site_no: 'site-1' } })).data.data.ends, []);
  await assert.rejects(h.call('post', '/orders', createAsSender), /航线已失效/);
  assert.equal((await h.store.read()).length, 0);
  assert.equal(h.requests.length, 0);
});

test('新订单先核验平台组合，冻结编号方向和名称，航线长度用于估算', async () => {
  const h = routesHarness([], true, [ok()]);
  const response = await h.call('post', '/orders', { ...createAsSender, body: { ...createBody, departure_name: '伪造名称', distance_km: 1, length_m: 1 } });
  await flush();
  assert.equal(response.data.success, true);
  const value = (await h.store.read())[0];
  assert.deepEqual(h.catalogRequests[0].params, { startSiteNo: 'site-1' });
  assert.equal(value.route.departure_pad_id, null);
  assert.equal(value.route.departure_name, '平台测试起点');
  assert.equal(value.route.arrival_name, '平台测试终点');
  assert.equal(value.route.length_m, 4475.33);
  assert.equal(value.route.distance_km, 4.5);
  assert.equal(value.logistics.payload.routeNo, '022');
  assert.equal(value.logistics.payload.direction, 'FORWARD');
  assert.equal(value.logistics.payload.startSiteNo, 'site-1');
  assert.equal(value.logistics.payload.endSiteNo, 'site-2');
  assert.equal(new Date(value.logistics.expected_end_time) - new Date(value.logistics.expected_start_time), 29 * 60000);
  assert.equal(value.status, 'pending');
});

test('平台估算按原始航线长度，拒绝客户端提供的虚构距离', async () => {
  const h = routesHarness();
  const response = await h.call('get', '/orders/estimate', { query: { ...createBody, length_m: 1, distance_km: 1 } });
  assert.deepEqual(response.data.data, { distance_km: 4.5, estimated_minutes: 29 });
  assert.equal((await h.store.read()).length, 0);
});

test('反向航线按平台返回原样推送，不根据名称或编号猜测方向', async () => {
  const ends = platformEnds();
  ends.ends[0].routes[0].direction = 'REVERSE';
  const h = routesHarness([], true, [ok()], { catalogReplies: [ok(ends)] });
  await h.call('post', '/orders', { ...createAsSender, body: { ...createBody, direction: 'REVERSE' } });
  await flush();
  assert.equal(h.requests[0].data.direction, 'REVERSE');
  assert.equal(h.requests[0].data.routeNo, '022');
});

test('前端选中的航线失效时拒绝，不自动改用另一条可达航线', async () => {
  const ends = platformEnds();
  ends.ends[0].routes.push({ ...platformRoute, routeNo: '023' });
  const valid = routesHarness([], true, [ok()], { catalogReplies: [ok(ends)] });
  await valid.call('post', '/orders', { ...createAsSender, body: { ...createBody, route_no: '023' } });
  await flush();
  assert.equal(valid.requests[0].data.routeNo, '023');
  ends.ends[0].routes = [{ ...platformRoute, routeNo: '023' }];
  const stale = routesHarness([], true, [], { catalogReplies: [ok(ends)] });
  await assert.rejects(stale.call('post', '/orders', createAsSender), /航线已失效/);
  assert.equal(stale.requests.length, 0);
  assert.equal((await stale.store.read()).length, 0);
});

test('缺失或畸形平台编号及方向不落库也不发网络，旧本地站点不能冒充平台编号', async () => {
  for (const fields of [
    { route_no: '' }, { direction: '' }, { direction: 'forward' }, { start_site_no: 2 },
    { start_site_no: ['site-1'] }, { start_site_no: '' }, { end_site_no: 'site-1' }, { route_no: 'x'.repeat(129) }
  ]) {
    const h = routesHarness();
    await assert.rejects(h.call('post', '/orders', { ...createAsSender, body: { ...createBody, ...fields } }));
    assert.equal(h.catalogRequests.length, 0);
    assert.equal(h.requests.length, 0);
    assert.equal((await h.store.read()).length, 0);
  }
  const h = routesHarness();
  await assert.rejects(h.call('post', '/orders', { ...createAsSender, body: { ...createBody, start_site_no: undefined, end_site_no: undefined } }));
  assert.equal(h.catalogRequests.length, 0);
});

test('平台查询失败与畸形结果不能回退本地站点或创建半成品订单', async () => {
  for (const reply of [new Error('含敏感信息的模拟异常'), fail(500), ok(null), ok({ ends: 'bad' }),
    ok({ startSite: { ...platformStart, siteNo: 'other' }, ends: [] }),
    ok({ startSite: platformStart, ends: [{ site: platformEnd, routes: [{ ...platformRoute, lengthM: null }] }] }),
    ok({ startSite: platformStart, ends: [{ site: platformEnd, routes: [{ ...platformRoute, direction: 'bad' }] }] })]) {
    const h = routesHarness([], true, [], { catalogReplies: [reply] });
    await assert.rejects(h.call('post', '/orders', createAsSender), error => error.status === 502 && !error.message.includes('敏感信息'));
    assert.equal((await h.store.read()).length, 0);
    assert.equal(h.requests.length, 0);
  }
});

test('列表字段异常被拒绝，站点编号不会被转换成数字', async () => {
  for (const result of [null, {}, [{ siteNo: 2, name: '测试' }]]) {
    const h = routesHarness([], true, [], { catalogReplies: [ok(result)] });
    await assert.rejects(h.call('get', '/delivery/sites'), error => error.status === 502);
  }
  const h = routesHarness([], true, [], { catalogReplies: [ok([{ siteNo: '002', name: '测试' }])] });
  assert.equal((await h.call('get', '/delivery/sites')).data.data.sites[0].siteNo, '002');
});

test('参数拒绝后重试先刷新校验原航线，不换航线也不重建快照', async () => {
  const h = routesHarness([], true, [fail(400), ok()]);
  const response = await h.call('post', '/orders', createAsSender);
  await flush();
  const before = clone((await h.store.read())[0].logistics.payload);
  await h.call('post', '/orders/:id/logistics/retry', { id: response.data.data.id });
  assert.equal(h.catalogRequests.length, 2);
  assert.deepEqual(h.requests[1].data, before);
  assert.equal((await h.store.read())[0].status, 'pending');
  const stale = routesHarness([], true, [fail(400)], { catalogReplies: [ok(platformEnds()), ok({ startSite: platformStart, ends: [] })] });
  const created = await stale.call('post', '/orders', createAsSender);
  await flush();
  await assert.rejects(stale.call('post', '/orders/:id/logistics/retry', { id: created.data.data.id }), /航线已失效/);
  assert.equal(stale.requests.length, 1);
  assert.equal((await stale.store.read())[0].logistics.push_status, 'rejected');
});

test('网络失败自动重试保持冻结航线，不再查询或重新选择平台航线', async () => {
  const h = routesHarness([], true, [new Error('模拟超时'), ok(undefined, 1002)]);
  const response = await h.call('post', '/orders', createAsSender);
  await flush();
  const before = clone((await h.store.read())[0].logistics.payload);
  await h.call('post', '/orders/:id/logistics/retry', { id: response.data.data.id });
  assert.equal(h.catalogRequests.length, 1);
  assert.deepEqual(h.requests[1].data, before);
});

test('再次下单只恢复平台地点，历史本地订单不猜测站点映射', async () => {
  const value = prepared({ route: { departure_name: '起', arrival_name: '终', start_site_no: 'site-1', end_site_no: 'site-2', route_no: '022', direction: 'FORWARD' } });
  const h = routesHarness([value]);
  const copy = (await h.call('post', '/orders/:id/reorder', { user: { id: 'sender-1' } })).data.data;
  assert.equal(copy.start_site_no, 'site-1');
  assert.equal(copy.end_site_no, 'site-2');
  assert.equal(copy.route_no, undefined);
  const legacy = routesHarness([order({ route: { departure_pad_id: 'pad-1', arrival_pad_id: 'pad-2' } })]);
  const old = (await legacy.call('post', '/orders/:id/reorder', { user: { id: 'sender-1' } })).data.data;
  assert.equal(old.departure_pad_id, 'pad-1');
  assert.equal(old.start_site_no, undefined);
  assert.equal(legacy.catalogRequests.length, 0);
});

test('冻结适配保留旧无航线报文，拒绝不完整的新航线报文', () => {
  assert.equal(prepared().logistics.payload.routeNo, undefined);
  for (const route of [{ route_no: '022' }, { direction: 'FORWARD' },
    { route_no: '022', direction: 'FORWARD', start_site_no: 'site-1' }]) {
    assert.throws(() => prepared({ route }), /航线信息不完整/);
  }
});
