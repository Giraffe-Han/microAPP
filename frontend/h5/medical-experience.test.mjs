// 隔离验证：不加载 .env，不启动后端，不读写业务库或调用外部服务。
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { reactive, ref, computed, watch, nextTick, effectScope } from 'vue'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
import * as nav from './src/utils/authNavigation.js'
import * as draft from './src/utils/medicalDraft.js'
const require = createRequire(import.meta.url)
const { normalizeAuthRedirect, authCallbackUrl } = require('../../backend/authRedirect.js')
function memoryStorage() {
  const map = new Map()
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) }
}
beforeEach(() => { globalThis.sessionStorage = memoryStorage(); globalThis.localStorage = memoryStorage() })

for (const value of ['https://evil.invalid', '//evil.invalid', '/\\evil.invalid', '/%2f%2fevil.invalid', '/%255cevil.invalid', '/login', '/register/', '/change-password?forced=1', '/api/auth/logout', '/medical\n/orders', ['bad'], '/%ZZ']) {
  test(`返回目标拒绝外部地址、认证循环与畸形参数：${JSON.stringify(value)}`, () => assert.equal(nav.safeReturnTarget(value), ''))
}
test('业务路径与必要参数保留，授权参数和 fragment 不回流', () => {
  assert.equal(nav.safeReturnTarget('/medical/orders/test?reorder=1&user=x&tokens=y&authcode=z&state=q#accessToken=secret'), '/medical/orders/test?reorder=1')
})
test('未登录医疗详情及注册来回仍保留原目标；成功后消费', () => {
  const login = nav.loginLocation('/medical/orders/test?page=2')
  assert.equal(login.query.redirect, '/medical/orders/test?page=2')
  assert.equal(nav.authPageLocation('/register', login.query).query.redirect, login.query.redirect)
  assert.equal(nav.authPageLocation('/login').query.redirect, login.query.redirect)
  assert.equal(nav.afterLoginLocation(login.query, {}, '/admin'), login.query.redirect)
  assert.equal(sessionStorage.getItem(nav.RETURN_KEY), null)
})
test('无来源按角色默认返回，强制改密完成前保留来源', () => {
  assert.equal(nav.afterLoginLocation({}, {}, '/admin'), '/admin')
  const forced = nav.afterLoginLocation({ redirect: '/medical/order/create' }, { mustChangePassword: true })
  assert.deepEqual(forced.query, { forced: '1', redirect: '/medical/order/create' })
  assert.equal(nav.getReturnTarget(), '/medical/order/create')
  assert.equal(nav.afterLoginLocation(forced.query, { mustChangePassword: false }), '/medical/order/create')
})
test('返回目标过期、损坏、重复 query 无效，不进入循环', () => {
  sessionStorage.setItem(nav.RETURN_KEY, JSON.stringify({ target: '/medical/orders', expiresAt: Date.now() - 1 }))
  assert.equal(nav.getReturnTarget(), '')
  sessionStorage.setItem(nav.RETURN_KEY, '{invalid')
  assert.equal(nav.getReturnTarget(), '')
  assert.equal(nav.afterLoginLocation({ redirect: ['/medical/orders', '/home'] }, {}), '/home')
})
test('401 保留医疗路径与 query，使用替换导航且不带授权参数', () => {
  let destination
  globalThis.window = { location: { pathname: '/medical/orders/test', search: '?page=2&tokens=secret', replace: v => { destination = v } } }
  nav.redirectExpiredLogin()
  assert.equal(new URL(destination, 'https://local.invalid').searchParams.get('redirect'), '/medical/orders/test?page=2')
  delete globalThis.window
})
for (const value of ['https://evil.invalid/medical/orders', 'https://trusted.invalid.evil.invalid/home', 'https://name:password@trusted.invalid/home', '//evil.invalid', '/%5cevil.invalid', '/login', ['bad']]) {
  test(`OAuth 服务端拒绝不可信回跳：${JSON.stringify(value)}`, () => assert.equal(normalizeAuthRedirect(value, 'https://trusted.invalid'), ''))
}
test('OAuth 同源完整地址兼容，回调正确追加 query 并过滤旧令牌', () => {
  const target = 'https://trusted.invalid/medical/orders/test?page=2&tokens=old'
  assert.equal(normalizeAuthRedirect(target, 'https://trusted.invalid'), '/medical/orders/test?page=2')
  const result = new URL(authCallbackUrl('https://trusted.invalid', target, { wechat_auth: '1', tokens: 'test-token' }))
  assert.equal(result.origin, 'https://trusted.invalid')
  assert.equal(result.searchParams.get('page'), '2')
  assert.deepEqual(result.searchParams.getAll('tokens'), ['test-token'])
  assert.equal(new URL(authCallbackUrl('https://trusted.invalid', 'https://evil.invalid', { tokens: 'test' })).origin, 'https://trusted.invalid')
})
test('草稿白名单剔除令牌、原始文件与外部照片，保留表单和站内照片', () => {
  const data = draft.draftFields({ receiver_name: '测试收件人', item_quantity: 2, item_images: ['/uploads/test.jpg', 'blob:test', 'https://evil.invalid/image', { file: 'raw' }], temp_requirements: ['normal', 'invalid'], accessToken: 'test', file: 'raw' })
  assert.equal(data.receiver_name, '测试收件人')
  assert.deepEqual(data.item_images, ['/uploads/test.jpg'])
  assert.deepEqual(data.temp_requirements, ['normal'])
  assert.equal(data.accessToken, undefined)
  assert.equal(data.file, undefined)
})
test('同账号恢复，账号切换、30 分钟边界和未来时间清理草稿', () => {
  draft.saveMedicalDraft('user-a', { item_quantity: 2 }, sessionStorage, 1000)
  assert.equal(draft.loadMedicalDraft('user-a', sessionStorage, 1001).item_quantity, '2')
  assert.equal(draft.loadMedicalDraft('user-b', sessionStorage, 1001), null)
  draft.saveMedicalDraft('user-a', {}, sessionStorage, 1000)
  assert.equal(draft.loadMedicalDraft('user-a', sessionStorage, 1000 + draft.DRAFT_TTL), null)
  draft.saveMedicalDraft('user-a', {}, sessionStorage, 2000)
  assert.equal(draft.loadMedicalDraft('user-a', sessionStorage, 1000), null)
})
test('草稿损坏、存储不可用和主动清理均不阻断操作', () => {
  sessionStorage.setItem(draft.DRAFT_KEY, '{bad')
  assert.equal(draft.loadMedicalDraft('user-a'), null)
  const disabled = { getItem() { throw Error('disabled') }, setItem() { throw Error('disabled') }, removeItem() { throw Error('disabled') } }
  assert.doesNotThrow(() => draft.saveMedicalDraft('a', {}, disabled))
  assert.equal(draft.loadMedicalDraft('a', disabled), null)
  draft.saveMedicalDraft('a', {})
  draft.clearMedicalDraft()
  assert.equal(sessionStorage.getItem(draft.DRAFT_KEY), null)
})

