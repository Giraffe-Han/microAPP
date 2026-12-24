const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openStore, tables } = require('./db/sqlite');
function fixture() {
  return fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'microapp-db-'));
}

test('新建本地库初始化 14 项服务与首页，重启保留编辑和删除', () => {
  const DATA_DIR = fixture();
  const db = openStore({ DATA_DIR });
  const catalog = db.read('services_config');
  assert.equal(Object.keys(catalog).length, 15);
  for (let i = 1; i <= 14; i++) assert.ok(catalog[i].name && catalog[i].intro);
  assert.deepEqual(catalog._home.banners.map(b => b.link), ['delivery', '/service-detail/6', '/medical']);
  for (const [index, id] of [8, 6, 14].entries()) {
    const banner = catalog._home.banners[index];
    assert.ok(banner.title);
    assert.equal(banner.image, catalog[id].headerImage);
  }
  for (const url of JSON.stringify(catalog).match(/\/uploads\/[\d-]+\.jpe?g/g)) {
    assert.ok(require('./runtimePaths').resolveImage(url, { UPLOAD_DIR: DATA_DIR }), url);
  }
  catalog[1].name = '自定义';
  delete catalog[2];
  db.write('services_config', catalog);
  db.close();
  const reopened = openStore({ DATA_DIR });
  assert.deepEqual(reopened.read('services_config'), catalog);
  reopened.close();
});

test('14 类旧数据首次迁移，重启忽略旧文件，拒绝并发覆盖', () => {
  const DATA_DIR = fixture();
  const sample = [{ id: '001', nested: { name: '测试', items: [1, false, null] } }];
  for (const table of tables) {
    const name = (table === 'applications' ? 'data' : table) + '.json';
    fs.writeFileSync(path.join(DATA_DIR, name), JSON.stringify(table === 'services_config' ? { _home: sample } : sample));
  }
  const a = openStore({ DATA_DIR, release: true });
  for (const table of tables) assert.deepEqual(a.read(table), table === 'services_config' ? { _home: sample } : sample);
  const b = openStore({ DATA_DIR });
  const stale = b.read('users');
  a.write('users', []);
  assert.throws(() => b.write('users', stale), /刷新/);
  a.close();
  b.close();
  const c = openStore({ DATA_DIR });
  assert.deepEqual(c.read('users'), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'users.json'))), sample);
  c.close();
});

test('用户列表经 map 生成新数组后仍拒绝覆盖并发权限变更', t => {
  const DATA_DIR = fixture();
  const a = openStore({ DATA_DIR });
  const b = openStore({ DATA_DIR });
  t.after(() => { a.close(); b.close(); fs.rmSync(DATA_DIR, { recursive: true }); });
  a.write('users', [{ id: 'u', role: 'admin' }]);
  const original = a.read('users');
  const concurrent = b.read('users');
  concurrent[0].role = 'user';
  b.write('users', concurrent);
  const update = rows => rows.map(u => ({ ...u, name: 'changed' }));
  assert.throws(() => a.write('users', update(original), original), /刷新/);
  const fresh = a.read('users');
  a.write('users', update(fresh), fresh);
  assert.deepEqual(b.read('users'), [{ id: 'u', role: 'user', name: 'changed' }]);
});

test('首次建库发布失败不会留下半成品，重试可用', t => {
  const DATA_DIR = fixture();
  t.after(() => fs.rmSync(DATA_DIR, { recursive: true }));
  const link = t.mock.method(fs, 'linkSync', () => { throw new Error('模拟发布失败'); });
  assert.throws(() => openStore({ DATA_DIR }), /模拟发布失败/);
  link.mock.restore();
  assert.deepEqual(fs.readdirSync(DATA_DIR), []);
  const db = openStore({ DATA_DIR });
  assert.ok(db.read('services_config')._home);
  db.close();
});

test('已有零字节文件不自动覆盖', t => {
  const DATA_DIR = fixture();
  t.after(() => fs.rmSync(DATA_DIR, { recursive: true }));
  const file = path.join(DATA_DIR, 'microapp.sqlite');
  fs.writeFileSync(file, '');
  assert.throws(() => openStore({ DATA_DIR }), /禁止自动覆盖/);
  assert.equal(fs.statSync(file).size, 0);
});

test('root 创建管理员、首次改密门禁、权限变更立即生效、禁止创建 root', async t => {
  const dir = fixture();
  Object.assign(process.env, { DATA_DIR: dir, LOG_DIR: dir, USE_POSTGRES: '0', RELEASE_MODE: '0',
    JWT_SECRET: require('node:crypto').randomBytes(48).toString('hex') });
  const store = require('./storage');
  await store.initStorage();
  await store.writeUsersDB([{ id: 'root-test', role: 'root' }]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/admin', require('./routes/admin'));
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => server.close());
  async function call(id, route, body, status = 200) {
    const token = require('jsonwebtoken').sign({ sub: id }, process.env.JWT_SECRET, { expiresIn: '1m' });
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/admin/' + route, {
      method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    assert.equal(response.status, status);
    return response.json();
  }
  const body = { account: 'fixture_admin', role: 'admin', permissions: ['user:read'] };
  const result = await call('root-test', 'users', body);
  const id = result.data.id;
  assert.equal(result.data.mustChangePassword, true);
  assert.equal(result.data.passwordHash, undefined);
  assert.equal((await call(id, 'users', null, 403)).code, 'MUST_CHANGE_PASSWORD');
  const users = await store.readUsersDB();
  const admin = users.find(u => u.id === id);
  assert.ok(await require('bcryptjs').compare(result.password, admin.passwordHash));
  admin.mustChangePassword = false;
  await store.writeUsersDB(users);
  await call(id, 'users');
  await call(id, 'users', body, 403);
  await call('root-test', 'users/' + id + '/role', { role: 'admin', permissions: ['dashboard:view'] });
  await call(id, 'users', null, 403);
  await call('root-test', 'users', { ...body, role: 'root' }, 403);
});
