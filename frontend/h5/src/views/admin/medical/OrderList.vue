 <template>
  <div class="medical-order-list">
    <DataToolbar>
      <template #filters>
        <van-dropdown-menu>
          <van-dropdown-item v-model="filters.status" :options="statusOptions" @change="fetchOrders" />
        </van-dropdown-menu>
        <van-search v-model="filters.keyword" placeholder="订单号/寄件人/收件人" show-action @search="fetchOrders" @clear="fetchOrders" style="flex:1; padding: 0;">
          <template #action>
            <span @click="fetchOrders">搜索</span>
          </template>
        </van-search>
      </template>
      <template #actions>
        <van-button type="default" size="small" icon="replay" @click="fetchOrders">刷新</van-button>
      </template>
    </DataToolbar>

    <div style="font-size: 12px; color: #86868b; margin-bottom: 8px;">统计范围：当前已加载的订单</div>
    <!-- 统计卡片 -->
    <div class="stats-row">
      <div class="stat-card">
        <span class="stat-value">{{ stats.pending }}</span>
        <span class="stat-label">待接单</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">{{ stats.delivering }}</span>
        <span class="stat-label">配送中</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">{{ stats.exception }}</span>
        <span class="stat-label">异常</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">{{ stats.today }}</span>
        <span class="stat-label">今日新增</span>
      </div>
    </div>

    <!-- 订单列表 -->
    <van-empty v-if="!loading && orders.length === 0" description="暂无订单数据" />

    <van-list v-model:loading="loadingMore" :finished="finished" finished-text="没有更多了" @load="loadMore">
      <van-cell-group v-for="order in orders" :key="order.id" inset style="margin-bottom: 12px; border-radius: 10px;">
        <van-cell :border="false">
          <template #title>
            <div class="order-header">
              <span class="order-no">{{ order.order_no }}</span>
              <van-tag :type="getStatusType(order.status)" size="medium">{{ getStatusLabel(order.status) }}</van-tag>
            </div>
          </template>
          <template #label>
            <div class="order-info">
              <div class="route-line">
                <span class="from">{{ order.sender?.name || order.sender_name }} · {{ order.route?.departure_name || order.pickup_pad_name || '取件点' }}</span>
                <span class="arrow">→</span>
                <span class="to">{{ order.receiver?.name || order.receiver_name }} · {{ order.route?.arrival_name || order.delivery_pad_name || '送达点' }}</span>
              </div>
              <div class="meta-line">
                <span>{{ order.item?.type_label || order.item_type_label || order.item_type }}</span>
                <span>{{ order.urgency_label || order.urgency }}</span>
                <span v-if="order.logistics">{{ order.logistics.waybill_no || '待推送' }} · {{ order.logistics.platform_status || '等待同步' }}</span>
                <span>{{ formatTime(order.created_at) }}</span>
              </div>
            </div>
          </template>
        </van-cell>
        <van-cell :border="false">
          <template #title>
            <div class="order-actions">
              <van-button v-if="order.status === 'pending'" type="primary" size="small" @click="handleAccept(order)">确认订单</van-button>
              <van-button v-if="canRetry(order)" type="warning" size="small" @click="handleRetry(order)">重试推送</van-button>
              <van-button v-if="canCancel(order)" type="danger" size="small" plain @click="handleCancel(order)">取消订单</van-button>
              <van-button v-if="order.status === 'accepted' && !order.logistics" type="primary" size="small" @click="handlePickup(order)">标记取件</van-button>
              <van-button v-if="order.status === 'pickup' && !order.logistics" type="primary" size="small" @click="handleDeliver(order)">开始配送</van-button>
              <van-button v-if="order.status === 'delivering' && !order.logistics" type="success" size="small" @click="handleDelivered(order)">已送达</van-button>
              <van-button v-if="order.status === 'delivered' && !order.logistics" type="success" size="small" @click="handleComplete(order)">确认完成</van-button>
              <van-button v-if="['pending','accepted','pickup','delivering','delivered'].includes(order.status)" type="danger" size="small" plain @click="handleException(order)">异常</van-button>
              <van-button size="small" plain @click="showDetail(order)">详情</van-button>
            </div>
          </template>
        </van-cell>
      </van-cell-group>
    </van-list>

    <!-- 订单详情弹窗 -->
    <van-popup v-model:show="detailVisible" position="bottom" :style="{ height: '85%' }" round>
      <div class="detail-popup" v-if="currentOrder">
        <div class="detail-header">
          <h3>订单详情</h3>
          <van-tag :type="getStatusType(currentOrder.status)" size="large">{{ getStatusLabel(currentOrder.status) }}</van-tag>
        </div>

        <van-cell-group title="基本信息" inset>
          <van-cell title="订单号" :value="currentOrder.order_no" />
          <van-cell title="紧急程度" :value="currentOrder.urgency_label || currentOrder.urgency" />
          <van-cell title="创建时间" :value="formatTime(currentOrder.created_at)" />
        </van-cell-group>

        <MedicalLogisticsInfo :order="currentOrder" />

        <van-cell-group title="寄件信息" inset>
          <van-cell title="寄件人" :value="currentOrder.sender?.name || currentOrder.sender_name" />
          <van-cell title="联系电话" :value="currentOrder.sender?.phone || currentOrder.sender_phone" is-link :url="'tel:' + (currentOrder.sender?.phone || currentOrder.sender_phone)" />
          <van-cell title="取件点" :value="currentOrder.route?.departure_name || currentOrder.pickup_pad_name" />
        </van-cell-group>

        <van-cell-group title="收件信息" inset>
          <van-cell title="收件人" :value="currentOrder.receiver?.name || currentOrder.receiver_name" />
          <van-cell title="联系电话" :value="currentOrder.receiver?.phone || currentOrder.receiver_phone" is-link :url="'tel:' + (currentOrder.receiver?.phone || currentOrder.receiver_phone)" />
          <van-cell title="送达点" :value="currentOrder.route?.arrival_name || currentOrder.delivery_pad_name" />
        </van-cell-group>

        <van-cell-group title="物品信息" inset>
          <van-cell title="物品类型" :value="currentOrder.item?.type_label || currentOrder.item_type_label || currentOrder.item_type" />
          <van-cell v-if="currentOrder.item?.description" title="备注" :label="currentOrder.item.description" />
          <van-cell title="数量" :value="currentOrder.item?.quantity ? `${currentOrder.item.quantity}${currentOrder.item.unit || ''}` : (currentOrder.item?.weight ? currentOrder.item.weight + 'kg' : (currentOrder.weight ? currentOrder.weight + 'kg' : '-'))" />
          <van-cell title="温控要求" :value="currentOrder.item?.temp_labels?.join('、') || '无'" />
          <van-cell v-if="currentOrder.remark" title="备注" :value="currentOrder.remark" />
        </van-cell-group>

        <van-cell-group title="时间线" inset v-if="currentOrder.timeline && currentOrder.timeline.length">
          <van-cell v-for="(item, idx) in currentOrder.timeline" :key="idx" :title="item.label || item.action_label || item.action" :value="formatTime(item.time)" :label="item.remark || ''" />
        </van-cell-group>

        <div class="detail-actions">
          <van-button v-if="currentOrder.status === 'pending'" type="primary" block @click="handleAccept(currentOrder); detailVisible = false;">确认订单</van-button>
          <van-button v-if="canRetry(currentOrder)" type="warning" block @click="handleRetry(currentOrder)">重试推送</van-button>
          <van-button v-if="canCancel(currentOrder)" type="danger" block @click="handleCancel(currentOrder)">取消订单</van-button>
          <van-button v-if="currentOrder.status === 'accepted' && !currentOrder.logistics" type="primary" block @click="handlePickup(currentOrder); detailVisible = false;">标记取件</van-button>
          <van-button v-if="currentOrder.status === 'pickup' && !currentOrder.logistics" type="primary" block @click="handleDeliver(currentOrder); detailVisible = false;">开始配送</van-button>
          <van-button v-if="currentOrder.status === 'delivering' && !currentOrder.logistics" type="success" block @click="handleDelivered(currentOrder); detailVisible = false;">已送达</van-button>
          <van-button v-if="currentOrder.status === 'delivered' && !currentOrder.logistics" type="success" block @click="handleComplete(currentOrder); detailVisible = false;">确认完成</van-button>
          <van-button v-if="['pending','accepted','pickup','delivering','delivered'].includes(currentOrder.status)" type="danger" plain block @click="handleException(currentOrder)">标记异常</van-button>
        </div>
      </div>
    </van-popup>

    <!-- 异常备注弹窗 -->
    <van-dialog v-model:show="exceptionVisible" title="标记异常" show-cancel-button @confirm="confirmException">
      <van-field v-model="exceptionRemark" type="textarea" rows="3" placeholder="请输入异常说明" style="margin: 16px;" />
    </van-dialog>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted, onBeforeUnmount, watch } from 'vue'