const workbenchSource = readFileSync(new URL('./src/views/medical/Index.vue', import.meta.url), 'utf8')
function workbenchHarness(http, userId = 'user-a') {
  localStorage.setItem('user', JSON.stringify({ id: userId }))
  const calls = [], teardown = []
  const context = vm.createContext({ ref, reactive, nextTick, onMounted: () => {}, onBeforeUnmount: fn => teardown.push(fn), useRouter: () => ({ push: path => calls.push(path), replace: path => calls.push(path) }), axios: http, smartBack: () => {}, showFailToast: msg => calls.push(msg), localStorage })
  const script = parse(workbenchSource).descriptor.scriptSetup.content.replace(/^import .*$/gm, '')
  new vm.Script(script + '\nglobalThis.exposed = { reload, createOrder, activeTab, viewAll, certStatus, certLoading, certError, showRegistrationNotice, recentOrders, totals, orderErrors, orderLoading, refreshing, noticeKey, shouldShowRegistrationNotice, itemSummary, needsAttention };').runInContext(context)
  return { ...context.exposed, calls, stop: () => teardown.forEach(fn => fn()) }
}
function workbenchHttp(status = 'approved', sent = [], received = []) {
  return { get: async (url, options) => {
    if (url.endsWith('/status')) return { data: { success: true, data: { status } } }
    assert.equal(options.params.page, 1)
    assert.equal(options.params.limit, 5)
    const data = url.endsWith('/my') ? sent : received
    return { data: { success: true, data, total: data.length, page: 1, limit: 5 } }
  } }
}
test('医疗入口统一工作台，未登录进入工作台仍保存安全回跳目标', async () => {
  for (const path of ['home/Index.vue', 'services/Index.vue', 'services/Detail.vue']) {
    const source = readFileSync(new URL('./src/views/' + path, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /\/medical\/certification\/status/)
    assert.match(source, /router\.(push|replace)\('\/medical'\)/)
  }
  const source = readFileSync(new URL('./src/router/index.js', import.meta.url), 'utf8')
  assert.match(source, /path: '\/medical',[\s\S]*?name: 'MedicalWorkbench'/)
  const guard = routerHarness()
  assert.equal((await guard({ path: '/medical' })).query.redirect, '/medical')
  assert.equal(nav.afterLoginLocation({ redirect: '/medical' }, {}), '/medical')
})
test('工作台仅医疗场景图允许文字遮罩，下单页和工作台沿用全局样式', () => {
  for (const source of [workbenchSource, orderSource]) {
    const { descriptor } = parse(source)
    assert.doesNotMatch(descriptor.template.content, /<h1|身份登记已通过/)
    const css = descriptor.styles[0].content
    const overlay = /\.dispatch-section::after\s*\{[^{}]*background:\s*linear-gradient\([^;]+;\s*\}/
    if (source === workbenchSource) {
      assert.match(descriptor.template.content, /<img class="dispatch-photo" :src="medicalCover"/)
      assert.match(descriptor.scriptSetup.content, /\/api\/service-covers\/14\.webp/)
      assert.match(css, overlay)
    }
    assert.doesNotMatch(source === workbenchSource ? css.replace(overlay, '') : css, /linear-gradient/)
    assert.doesNotMatch(css, /box-shadow|#4169cd|border-radius: 18px/)
    assert.match(descriptor.styles[0].content, /var\(--background-color\)/)
    assert.match(descriptor.styles[0].content, /var\(--card-radius\)/)
  }
})
test('未登记首次提示一次，同账号重新登录不再展示，下单仍引导登记', async () => {
  const first = workbenchHarness(workbenchHttp('none'))
  await first.reload()
  assert.equal(first.showRegistrationNotice.value, true)
  assert.equal(localStorage.getItem(first.noticeKey('user-a')), 'shown')
  first.stop()
  localStorage.removeItem('user')
  localStorage.removeItem('accessToken')
  const second = workbenchHarness(workbenchHttp('none'))
  await second.reload()
  assert.equal(second.showRegistrationNotice.value, false)
  second.createOrder()
  assert.deepEqual(second.calls, ['/medical/certification'])
  second.stop()
})
test('首次提示按账号隔离，存储不可用不影响审核校验', async () => {
  const a = workbenchHarness(workbenchHttp('none'))
  await a.reload(); a.stop()
  const b = workbenchHarness(workbenchHttp('none'), 'user-b')
  await b.reload()
  assert.equal(b.showRegistrationNotice.value, true)
  const oldGet = localStorage.getItem
  localStorage.getItem = () => { throw Error('存储不可用') }
  assert.equal(b.shouldShowRegistrationNotice('user-b'), false)
  localStorage.getItem = oldGet
  b.createOrder()
  assert.equal(b.calls[0], '/medical/certification')
  b.stop()
})
test('已通过无成功提示，近期寄收订单隔离且最多五条，查看全部按标签跳转', async () => {
  const sent = Array.from({ length: 7 }, (_, id) => ({ id: 's' + id }))
  const received = [{ id: 'r1', status: 'completed' }]
  const h = workbenchHarness(workbenchHttp('approved', sent, received))
  await h.reload()
  assert.equal(h.showRegistrationNotice.value, false)
  assert.equal(h.recentOrders.sent.length, 5)
  assert.equal(h.totals.sent, 7)
  assert.equal(h.recentOrders.received[0].id, 'r1')
  h.createOrder(); h.viewAll()
  h.activeTab.value = 'received'; h.viewAll()
  assert.deepEqual(h.calls, ['/medical/order/create', '/medical/orders', '/medical/received'])
  assert.equal(h.needsAttention(received[0]), true)
  h.stop()
})
for (const status of ['pending', 'rejected']) {
  test(`工作台 ${status} 不弹成功页，点击下单才进入审核详情`, async () => {
    const h = workbenchHarness(workbenchHttp(status))
    await h.reload()
    assert.equal(h.certStatus.value, status)
    assert.equal(h.calls.length, 0)
    h.createOrder()
    assert.equal(h.calls[0], '/medical/certification/status')
    h.stop()
  })
}
test('身份状态失败不当未登记，收件列表失败不阻断寄件显示', async () => {
  const h = workbenchHarness({ get: async url => {
    if (url.endsWith('/my')) return { data: { success: true, data: [{ id: 's1' }], total: 1 } }
    throw Error('模拟网络失败')
  } })
  await h.reload()
  assert.equal(h.certError.value, true)
  assert.equal(h.certStatus.value, 'unknown')
  assert.equal(h.showRegistrationNotice.value, false)
  assert.equal(h.recentOrders.sent[0].id, 's1')
  assert.ok(h.orderErrors.received)
  assert.equal(h.totals.received, null)
  h.createOrder()
  assert.equal(h.calls[0], '请先重新加载身份登记状态')
  h.stop()
})
test('刷新竞态、切账号与卸载后的旧响应不能覆盖工作台', async () => {
  const requests = []
  const h = workbenchHarness({ get: url => { const d = deferred(); requests.push({ ...d, url }); return d.promise } })
  const old = h.reload(), fresh = h.reload()
  const resolveBatch = (start, status, id) => {
    for (const req of requests.slice(start, start + 3)) req.resolve({ data: { success: true, data: req.url.endsWith('/status') ? { status } : [{ id }], total: 1 } })
  }
  resolveBatch(3, 'approved', 'new')
  await fresh
  resolveBatch(0, 'rejected', 'old')
  await old
  assert.equal(h.certStatus.value, 'approved')
  assert.equal(h.recentOrders.sent[0].id, 'new')
  const switched = h.reload()
  localStorage.setItem('user', JSON.stringify({ id: 'user-b' }))
  resolveBatch(6, 'approved', 'other-account')
  await switched
  assert.equal(h.recentOrders.sent.length, 0)
  assert.equal(h.certStatus.value, 'unknown')
  const unmounted = h.reload()
  h.stop()
  resolveBatch(9, 'approved', 'unmounted')
  await unmounted
  assert.equal(h.recentOrders.received.length, 0)
})
test('工作台审核状态随刷新更新，旧重量记录兼容且缺失信息不虚构重量', async () => {
  let status = 'pending'
  const h = workbenchHarness({ get: url => workbenchHttp(status).get(url, { params: { page: 1, limit: 5 } }) })
  await h.reload()
  status = 'approved'
  await h.reload()
  h.createOrder()
  assert.equal(h.calls[0], '/medical/order/create')
  assert.equal(h.itemSummary({ item: { type_label: '样本', weight: 1 } }), '样本 · 1kg')
  assert.equal(h.itemSummary({}), '物品信息待完善')
  h.stop()
})
const orderSource = readFileSync(new URL('./src/views/medical/OrderCreate.vue', import.meta.url), 'utf8')
function orderHarness(http = {}, browser = {}) {
  localStorage.setItem('user', JSON.stringify({ id: 'user-a' }))
  const calls = [], teardown = [], scope = effectScope()
  const store = { certification: null, pads: [], contacts: [], get isApproved() { return this.certification?.status === 'approved' }, createOrder: async data => { calls.push(data); return { success: true } } }
  const router = { replace: p => calls.push(p), push: p => calls.push(p) }
  const context = vm.createContext({ ref, reactive, computed, watch, nextTick, onMounted: () => {}, onBeforeUnmount: fn => teardown.push(fn), useRouter: () => router, useRoute: () => ({ query: {} }), useMedicalStore: () => store, axios: http, window: { removeEventListener() {}, ...browser }, smartBack: () => {}, showSuccessToast: msg => calls.push(msg), showFailToast: msg => calls.push(msg), showToast: msg => calls.push(msg), localStorage, sessionStorage, ...draft, FormData, console })
  const script = parse(orderSource).descriptor.scriptSetup.content.replace(/^import .*$/gm, '')
  scope.run(() => new vm.Script(script + '\nglobalThis.exposed = { form, formRef, senderExpanded, receiverExpanded, manualSubmit, onFailed, itemImages, onItemImageUpload, retryUploads, initialize, estimate, estimating, persistDraft, manageContacts, keyboardOffset, updateKeyboardOffset, onSubmit, store, deliveryMode, platformSites, routeEnds, routesLoading, routesError, departureSites, arrivalSites, pickerPads, selectedRoute, openPadSelect, onPadSelected, loadRouteEnds };').runInContext(context))
  return { ...context.exposed, calls, stop: () => { scope.stop() }, unmount: () => { teardown.forEach(fn => fn()); scope.stop() } }
}
function routerHarness(http = {}) {
  let guard
  const context = vm.createContext({ document: { title: '' }, router: { beforeEach: cb => { guard = cb } }, axios: http, authStorage: { getAccessToken: () => localStorage.getItem('accessToken'), setTokens: (access, refresh) => { localStorage.setItem('accessToken', access); localStorage.setItem('refreshToken', refresh) } }, localStorage, sessionStorage, atob: v => Buffer.from(v, 'base64').toString('utf8'), canAccessAdmin: user => user?.role === 'admin', hasPermissionInfo: () => true, canAccessAdminPath: () => true, firstAdminPath: () => '/admin', showFailToast: () => {}, console, ...nav })
  const source = readFileSync(new URL('./src/router/index.js', import.meta.url), 'utf8')
  new vm.Script(source.slice(source.indexOf('router.beforeEach('), source.indexOf('export default router'))).runInContext(context)
  return async to => {
    let result
    await guard({ meta: {}, fullPath: to.path, query: {}, ...to }, { path: '/home', fullPath: '/home' }, destination => { result = destination })
    return JSON.parse(JSON.stringify(result ?? null))
  }
}
test('实际路由守卫未登录保存订单详情完整路径，强制改密不能绕过', async () => {
  const guard = routerHarness()
  const login = await guard({ path: '/medical/orders/test', fullPath: '/medical/orders/test?page=2' })
  assert.equal(login.path, '/login')
  assert.equal(login.query.redirect, '/medical/orders/test?page=2')
  localStorage.setItem('accessToken', 'mock-token')
  localStorage.setItem('user', JSON.stringify({ mustChangePassword: true }))
  const forced = await guard({ path: '/medical/order/create' })
  assert.equal(forced.path, '/change-password')
  assert.equal(forced.query.redirect, '/medical/order/create')
})
test('实际 OAuth 守卫清除授权参数，管理员从医疗入口仍回医疗流程', async () => {
  const guard = routerHarness()
  const user = Buffer.from(JSON.stringify({ role: 'admin' })).toString('base64')
  const tokens = Buffer.from(JSON.stringify({ accessToken: 'mock-access', refreshToken: 'mock-refresh' })).toString('base64')
  const result = await guard({ path: '/medical/orders/test', fullPath: '/medical/orders/test?page=2&wechat_auth=1&tokens=x&user=y', query: { wechat_auth: '1', user, tokens } })
  assert.equal(result, '/medical/orders/test?page=2')
  assert.equal(localStorage.getItem('accessToken'), 'mock-access')
})
test('实际 SSO 守卫登录回下单，失败回登录时仍保留医疗目标', async () => {
  const good = routerHarness({ post: async () => ({ data: { success: true, user: {}, accessToken: 'mock-access', refreshToken: 'mock-refresh' } }) })
  assert.equal(await good({ path: '/medical/order/create', fullPath: '/medical/order/create?authcode=mock-code', query: { authcode: 'mock-code' } }), '/medical/order/create')
  const bad = routerHarness({ post: async () => ({ data: { success: false, message: '模拟授权失败' } }) })
  const login = await bad({ path: '/medical/orders/test', fullPath: '/medical/orders/test?authcode=another-code', query: { authcode: 'another-code' } })
  assert.equal(login.path, '/login')
  assert.equal(login.query.redirect, '/medical/orders/test')
})
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function initialHttp(certStatus = 'approved') {
  return { get: async url => ({ data: { success: true, data: url.endsWith('/status') ? { status: certStatus, real_name: '测试寄件人', phone: '13900000001', org_name: '测试单位' } : url.endsWith('/delivery/sites') ? { mode: 'local', sites: [{ id: 'p1', name: '测试起送点', enabled: true }, { id: 'p2', name: '测试目的地', enabled: true }] } : url.endsWith('/estimate') ? { estimated_minutes: 50 } : [] } }) }
}
test('地点置顶、无已认证标签或固定送达承诺，页面 SFC 编译通过', () => {
  assert.ok(orderSource.indexOf('location-card') < orderSource.indexOf('senderSection'))
  assert.doesNotMatch(orderSource, /2小时内送达|1小时内送达|30分钟内送达|已认证/)
  for (const path of ['medical/Index.vue', 'medical/Orders.vue', 'medical/ReceivedOrders.vue', 'medical/OrderDetail.vue', 'medical/OrderCreate.vue', 'medical/Certification.vue', 'medical/CertificationStatus.vue', 'admin/medical/CertificationList.vue', 'admin/medical/OrderList.vue', 'login/Index.vue', 'register/Index.vue', 'password/Index.vue']) {
    const { descriptor, errors } = parse(readFileSync(new URL('./src/views/' + path, import.meta.url), 'utf8'))
    assert.equal(errors.length, 0)
    compileScript(descriptor, { id: path })
    assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename: path, id: path }).errors, [])
  }
})
test('寄件和收件页只提供四状态筛选，已确认不再作为主状态', () => {
  for (const path of ['Orders.vue', 'ReceivedOrders.vue']) {
    const source = readFileSync(new URL('./src/views/medical/' + path, import.meta.url), 'utf8')
    const tabs = [...source.matchAll(/<van-tab title="([^"]*)" name="([^"]*)"/g)].map(match => [match[1], match[2]])
    assert.deepEqual(tabs, [['全部', ''], ['待配送', 'pending'], ['配送中', 'delivering'], ['已完成', 'completed'], ['已取消', 'cancelled']])
    assert.doesNotMatch(source, /已确认|待接单|待取件|已送达|status === 'exception'/)
    assert.match(source, /order\.exception_info \|\| order\.logistics\?\.exception_info/)
  }
})
test('签收入口仅已完成未签收订单出现，详情仍核对收件人身份', () => {
  for (const path of ['OrderDetail.vue', 'ReceivedOrders.vue']) {
    const source = readFileSync(new URL('./src/views/medical/' + path, import.meta.url), 'utf8')
    const condition = source.match(/<van-button v-if="([^"]*)"[^>]*>确认签收<\/van-button>/)?.[1]
    assert.ok(condition)
    for (const status of ['pending', 'delivering', 'completed', 'cancelled']) {
      for (const receipt_info of [null, { confirmed_at: '2026-12-07' }]) {
        const evaluate = isReceiver => Boolean(vm.runInNewContext(condition, { order: { status, receipt_info }, isReceiver }))
        assert.equal(evaluate(true), status === 'completed' && !receipt_info)
        if (path === 'OrderDetail.vue') assert.equal(evaluate(false), false)
      }
    }
  }
})
test('工作台待签收提示与异常提示独立，物流组件不再展示24小时自动完成', async () => {
  const h = workbenchHarness(workbenchHttp())
  await h.reload()
  h.activeTab.value = 'received'
  assert.equal(h.needsAttention({ status: 'completed' }), true)
  assert.equal(h.needsAttention({ status: 'completed', receipt_info: { confirmed_at: '2026-12-07' } }), false)
  assert.equal(h.needsAttention({ status: 'pending', exception_info: { type: 'WEATHER' } }), true)
  assert.equal(h.needsAttention({ status: 'delivering', logistics: { exception_info: { type: 'LOGISTICS' } } }), true)
  h.activeTab.value = 'sent'
  assert.equal(h.needsAttention({ status: 'completed' }), false)
  h.stop()
  const source = readFileSync(new URL('./src/components/MedicalLogisticsInfo.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /auto_complete_hours|24小时|等待签收后完成/)
  assert.match(source, /配送完成与收件人签收分别记录/)
  const { descriptor, errors } = parse(source)
  assert.deepEqual(errors, [])
  compileScript(descriptor, { id: 'logistics-info' })
  assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename: 'MedicalLogisticsInfo.vue', id: 'logistics-info' }).errors, [])
})
test('下单说明不再要求后台确认，成功提示区分自动推送与开关关闭', async () => {
  assert.match(orderSource, /下单后自动推送物流平台/)
  assert.doesNotMatch(orderSource, /配送安排需后台确认/)
  for (const message of ['订单已提交，系统正在推送物流平台', '订单已提交（物流对接未启用）']) {
    const h = orderHarness(initialHttp())
    await h.initialize()
    h.store.createOrder = async () => ({ success: true, message })
    h.form.departure_pad_id = 'p1'
    h.form.arrival_pad_id = 'p2'
    h.form.receiver_name = '测试收件人'
    h.form.receiver_phone = '13900000002'
    h.form.receiver_org = '测试单位'
    h.itemImages.value = [{ status: 'done', uploadedUrl: '/uploads/test.jpg' }]
    await h.onSubmit()
    assert.ok(h.calls.includes(message))
    assert.ok(h.calls.includes('/medical/orders'))
    assert.equal(sessionStorage.getItem(draft.DRAFT_KEY), null)
    h.stop()
  }
})
test('底栏按钮不占满整行，窄屏估算区保留空间且键盘留白同步', () => {
  const { descriptor } = parse(orderSource)
  const button = descriptor.template.content.match(/<van-button[^>]*class="submit-button"[^>]*>/)?.[0]
  assert.ok(button)
  assert.doesNotMatch(button, /size="large"|\sblock(?:\s|>)/)
  assert.match(descriptor.styles[0].content, /\.submit-button\s*\{[^}]*flex:\s*0 0 126px;[^}]*width:\s*126px;/)
  assert.match(descriptor.styles[0].content, /padding-bottom:\s*calc\(128px \+ var\(--keyboard-offset, 0px\)/)
})
test('键盘抬升、关闭、缩放及无 visualViewport 时底栏偏移正确', () => {
  const browser = { innerHeight: 800, visualViewport: { height: 500, offsetTop: 20, scale: 1 } }
  const h = orderHarness({}, browser)
  h.updateKeyboardOffset()
  assert.equal(h.keyboardOffset.value, 280)
  browser.visualViewport.height = 800
  browser.visualViewport.offsetTop = 0
  h.updateKeyboardOffset()
  assert.equal(h.keyboardOffset.value, 0)
  browser.visualViewport.height = 400
  browser.visualViewport.scale = 2
  h.updateKeyboardOffset()
  assert.equal(h.keyboardOffset.value, 0)
  delete browser.visualViewport
  h.updateKeyboardOffset()
  assert.equal(h.keyboardOffset.value, 0)
  h.stop()
})
test('填写备注后进入联系人管理，再回下单恢复同账号草稿', async () => {
  const before = orderHarness(initialHttp())
  await before.initialize()
  before.form.item_description = '联系人返回草稿验证'
  before.form.item_quantity = '3'
  before.form.receiver_name = '草稿收件人'
  before.manageContacts()
  assert.ok(before.calls.includes('/medical/contacts'))
  before.stop()
  const after = orderHarness(initialHttp())
  await after.initialize()
  assert.equal(after.form.item_description, '联系人返回草稿验证')
  assert.equal(after.form.item_quantity, '3')
  assert.equal(after.form.receiver_name, '草稿收件人')
  after.stop()
})
test('未审核仍引导身份登记；已审核自动填寄件信息', async () => {
  const pending = orderHarness(initialHttp('pending'))
  await pending.initialize()
  assert.ok(pending.calls.includes('/medical/certification/status'))
  pending.stop()
  const approved = orderHarness(initialHttp())
  await approved.initialize()
  assert.equal(approved.form.sender_name, '测试寄件人')
  assert.equal(approved.senderExpanded.value, false)
  approved.stop()
})
test('折叠联系人必填错误自动展开；上传中及失败照片不可提交', async () => {
  const h = orderHarness()
  await h.onFailed({ errors: [{ name: 'sender_phone', message: '请填写手机号' }, { name: 'receiver_name' }] })
  assert.equal(h.senderExpanded.value, true)
  assert.equal(h.receiverExpanded.value, true)
  let submits = 0
  h.formRef.value = { submit: () => { submits++ } }
  h.itemImages.value = [{ status: 'uploading' }]
  h.manualSubmit()
  h.itemImages.value = [{ status: 'failed' }]
  h.manualSubmit()
  assert.equal(submits, 0)
  h.stop()
})
test('删除上传中照片后晚响应不会复活；成功照片删除同步更新报文', async () => {
  const request = deferred()
  const h = orderHarness({ post: () => request.promise })
  const file = { file: new Blob(['test']), status: '' }
  h.itemImages.value = [file]
  const upload = h.onItemImageUpload(h.itemImages.value[0])
  h.itemImages.value = []
  request.resolve({ data: { url: '/uploads/test.jpg' } })
  await upload
  assert.equal(h.form.item_images.length, 0)
  h.itemImages.value = [{ status: 'done', uploadedUrl: '/uploads/test.jpg' }]
  assert.equal(h.form.item_images.length, 1)
  h.itemImages.value = []
  assert.equal(h.form.item_images.length, 0)
  h.stop()
})
test('估算晚响应不覆盖新选择，清空站点即清除旧估算', async () => {
  const requests = []
  const h = orderHarness({ get: () => { const d = deferred(); requests.push(d); return d.promise } })
  h.form.departure_pad_id = 'p1'; h.form.arrival_pad_id = 'p2'
  await nextTick()
  h.form.urgency = 'urgent'
  await nextTick()
  requests[1].resolve({ data: { success: true, data: { estimated_minutes: 25 } } })
  await nextTick(); await nextTick()
  requests[0].resolve({ data: { success: true, data: { estimated_minutes: 50 } } })
  await nextTick(); await nextTick()
  assert.equal(h.estimate.value.estimated_minutes, 25)
  h.form.arrival_pad_id = ''
  await nextTick()
  assert.equal(h.estimate.value, null)
  h.stop()
})
test('恢复失效站点要求重选，提交成功后删除草稿', async () => {
  draft.saveMedicalDraft('user-a', { departure_pad_id: 'gone', arrival_pad_id: 'p2', receiver_name: '测试收件人', receiver_phone: '13900000002', receiver_org: '测试单位' })
  const h = orderHarness(initialHttp())
  await h.initialize()
  assert.equal(h.form.departure_pad_id, '')
  assert.ok(h.calls.some(v => typeof v === 'string' && v.includes('失效')))
  h.form.departure_pad_id = 'p1'; h.itemImages.value = [{ status: 'done', uploadedUrl: '/uploads/test.jpg' }]
  await h.onSubmit()
  assert.equal(sessionStorage.getItem(draft.DRAFT_KEY), null)
  assert.ok(h.calls.includes('/medical/orders'))
  h.stop()
})

