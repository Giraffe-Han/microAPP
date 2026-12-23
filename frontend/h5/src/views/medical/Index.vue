<template>
  <div class="medical-workbench">
    <van-nav-bar title="医疗配送" left-arrow fixed placeholder @click-left="onBack">
      <template #right><van-icon name="ellipsis" size="20" aria-label="更多功能" @click="showMore = true" /></template>
    </van-nav-bar>
    <van-pull-refresh v-model="refreshing" @refresh="reload">
      <div class="workbench-content">
        <div v-if="certError" class="registration-notice" role="status">
          <span>身份登记状态加载失败</span><button type="button" @click="reload">重试</button>
        </div>
        <div v-else-if="certStatus === 'none' && showRegistrationNotice" class="registration-notice" role="status">
          <span>首次下单需登记姓名和所属单位</span>
          <button type="button" @click="router.push('/medical/certification')">去登记</button>
          <button type="button" aria-label="关闭提示" @click="showRegistrationNotice = false"><van-icon name="cross" /></button>
        </div>
        <div v-else-if="certStatus === 'pending' || certStatus === 'rejected'" class="registration-notice" role="status">
          <span>{{ certStatus === 'pending' ? '身份登记审核中' : '身份登记未通过，请修改资料' }}</span>
          <button type="button" @click="router.push('/medical/certification/status')">查看详情</button>
        </div>

        <section class="dispatch-section">
          <img class="dispatch-photo" :src="medicalCover" alt="" fetchpriority="high" />
          <h2 class="dispatch-caption">医疗物资配送</h2>
          <van-button type="primary" native-type="button" class="dispatch-button" :loading="certLoading" @click="createOrder">立即下单<van-icon name="arrow" /></van-button>
        </section>

        <div class="order-shortcuts">
          <button type="button" @click="router.push('/medical/orders')"><van-icon name="logistics" /><span>我的寄件</span><small>{{ totals.sent === null ? '查看订单' : `${totals.sent} 笔订单` }}</small><van-icon name="arrow" /></button>
          <button type="button" @click="router.push('/medical/received')"><van-icon name="orders-o" /><span>寄给我的</span><small>{{ totals.received === null ? '查看订单' : `${totals.received} 笔订单` }}</small><van-icon name="arrow" /></button>
        </div>

        <section class="recent-section">
          <div class="section-heading"><h2>近期订单</h2><button type="button" @click="viewAll">查看全部<van-icon name="arrow" /></button></div>
          <van-tabs v-model:active="activeTab" color="var(--accent-color)" title-active-color="var(--text-color)">
            <van-tab title="我的寄件" name="sent" />
            <van-tab title="寄给我的" name="received" />
          </van-tabs>
          <div v-if="orderLoading[activeTab]" class="list-message"><van-loading size="20px">正在加载订单</van-loading></div>
          <div v-else-if="orderErrors[activeTab]" class="list-message"><p>{{ orderErrors[activeTab] }}</p><van-button plain size="small" native-type="button" @click="reload">重新加载</van-button></div>
          <template v-else>
            <button v-for="order in recentOrders[activeTab]" :key="order.id" type="button" class="recent-order" @click="router.push(`/medical/orders/${encodeURIComponent(order.id)}`)">
              <div class="order-header"><span class="order-number">{{ order.order_no }}</span><span class="order-status" :class="{ 'status-attention': needsAttention(order) }">{{ order.status_label || '状态待更新' }}</span></div>
              <p v-if="order.exception_info || order.logistics?.exception_info" class="exception-note">异常提示：{{ order.exception_info?.label || order.logistics?.exception_info?.label }}</p>
              <div class="order-route"><span>{{ order.route?.departure_name || '起送点待确认' }}</span><van-icon name="arrow" /><span>{{ order.route?.arrival_name || '目的地待确认' }}</span></div>
              <div class="order-info"><span>{{ itemSummary(order) }}</span><span v-if="order.urgency !== 'normal'">{{ order.urgency_label }}</span></div>
              <div class="order-footer"><time>{{ formatTime(order.created_at) }}</time><span>{{ activeTab === 'received' && order.status === 'completed' && !order.receipt_info ? '待签收 · 查看详情' : '查看详情' }}<van-icon name="arrow" /></span></div>
            </button>
            <van-empty v-if="!recentOrders[activeTab].length" image="search" :description="activeTab === 'sent' ? '暂无寄件订单' : '暂无收件订单'" />
          </template>
        </section>
      </div>
    </van-pull-refresh>
    <van-action-sheet v-model:show="showMore" :actions="moreActions" cancel-text="取消" close-on-click-action @select="onMoreSelect" />
  </div>