import { showSuccessToast, showFailToast, showConfirmDialog } from 'vant'
import MedicalLogisticsInfo from '@/components/MedicalLogisticsInfo.vue'
import axios from '@/utils/http'
import DataToolbar from '../components/DataToolbar.vue'

const statusOptions = [
  { text: '全部状态', value: '' },
  { text: '待接单', value: 'pending' },
  { text: '已确认', value: 'accepted' },
  { text: '待取件', value: 'pickup' },
  { text: '配送中', value: 'delivering' },
  { text: '已送达', value: 'delivered' },
  { text: '已完成', value: 'completed' },
  { text: '已取消', value: 'cancelled' },
  { text: '异常', value: 'exception' }
]

const statusMap = {
  pending: '待接单',
  accepted: '已确认',
  pickup: '待取件',
  delivering: '配送中',
  delivered: '已送达',
  completed: '已完成',
  cancelled: '已取消',
  exception: '异常'
}

const statusTypeMap = {
  pending: 'warning',
  accepted: 'primary',
  pickup: 'primary',
  delivering: 'primary',
  delivered: 'success',
  completed: 'success',
  cancelled: 'default',
  exception: 'danger'
}

const filters = reactive({ status: '', keyword: '' })
const orders = ref([])
const loading = ref(false)
const loadingMore = ref(false)
const finished = ref(false)
const page = ref(1)
const pageSize = 20