const testSites = [{ siteNo: '02', name: '平台起点甲', region: '测试区域' }, { siteNo: '03', name: '平台起点乙' }]
function testEnds(start = '02', direction = 'FORWARD') {
  return { startSite: testSites.find(s => s.siteNo === start), ends: [{ site: { siteNo: '08', name: '平台目的地' }, routes: [
    { routeNo: '022', direction, lengthM: 4475.33 }, { routeNo: '023', direction, lengthM: 5000 }
  ] }] }
}
function platformHttp(routeLoader = async options => ({ data: { success: true, data: testEnds(options.params.start_site_no) } })) {
  const requests = []
  return { requests, get: async (url, options = {}) => {
    requests.push({ url, options })
    if (url.endsWith('/delivery/sites')) return { data: { success: true, data: { mode: 'platform', sites: testSites } } }
    if (url.endsWith('/delivery/ends')) return routeLoader(options)
    return initialHttp().get(url)
  } }
}
async function settle() { await nextTick(); await new Promise(setImmediate) }
async function selectPlatformPair(h) {
  h.openPadSelect('departure'); h.onPadSelected(h.pickerPads.value[0]); await settle()
  h.openPadSelect('arrival'); h.onPadSelected(h.pickerPads.value[0]); await settle()
}

test('平台下单先选起点再选可达目的地，默认第一条航线且不让用户选择编号或方向', async () => {
  const http = platformHttp(), h = orderHarness(http)
  await h.initialize()
  assert.equal(h.deliveryMode.value, 'platform')
  assert.equal(h.store.pads.length, 0)
  h.openPadSelect('arrival')
  assert.ok(h.calls.includes('请先选择起送点'))
  await selectPlatformPair(h)
  assert.equal(h.form.start_site_no, '02')
  assert.equal(h.form.end_site_no, '08')
  assert.equal(h.form.route_no, '022')
  assert.equal(h.form.direction, 'FORWARD')
  assert.deepEqual(Array.from(h.arrivalSites.value, p => p.id), ['08'])
  assert.equal(http.requests.find(r => r.url.endsWith('/delivery/ends')).options.params.start_site_no, '02')
  h.itemImages.value = [{ status: 'done', uploadedUrl: '/uploads/test.jpg' }]
  await h.onSubmit()
  const submitted = h.calls.find(c => typeof c === 'object' && c.route_no)
  assert.equal(submitted.route_no, '022')
  assert.equal(submitted.departure_pad_id, '')
  const template = parse(orderSource).descriptor.template.content
  assert.doesNotMatch(template, /label="航线编号"|label="方向"|showRoutePicker/)
  h.stop()
})