</template>

<script setup>
import { ref, reactive, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { showFailToast } from 'vant'
import axios from '@/utils/http'
import { smartBack } from '@/utils/miniprogram'

const router = useRouter()
const medicalCover = '/api/service-covers/14.webp'
const onBack = () => smartBack(router)
const activeTab = ref('sent')
const refreshing = ref(false)
const showMore = ref(false)
const certStatus = ref('unknown')
const certLoading = ref(true)
const certError = ref(false)
const showRegistrationNotice = ref(false)
const recentOrders = reactive({ sent: [], received: [] })
const totals = reactive({ sent: null, received: null })
const orderLoading = reactive({ sent: true, received: true })
const orderErrors = reactive({ sent: '', received: '' })
const moreActions = [{ name: '常用联系人', path: '/medical/contacts' }, { name: '身份登记资料', path: '/medical/certification/status' }]
let generation = 0
let disposed = false

function readUserId() {
  try { return String(JSON.parse(localStorage.getItem('user') || 'null')?.id || '') } catch { return '' }
}
function noticeKey(userId) { return `medicalRegistrationNotice:v1:${encodeURIComponent(userId)}` }
function shouldShowRegistrationNotice(userId) {
  // 提示只影响展示，不保存认证结论；存储不可用时不反复打扰，下单仍校验。
  try { return Boolean(userId) && localStorage.getItem(noticeKey(userId)) !== 'shown' } catch { return false }
}
function rememberRegistrationNotice(userId) {
  try { if (userId) localStorage.setItem(noticeKey(userId), 'shown') } catch { /* 不阻断业务 */ }
}
function isCurrent(requestId, owner) { return !disposed && requestId === generation && owner === readUserId() }

async function loadCertification(requestId, owner) {
  try {
    const res = await axios.get('/api/medical/certification/status', { timeout: 15000 })
    if (!isCurrent(requestId, owner)) return
    if (!res.data?.success) throw new Error('身份登记状态加载失败')
    const status = res.data.data?.status || 'none'
    if (!['none', 'pending', 'approved', 'rejected'].includes(status)) throw new Error('未知身份登记状态')
    certStatus.value = status
    showRegistrationNotice.value = status === 'none' && shouldShowRegistrationNotice(owner)
    if (showRegistrationNotice.value) {
      await nextTick()
      if (isCurrent(requestId, owner)) rememberRegistrationNotice(owner)
    }
  } catch {
    if (isCurrent(requestId, owner)) certError.value = true
  } finally {
    if (isCurrent(requestId, owner)) certLoading.value = false
  }
}
async function loadOrders(kind, requestId, owner) {
  try {
    const endpoint = kind === 'sent' ? 'my' : 'received'
    const res = await axios.get(`/api/medical/orders/${endpoint}`, { params: { page: 1, limit: 5 }, timeout: 15000 })
    if (!isCurrent(requestId, owner)) return
    if (!res.data?.success || !Array.isArray(res.data.data)) throw new Error('订单加载失败')
    recentOrders[kind] = res.data.data.slice(0, 5)
    totals[kind] = res.data.total != null && Number.isFinite(Number(res.data.total)) && Number(res.data.total) >= 0 ? Number(res.data.total) : null
  } catch {
    if (isCurrent(requestId, owner)) orderErrors[kind] = '订单暂未加载成功，请重试'
  } finally {
    if (isCurrent(requestId, owner)) orderLoading[kind] = false
  }
}
async function reload() {
  const requestId = ++generation
  const owner = readUserId()
  certStatus.value = 'unknown'
  certLoading.value = true
  certError.value = false
  showRegistrationNotice.value = false
  for (const kind of ['sent', 'received']) {
    recentOrders[kind] = []
    totals[kind] = null
    orderErrors[kind] = ''
    orderLoading[kind] = true
  }
  await Promise.all([loadCertification(requestId, owner), loadOrders('sent', requestId, owner), loadOrders('received', requestId, owner)])
  if (isCurrent(requestId, owner)) refreshing.value = false
}
function createOrder() {
  if (certLoading.value) return
  if (certError.value || certStatus.value === 'unknown') { showFailToast('请先重新加载身份登记状态'); return }
  if (certStatus.value === 'approved') router.push('/medical/order/create')
  else if (certStatus.value === 'none') router.push('/medical/certification')
  else router.push('/medical/certification/status')
}
function viewAll() { router.push(activeTab.value === 'sent' ? '/medical/orders' : '/medical/received') }
function onMoreSelect(action) { router.push(action.path) }
function needsAttention(order) { return Boolean(order.exception_info || order.logistics?.exception_info) || (activeTab.value === 'received' && order.status === 'completed' && !order.receipt_info) }
function itemSummary(order) {
  const item = order.item || {}
  const amount = item.quantity != null ? `${item.quantity}${item.unit || ''}` : item.weight != null ? `${item.weight}kg` : ''
  return [item.type_label, amount].filter(Boolean).join(' · ') || '物品信息待完善'
}
function formatTime(value) {
  const date = new Date(value)
  return value && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '--'
}
onMounted(reload)
onBeforeUnmount(() => { disposed = true; ++generation })
</script>

<style scoped>
.medical-workbench { min-height: 100vh; max-width: var(--page-max-width); margin: 0 auto; background: var(--background-color); color: var(--text-color); padding-bottom: calc(16px + env(safe-area-inset-bottom)); }
.medical-workbench :deep(.van-nav-bar--fixed) { left: 50%; transform: translateX(-50%); width: 100%; max-width: var(--page-max-width); }
.medical-workbench :deep(.van-nav-bar .van-icon) { color: var(--accent-color); }
.workbench-content { padding: 16px 12px; }
.registration-notice { display: flex; align-items: center; gap: 8px; padding: 10px 12px; margin-bottom: 12px; background: var(--accent-light); border-radius: 8px; font-size: 12px; color: var(--text-secondary); }
.registration-notice > span { flex: 1; min-width: 0; line-height: 1.5; }
.registration-notice button, .section-heading button { border: 0; background: transparent; padding: 6px 0; color: var(--accent-color); font-size: 12px; flex-shrink: 0; cursor: pointer; }
.dispatch-section {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  box-sizing: border-box;
  aspect-ratio: 1.85;
  padding: 16px;
  border-radius: var(--card-radius);
  position: relative;
  isolation: isolate;
  overflow: hidden;
  background: #163451;
}
.dispatch-photo, .dispatch-section::after { position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1; }
.dispatch-photo { object-fit: cover; object-position: center 45%; }
.dispatch-section::after { content: ''; background: linear-gradient(transparent 38%, rgba(5, 24, 46, .88)); }
.dispatch-caption { margin: 0; font-size: 20px; line-height: 44px; color: #fff; }
.dispatch-button { height: 44px; padding: 0 14px; border-radius: 10px; background: var(--accent-color); border: 0; font-weight: 600; }
.dispatch-button .van-icon { margin-left: 6px; vertical-align: middle; }
.order-shortcuts { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 12px 0 24px; }
.order-shortcuts button { display: grid; grid-template-columns: 20px 1fr 12px; align-items: center; gap: 5px 8px; border: 0; border-radius: var(--card-radius); padding: 16px 12px; background: var(--bg-primary); text-align: left; color: var(--text-color); font-size: 14px; cursor: pointer; }
.order-shortcuts small { grid-column: 2; font-size: 12px; color: var(--text-secondary); }
.order-shortcuts .van-icon:first-child { color: var(--accent-color); font-size: 18px; }
.order-shortcuts .van-icon:last-child { grid-column: 3; grid-row: 1 / span 2; color: var(--text-tertiary); }
.section-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.section-heading h2 { font-size: 16px; font-weight: 600; margin: 0; }
.recent-section :deep(.van-tabs__wrap) { border-radius: 8px; overflow: hidden; margin-bottom: 12px; }
.recent-order { display: block; width: 100%; border: 0; text-align: left; background: var(--bg-primary); border-radius: var(--card-radius); padding: 16px; margin-top: 12px; color: var(--text-color); font: inherit; cursor: pointer; }
.order-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; font-size: 12px; margin-bottom: 12px; }
.order-number { color: var(--text-secondary); overflow-wrap: anywhere; min-width: 0; }
.order-status { color: var(--accent-color); flex-shrink: 0; }
.status-attention, .exception-note { color: var(--danger-color); }
.exception-note { font-size: 12px; margin-bottom: 8px; }
.order-route { display: flex; align-items: center; gap: 8px; font-size: 14px; line-height: 1.5; }
.order-route > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.order-route > .van-icon { color: var(--text-tertiary); flex-shrink: 0; }
.order-info, .order-footer { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; color: var(--text-secondary); line-height: 1.5; }
.order-info { margin: 10px 0; }
.order-footer { border-top: 1px solid var(--border-color); padding-top: 10px; }
.order-footer > span { flex-shrink: 0; }
.list-message { text-align: center; color: var(--text-secondary); font-size: 14px; padding: 32px 16px; }
.list-message p { margin-bottom: 12px; }
</style>