const stats = reactive({ pending: 0, delivering: 0, exception: 0, today: 0 })

const detailVisible = ref(false)
const currentOrder = ref(null)
const exceptionVisible = ref(false)
const exceptionRemark = ref('')
const exceptionOrderId = ref(null)

const getStatusLabel = (status) => statusMap[status] || status
const getStatusType = (status) => statusTypeMap[status] || 'default'

const formatTime = (t) => {
  if (!t) return '-'
  const d = new Date(t)
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
}

let disposed = false
let listRequestId = 0
let detailRequestId = 0
let detailInFlight = 0
let listTimer, detailTimer
const busyOrders = new Set()
const listParams = (nextPage, limit = pageSize) => ({
  page: nextPage, limit, status: filters.status || undefined, search: filters.keyword || undefined
})

const fetchOrders = async ({ silent = false, preserve = false } = {}) => {
  if (disposed || (silent && (document.hidden || loading.value || loadingMore.value))) return
  const requestId = ++listRequestId
  const requestedPages = preserve ? page.value : 1
  loading.value = true
  loadingMore.value = false
  try {
    const res = await axios.get('/api/medical/orders', { params: listParams(1, requestedPages * pageSize), timeout: 15000 })
    if (disposed || requestId !== listRequestId) return
    if (res.data?.success) {
      orders.value = res.data.data.list || res.data.data || []
      page.value = Math.max(1, Math.ceil(orders.value.length / pageSize))
      const total = res.data.total ?? res.data.data.total ?? orders.value.length
      finished.value = orders.value.length >= total
      computeStats()
    }
  } catch (err) {
    if (!disposed && requestId === listRequestId && !silent) showFailToast(err.response?.data?.message || '获取订单失败')
  } finally {
    if (requestId === listRequestId) loading.value = false
  }
}

const loadMore = async () => {
  if (disposed || finished.value || loading.value) { loadingMore.value = false; return }
  const requestId = listRequestId
  const nextPage = page.value + 1
  try {
    const res = await axios.get('/api/medical/orders', { params: listParams(nextPage), timeout: 15000 })
    if (disposed || requestId !== listRequestId) return
    if (res.data?.success) {
      const list = res.data.data.list || res.data.data || []
      orders.value.push(...list)
      page.value = nextPage
      finished.value = orders.value.length >= (res.data.total ?? Infinity) || list.length < pageSize
      computeStats()
    }
  } catch (err) {
    if (!disposed && requestId === listRequestId) showFailToast('加载更多失败，请重试')
  } finally {
    if (requestId === listRequestId) loadingMore.value = false
  }
}

const computeStats = () => {
  const day = time => new Date(time).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })
  const today = day(Date.now())
  stats.pending = orders.value.filter(o => o.status === 'pending').length
  stats.delivering = orders.value.filter(o => ['accepted', 'pickup', 'delivering'].includes(o.status)).length
  stats.exception = orders.value.filter(o => o.status === 'exception').length
  stats.today = orders.value.filter(o => o.created_at && day(o.created_at) === today).length
}

const refreshDetail = async (initial = false) => {
  if (disposed || !detailVisible.value || !currentOrder.value || document.hidden || detailInFlight) return
  if (!initial && ['completed', 'cancelled'].includes(currentOrder.value.status)) return
  const id = currentOrder.value.id
  const requestId = ++detailRequestId
  detailInFlight = requestId
  try {
    const res = await axios.get(`/api/medical/orders/${id}`, { timeout: 15000 })
    if (!disposed && detailVisible.value && requestId === detailRequestId && res.data?.success) currentOrder.value = res.data.data
  } catch (err) {
    if (!disposed && requestId === detailRequestId && initial) showFailToast(err.response?.data?.message || '获取详情失败')
  } finally {
    if (detailInFlight === requestId) detailInFlight = 0
  }
}