test('切换起点同步清除目的地及旧航线，不允许选不在可达列表的地点', async () => {
  const h = orderHarness(platformHttp())
  await h.initialize(); await selectPlatformPair(h)
  h.openPadSelect('departure'); h.onPadSelected(h.pickerPads.value[1])
  assert.equal(h.form.start_site_no, '03')
  assert.equal(h.form.end_site_no, '')
  assert.equal(h.form.route_no, '')
  assert.equal(h.arrivalSites.value.length, 0)
  assert.equal(h.estimate.value, null)
  await settle()
  h.openPadSelect('arrival'); h.onPadSelected({ id: 'not-reachable' })
  assert.equal(h.form.end_site_no, '')
  h.onPadSelected(h.pickerPads.value[0])
  assert.equal(h.form.end_site_no, '08')
  h.stop()
})

test('旧起点的晚到航线响应不能覆盖新起点，反向值原样带入', async () => {
  const gates = []
  const h = orderHarness(platformHttp(() => { const gate = deferred(); gates.push(gate); return gate.promise }))
  await h.initialize()
  h.form.start_site_no = '02'
  h.form.start_site_no = '03'
  assert.equal(gates.length, 2)
  gates[1].resolve({ data: { success: true, data: testEnds('03', 'REVERSE') } }); await settle()
  h.form.end_site_no = '08'
  assert.equal(h.form.direction, 'REVERSE')
  gates[0].resolve({ data: { success: true, data: { ...testEnds('02'), ends: [] } } }); await settle()
  assert.equal(h.arrivalSites.value.length, 1)
  assert.equal(h.form.route_no, '022')
  assert.equal(h.form.direction, 'REVERSE')
  h.stop()
})

