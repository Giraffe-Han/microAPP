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
    id: 'order-1', order_no: 'DK202612070001', status: 'accepted', status_label: '已确认',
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
    assert.equal(value.status, 'accepted');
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

test('查询配送中含降落时间不等于送达；完成映射送达并停止终态轮询', async () => {
  const value = prepared();
  value.logistics.push_status = 'synced';
  const h = harness([value], [ok(remote('配送中', { aircraftNo: 'TEST-AIR', routeName: '测试航线', actualTakeoffTime: '2026-12-07 08:00:00', actualLandingTime: '2026-12-07 08:05:00' })), ok(remote('已完成'))]);
  await h.service.tick();
  assert.equal((await current(h)).status, 'delivering');
  assert.equal((await current(h)).logistics.aircraft_no, 'TEST-AIR');
  h.advance();
  await h.service.tick();
  const latest = await current(h);
  assert.equal(latest.status, 'delivered');
  assert.equal(latest.logistics.auto_complete_from, '2026-12-07T00:01:00.000Z');
  assert.equal(latest.receipt_info, undefined);
  h.advance();
  await h.service.tick();
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.notifications, ['delivering', 'delivered']);
});

for (const status of ['配送失败', '异常中断', '已取消']) {
  test(`平台终态 ${status} 映射且停止查询`, async () => {
    const value = prepared();
    value.logistics.push_status = 'synced';
    const h = harness([value], [ok(remote(status))]);
    await h.service.tick();
    const latest = await current(h);
    assert.equal(latest.status, status === '已取消' ? 'cancelled' : 'exception');
    if (status === '已取消') assert.equal(latest.cancel_info.cancel_stage, 'accepted');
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
    assert.equal((await current(h)).status, 'accepted');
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
  assert.equal((await current(h)).status, 'accepted');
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
  assert.equal((await current(h)).status, 'accepted');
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
    assert.equal((await current(h)).status, status);
    assert.equal((await h.store.read()).length, 2);
  }
});

test('24 小时边界自动完成与收件人签收分离，异常、取消和无效时间不完成', () => {
  const delivered = prepared({ status: 'delivered', operator: { delivered_at: NOW } });
  const exception = prepared({ id: 'ex', status: 'exception', operator: { delivered_at: NOW } });
  const invalid = prepared({ id: 'bad', status: 'delivered', operator: { delivered_at: 'bad' } });
  const pendingCancel = prepared({ id: 'cancel', status: 'delivered', operator: { delivered_at: NOW } });
  pendingCancel.logistics.cancel_request = cancelInfo;
  const values = [delivered, exception, invalid, pendingCancel];
  assert.equal(completeOverdueOrders(values, '2026-12-07T23:59:59.999Z'), 0);
  assert.equal(completeOverdueOrders(values, '2026-12-08T00:00:00.000Z'), 1);
  assert.equal(delivered.completion_info.method, 'timeout');
  assert.equal(delivered.receipt_info, undefined);
  assert.equal(delivered.operator.completed_by, 'system');
  assert.equal(completeOverdueOrders(values, 'bad'), 0);
  assert.equal(completeOverdueOrders(values, '2026-12-09T00:00:00.000Z'), 0);
  assert.equal(exception.status, 'exception');
  assert.equal(invalid.status, 'delivered');
});