const showDetail = (order) => {
  detailRequestId++
  detailInFlight = 0
  currentOrder.value = order
  detailVisible.value = true
  void refreshDetail(true)
}

const canRetry = order => ['accepted', 'pickup'].includes(order.status) && !order.logistics?.cancel_pending && ['failed', 'rejected'].includes(order.logistics?.push_status)
const canCancel = order => ['pending', 'accepted', 'pickup'].includes(order.status) && !order.logistics?.cancel_pending && (!order.logistics?.platform_status || order.logistics.platform_status === '待配送')

const performAction = async (order, action, message, body) => {
  if (busyOrders.has(order.id)) return
  busyOrders.add(order.id)
  try {
    const res = await axios.post(`/api/medical/orders/${order.id}/${action}`, body, { timeout: 20000 })
    if (!disposed) {
      if (res.data?.success) showSuccessToast(res.data.message || message)
      else showFailToast(res.data?.message || '操作未完成')
    }
  } catch (err) {
    if (!disposed) showFailToast(err.response?.data?.message || '操作未确认，请刷新订单查看')
  } finally {
    busyOrders.delete(order.id)
    if (!disposed) {
      await fetchOrders({ preserve: true })
      // 操作后的详情请求使此前的轮询响应失效。
      detailRequestId++
      detailInFlight = 0
      await refreshDetail(true)
    }
  }
}

const handleAccept = order => performAction(order, 'accept', '订单已确认')
const handleRetry = order => performAction(order, 'logistics/retry', '推送成功')
const handlePickup = order => performAction(order, 'pickup', '已标记取件')
const handleDeliver = order => performAction(order, 'deliver', '开始配送')
const handleDelivered = order => performAction(order, 'delivered', '已送达')
const handleComplete = order => performAction(order, 'complete', '已完成')
const handleCancel = async (order) => {
  try {
    await showConfirmDialog({ title: '取消订单', message: '已推送的订单需要物流平台确认取消，未确认前不会显示取消成功。确定继续？' })
  } catch { return }
  if (!disposed) await performAction(order, 'cancel', '订单已取消', { reason_type: 'other', reason_detail: '后台管理员取消订单' })
}

const handleException = (order) => {
  exceptionOrderId.value = order.id
  exceptionRemark.value = ''
  exceptionVisible.value = true
}
const confirmException = () => performAction({ id: exceptionOrderId.value }, 'exception', '已标记异常', {
  exception_type: 'OTHER', description: exceptionRemark.value
})

watch(detailVisible, visible => {
  if (!visible) { detailRequestId++; detailInFlight = 0 }
})
const onVisible = () => {
  if (!document.hidden) { void fetchOrders({ silent: true, preserve: true }); void refreshDetail() }
}
onMounted(() => {
  void fetchOrders()
  listTimer = setInterval(() => { void fetchOrders({ silent: true, preserve: true }) }, 60000)
  detailTimer = setInterval(() => { void refreshDetail() }, 15000)
  document.addEventListener('visibilitychange', onVisible)
})
onBeforeUnmount(() => {
  disposed = true
  listRequestId++
  detailRequestId++
  clearInterval(listTimer)
  clearInterval(detailTimer)
  document.removeEventListener('visibilitychange', onVisible)
})
</script>

<style scoped>
.medical-order-list {
  padding-bottom: 20px;
}

.stats-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-bottom: 16px;
}

.stat-card {
  background: #fff;
  border-radius: 10px;
  padding: 14px;
  text-align: center;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
}

.stat-value {
  display: block;
  font-size: 24px;
  font-weight: 700;
  color: var(--accent-color, #0071e3);
}

.stat-label {
  display: block;
  font-size: 12px;
  color: var(--text-secondary, #86868b);
  margin-top: 4px;
}

.order-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.order-no {
  font-weight: 600;
  font-size: 14px;
}

.order-info {
  margin-top: 6px;
}

.route-line {
  font-size: 13px;
  margin-bottom: 4px;
}

.route-line .arrow {
  margin: 0 6px;
  color: var(--accent-color, #0071e3);
}

.meta-line {
  display: flex;
  gap: 10px;
  font-size: 12px;
  color: var(--text-secondary, #86868b);
}

.order-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.detail-popup {
  padding: 20px;
  overflow-y: auto;
  height: 100%;
}

.detail-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}

.detail-header h3 {
  margin: 0;
  font-size: 18px;
}

.detail-actions {
  margin-top: 20px;
  padding-bottom: 30px;
}

.detail-actions .van-button {
  margin-bottom: 10px;
}

@media (max-width: 767px) {
  .stats-row {
    grid-template-columns: repeat(2, 1fr);
  }
}
</style>