test('航线空列表或网络失败阻断平台下单，重试加载不回退本地站点', async () => {
  let reply = { data: { success: true, data: { startSite: testSites[0], ends: [] } } }
  const h = orderHarness(platformHttp(async () => {
    if (reply instanceof Error) throw reply
    return reply
  }))
  await h.initialize()
  h.form.start_site_no = '02'; await settle()
  assert.equal(h.routesError.value, '')
  assert.equal(h.arrivalSites.value.length, 0)
  h.itemImages.value = [{ status: 'done', uploadedUrl: '/uploads/test.jpg' }]
  await h.onSubmit()
  assert.ok(!h.calls.some(c => typeof c === 'object'))
  reply = new Error('模拟查询失败')
  await h.loadRouteEnds()
  assert.ok(h.routesError.value)
  assert.equal(h.form.route_no, '')
  reply = { data: { success: true, data: testEnds() } }
  await h.loadRouteEnds()
  assert.equal(h.routesError.value, '')
  assert.equal(h.arrivalSites.value.length, 1)
  assert.equal(h.store.pads.length, 0)
  h.stop()
})

test('平台草稿恢复地点后重新查询航线，不保存过时航线编号', async () => {
  draft.saveMedicalDraft('user-a', { start_site_no: '02', end_site_no: '08', route_no: 'old', direction: 'old', receiver_name: '草稿收件人' })
  assert.equal(draft.loadMedicalDraft('user-a').route_no, undefined)
  const http = platformHttp(), h = orderHarness(http)
  await h.initialize()
  assert.equal(h.form.start_site_no, '02')
  assert.equal(h.form.end_site_no, '08')
  assert.equal(h.form.route_no, '022')
  assert.equal(h.form.receiver_name, '草稿收件人')
  assert.equal(http.requests.filter(r => r.url.endsWith('/delivery/ends')).length, 1)
  h.stop()
})