test('自动完成窗口从首次查询送达起计算，对外响应隐藏请求快照和内部任务', () => {
  const value = prepared();
  applyQueryResult(value, remote('已完成'), NOW);
  value.logistics.cancel_request = cancelInfo;
  value.logistics.lease = { token: 'internal' };
  const view = publicOrder(value, { contactName: '测试联系人', contactPhone: '10000000003', autoCompleteHours: 48 });
  assert.equal(view.logistics.payload, undefined);
  assert.equal(view.logistics.lease, undefined);
  assert.equal(view.logistics.cancel_request, undefined);
  assert.equal(view.logistics.cancel_pending, true);
  assert.equal(view.auto_complete_hours, 48);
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
  const mocks = { fs: mockFs, path, './db/pg': pg, './cache': { cache: {}, CacheKeys: {} }, './logger': { logger: quiet } };
  const make = () => loadSource('storage.js', mocks);
  return { storage: make(), make, files, file, statements, writes, setPg: value => { pgData = value; }, setRenameFail: value => { failRename = value; } };
}
for (const pg of [false, true]) {
  test(`${pg ? 'PG 行锁' : 'JSON 串行原子替换'} 并发变更、回调回滚与失败后继续`, async () => {
    const h = storageHarness(pg, [order()]);
    await Promise.all(Array.from({ length: 20 }, (_, i) => h.storage.mutateMedicalOrdersDB(orders => { orders.push(order({ id: `new-${i}` })); })));
    assert.equal((await h.storage.readMedicalOrdersDB()).length, 21);
    await assert.rejects(h.storage.mutateMedicalOrdersDB(orders => { orders[0].status = 'cancelled'; throw new Error('回滚'); }), /回滚/);
    assert.equal((await h.storage.readMedicalOrdersDB())[0].status, 'accepted');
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
  return loadSource('config.js', { crypto: {}, fs: { existsSync() { throw new Error('禁止访问密钥文件'); } }, path }, {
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

function routesHarness(initial = [], enabled = true, replies = []) {
  const store = memoryStore(initial), handlers = new Map(), sms = [], requests = [];
  const router = {};
  for (const method of ['get', 'post', 'put', 'delete', 'patch']) router[method] = (url, ...fns) => handlers.set(`${method} ${url}`, fns.at(-1));
  const storage = {
    readMedicalOrdersDB: store.read, mutateMedicalOrdersDB: store.mutate,
    readMedicalCertificationsDB: async () => [
      { id: 'cert-1', user_id: 'sender-1', phone: '10000000001', status: 'approved' },
      { id: 'cert-2', user_id: 'receiver-1', phone: '10000000002', status: 'approved' }
    ],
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
    '../config': { config: { logistics: { ...OPTIONS, enabled } } }, '../medicalLogistics': adapter,
    axios: { request: async request => { requests.push(clone(request)); const reply = replies.shift(); if (reply instanceof Error) throw reply; assert.ok(reply); return reply; } }
  }, {}, '\nmodule.exports.checkOrderTimeouts = checkOrderTimeouts;');
  async function call(method, url, { user = { id: 'admin-1', admin: true }, body = {}, id = 'order-1', query = {} } = {}) {
    const response = { statusCode: 200, data: null, status(code) { this.statusCode = code; return this; }, json(data) { this.data = clone(data); } };
    const handler = handlers.get(`${method} ${url}`);
    assert.ok(handler, `路由存在：${method} ${url}`);
    await handler({ params: { id }, user, body, query }, response);
    return response;
  }
  return { store, call, sms, requests, ...exported };
}

test('用户创建只生成唯一我方单号，不提前推送；并发创建无重号', async () => {
  const h = routesHarness();
  const body = { sender_name: '测试寄件人', sender_phone: '10000000001', sender_org: '甲', receiver_name: '测试收件人', receiver_phone: '10000000002', receiver_org: '乙', departure_pad_id: 'pad-1', arrival_pad_id: 'pad-2', item_type: 'sample', item_quantity: 1, item_unit: '箱', temp_requirements: [], item_images: ['/test.png'], urgency: 'urgent' };
  const results = await Promise.all(Array.from({ length: 12 }, () => h.call('post', '/orders', { user: { id: 'sender-1' }, body })));
  assert.ok(results.every(r => r.data.success));
  const values = await h.store.read();
  assert.equal(new Set(values.map(o => o.order_no)).size, 12);
  assert.ok(values.every(o => o.status === 'pending' && !o.logistics));
  assert.equal(h.requests.length, 0);
});

test('后台确认才推送，超时仍保存确认与重试任务，重复确认被拒绝', async () => {
  const h = routesHarness([order({ status: 'pending' })], true, [new Error('模拟超时')]);
  const response = await h.call('post', '/orders/:id/accept');
  assert.equal(response.data.success, true);
  assert.match(response.data.message, /推送未完成/);
  const latest = (await h.store.read())[0];
  assert.equal(latest.status, 'accepted');
  assert.equal(latest.logistics.push_status, 'failed');
  assert.equal(h.requests[0].data.thirdOrderNo, latest.order_no);
  assert.equal(latest.operator.accepted_by, 'admin-1');
  assert.equal(h.sms.filter(log => log.template_key === 'order_accepted').length, 2);
  await assert.rejects(h.call('post', '/orders/:id/accept'), /待确认状态/);
});

test('关闭对接时保留人工操作，已接入订单不能手工覆盖配送状态', async () => {
  const legacy = routesHarness([order({ status: 'pending' })], false);
  await legacy.call('post', '/orders/:id/accept');
  await legacy.call('post', '/orders/:id/pickup');
  assert.equal((await legacy.store.read())[0].status, 'pickup');
  assert.equal(legacy.requests.length, 0);
  const integrated = routesHarness([prepared()]);
  for (const action of ['pickup', 'deliver', 'delivered', 'complete']) {
    await assert.rejects(integrated.call('post', `/orders/:id/${action}`), /物流平台同步/);
  }
});

test('取消路由检查身份；失败不报告取消成功，成功后双方模拟通知', async () => {
  const value = prepared(); value.logistics.push_attempts = 1; value.logistics.push_status = 'synced';
  const h = routesHarness([value], true, [fail(1003), ok({ waybillNo: 'TEST-WB-1', status: '已取消' })]);
  await assert.rejects(h.call('post', '/orders/:id/cancel', { user: { id: 'other' } }), /无权/);
  await assert.rejects(h.call('post', '/orders/:id/cancel'), /联系配送联系人/);
  assert.equal((await h.store.read())[0].status, 'accepted');
  const success = await h.call('post', '/orders/:id/cancel');
  assert.equal(success.data.success, true);
  assert.equal(success.data.data.status, 'cancelled');
  assert.equal(h.sms.filter(log => log.template_key === 'order_cancelled').length, 2);
});

test('仅收件人能签收，管理员也不能代签；人工异常不会超时完成', async () => {
  const h = routesHarness([prepared({ status: 'delivered', operator: { delivered_at: NOW } })]);
  await assert.rejects(h.call('post', '/orders/:id/confirm-receipt'), /只有收件人/);
  await h.call('post', '/orders/:id/confirm-receipt', { user: { id: 'receiver-1' } });
  const signed = (await h.store.read())[0];
  assert.equal(signed.status, 'completed');
  assert.equal(signed.completion_info.method, 'receiver');
  assert.equal(signed.receipt_info.confirmed_by, 'receiver-1');
  const ex = routesHarness([prepared({ status: 'delivered', operator: { delivered_at: '2026-12-01T00:00:00.000Z' } })]);
  await ex.call('post', '/orders/:id/exception', { body: { exception_type: 'OTHER', description: '测试异常' } });
  await ex.checkOrderTimeouts();
  assert.equal((await ex.store.read())[0].status, 'exception');
});

test('定时自动完成任务持久化来源，后台与双方列表不返回物流内部快照', async () => {
  const value = prepared({ status: 'delivered', operator: { delivered_at: '2026-12-01T00:00:00.000Z' } });
  const h = routesHarness([value]);
  await h.checkOrderTimeouts();
  const latest = (await h.store.read())[0];
  assert.equal(latest.completion_info.method, 'timeout');
  assert.equal(latest.receipt_info, undefined);
  for (const [url, user] of [['/orders', { id: 'admin-1', admin: true }], ['/orders/my', { id: 'sender-1' }], ['/orders/received', { id: 'receiver-1' }]]) {
    const response = await h.call('get', url, { user });
    assert.equal(response.data.data[0].logistics.payload, undefined);
  }
  const detail = await h.call('get', '/orders/:id', { user: { id: 'sender-1' } });
  assert.equal(detail.data.data.logistics.payload, undefined);
  assert.equal(h.sms.filter(log => log.template_key === 'order_completed').length, 2);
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
  assert.equal((await current(h)).status, 'accepted');
  h.advance();
  await h.service.tick();
  assert.equal((await current(h)).status, 'accepted');
  assert.ok((await current(h)).logistics.cancel_request);
});

test('状态通知失败不会回滚已经成功的物流同步', async () => {
  const value = prepared(); value.logistics.push_status = 'synced';
  const h = harness([value], [ok(remote('已完成'))]);
  const service = createLogisticsService({ options: OPTIONS, readOrders: h.store.read, mutateOrders: h.store.mutate,
    http: { request: async () => ok(remote('已完成')) }, clock: () => NOW, log: quiet,
    onTransition: async () => { throw new Error('模拟通知失败'); } });
  await service.tick();
  assert.equal((await current(h)).status, 'delivered');
  assert.equal((await current(h)).logistics.last_error, null);
});

test('后台参数校验失败提示手动处理，不误导为自动重试', async () => {
  const h = routesHarness([order({ status: 'pending' })], true, [fail(400)]);
  const response = await h.call('post', '/orders/:id/accept');
  assert.match(response.data.message, /手动重试/);
  assert.doesNotMatch(response.data.message, /系统将重试/);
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

test('取消原因超限不产生取消任务，48 小时自动完成配置按阈值生效', async () => {
  const h = harness([prepared()]);
  await assert.rejects(h.service.cancel('order-1', { ...cancelInfo, reason_detail: '字'.repeat(501) }), /500字/);
  assert.equal((await current(h)).status, 'accepted');
  assert.equal((await current(h)).logistics.cancel_request, null);
  const value = prepared({ status: 'delivered', operator: { delivered_at: NOW } });
  assert.equal(completeOverdueOrders([value], '2026-12-08T00:00:00.000Z', 48), 0);
  assert.equal(completeOverdueOrders([value], '2026-12-09T00:00:00.000Z', 48), 1);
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
  vm.runInNewContext(source + '\nmodule.exports = { orders, currentOrder, detailVisible, filters, fetchOrders, loadMore, showDetail, refreshDetail, canRetry, canCancel, handleAccept, handleRetry, handleCancel };', sandbox);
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
  assert.equal(h.canRetry({ status: 'accepted', logistics: { push_status: 'failed' } }), true);
  assert.equal(h.canRetry({ status: 'accepted', logistics: { push_status: 'failed', cancel_pending: true } }), false);
  assert.equal(h.canCancel({ status: 'accepted', logistics: { platform_status: '配送中' } }), false);
});

test('管理端展示后台确认、推送及取消的真实处理结果', async () => {
  const requests = [];
  const h = adminView({
    get: async () => ({ data: { success: true, data: [order()], total: 1 } }),
    post: async (url, body) => {
      requests.push({ url, body });
      if (url.endsWith('/cancel')) throw { response: { data: { message: '取消结果待核对' } } };
      return { data: { success: true, message: url.endsWith('/accept') ? '订单已确认，推送未完成，系统将重试' : '推送成功' } };
    }
  });
  await h.handleAccept(order());
  await h.handleRetry(order());
  await h.handleCancel(order());
  assert.ok(h.messages.includes('订单已确认，推送未完成，系统将重试'));
  assert.ok(h.messages.includes('取消结果待核对'));
  assert.ok(requests[1].url.endsWith('/logistics/retry'));
  assert.equal(requests[2].body.reason_detail, '后台管理员取消订单');
});