test('旧本地草稿或失效目的地保留联系人物品，要求重选而不按名称猜映射', async () => {
  for (const fields of [
    { departure_pad_id: '02', arrival_pad_id: '08' },
    { start_site_no: '02', end_site_no: 'removed' },
    { start_site_no: 'removed', end_site_no: '08' }
  ]) {
    draft.saveMedicalDraft('user-a', { ...fields, receiver_name: '保留联系人', item_quantity: '3' })
    const h = orderHarness(platformHttp())
    await h.initialize()
    assert.equal(h.form.end_site_no, '')
    assert.equal(h.form.departure_pad_id, '')
    assert.equal(h.form.route_no, '')
    assert.equal(h.form.receiver_name, '保留联系人')
    assert.equal(h.form.item_quantity, '3')
    assert.ok(h.calls.some(c => typeof c === 'string' && c.includes('失效')))
    h.stop()
  }
})

test('后端提示航线失效后刷新可达列表，清除目的地且不自动再次提交', async () => {
  const http = platformHttp(), h = orderHarness(http)
  await h.initialize(); await selectPlatformPair(h)
  let submits = 0
  h.store.createOrder = async () => { submits++; throw { response: { data: { message: '配送航线已失效，请重新选择' } } } }
  h.itemImages.value = [{ status: 'done', uploadedUrl: '/uploads/test.jpg' }]
  await h.onSubmit()
  assert.equal(submits, 1)
  assert.equal(h.form.end_site_no, '')
  assert.equal(h.form.route_no, '')
  assert.equal(http.requests.filter(r => r.url.endsWith('/delivery/ends')).length, 2)
  assert.equal(h.form.item_images.length, 1)
  h.stop()
})

test('卸载和切换账号后晚到航线响应不能恢复选择，也不能提交旧账号草稿', async () => {
  for (const unmount of [false, true]) {
    draft.clearMedicalDraft()
    const gate = deferred()
    const h = orderHarness(platformHttp(() => gate.promise))
    await h.initialize()
    h.form.start_site_no = '02'
    if (unmount) h.unmount()
    else localStorage.setItem('user', JSON.stringify({ id: 'user-b' }))
    gate.resolve({ data: { success: true, data: testEnds() } }); await settle()
    assert.equal(h.routeEnds.value.length, 0)
    assert.equal(h.form.route_no, '')
    h.stop()
  }
})
