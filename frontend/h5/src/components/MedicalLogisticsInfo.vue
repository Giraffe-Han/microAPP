<template>
  <van-cell-group v-if="order.logistics" inset title="物流平台信息">
    <van-cell title="推送结果" :value="pushLabel" />
    <van-cell v-if="sync.cancel_pending" title="取消进度" value="取消结果待核对，请勿重复下单" />
    <van-cell title="平台运单号" :value="sync.waybill_no || '待接收'" />
    <van-cell title="平台配送状态" :value="sync.platform_status || '等待查询'" />
    <van-cell title="最后同步" :value="formatTime(sync.last_synced_at)" label="配送进度定时同步，并非实时数据" />
    <van-cell v-if="sync.last_error" title="同步提示" :label="sync.last_error" />
    <van-cell title="期望配送开始" :value="formatTime(sync.expected_start_time)" />
    <van-cell title="期望配送结束" :value="formatTime(sync.expected_end_time)" />
    <van-cell v-if="sync.plan_start_time" title="平台计划开始" :value="formatTime(sync.plan_start_time)" />
    <van-cell v-if="sync.plan_end_time" title="平台计划结束" :value="formatTime(sync.plan_end_time)" />
    <van-cell v-if="sync.aircraft_no" title="航空器编号" :value="sync.aircraft_no" />
    <van-cell v-if="sync.route_name" title="航线" :value="sync.route_name" />
    <van-cell v-if="sync.confirm_time" title="平台确认时间" :value="formatTime(sync.confirm_time)" />
    <van-cell v-if="sync.actual_takeoff_time" title="实际起飞" :value="formatTime(sync.actual_takeoff_time)" />
    <van-cell v-if="sync.actual_landing_time" title="实际降落" :value="formatTime(sync.actual_landing_time)" />
    <van-cell v-if="sync.contact_phone" title="配送联系人" :value="`${sync.contact_name || ''} ${sync.contact_phone}`" is-link :url="`tel:${sync.contact_phone}`" />
    <van-cell v-else title="配送协助" label="取消受限或配送异常时，请联系专门的配送联系人" />
  </van-cell-group>
  <van-cell-group v-if="order.exception_info || sync.exception_info" inset title="异常记录">
    <van-cell v-if="order.exception_info" :title="order.exception_info.label || '异常提示'" :label="order.exception_info.description" />
    <van-cell v-if="sync.exception_info" :title="sync.exception_info.label || '平台异常'" :label="sync.exception_info.description" />
    <van-cell title="处理说明" label="异常记录不代表已完成或已取消，请联系配送联系人核对。" />
  </van-cell-group>
  <van-cell-group v-if="order.status === 'completed'" inset title="完成与签收记录">
    <van-cell v-if="order.completion_info?.method === 'logistics'" title="物流平台配送完成" label="配送完成与收件人签收分别记录" />
    <van-cell v-else-if="order.completion_info?.method === 'timeout'" title="历史系统超时完成" label="该历史记录不代表用户确认签收" />
    <van-cell v-else-if="order.completion_info?.method === 'legacy_delivery'" title="历史配送已完成" />
    <van-cell v-else-if="order.completion_info?.method === 'receiver'" title="历史收件人签收完成" />
    <van-cell v-else title="配送已完成" />
    <van-cell v-if="order.receipt_info" title="收件人已确认签收" :value="formatTime(order.receipt_info.confirmed_at)" />
    <van-cell v-else title="尚无收件人签收记录" label="收件人可另行确认签收，不影响订单已完成状态" />
  </van-cell-group>
</template>

<script setup>
import { computed } from 'vue'
const props = defineProps({ order: { type: Object, required: true } })
const sync = computed(() => props.order.logistics || {})
const pushLabel = computed(() => ({ pending: '待推送', pushing: '推送中', synced: '已接收', failed: '推送失败，自动重试中', rejected: '参数校验未通过，需后台处理', cancelled: '已取消，未推送' }[sync.value.push_status] || '未推送'))
function formatTime(time) {
  if (!time) return '-'
  return new Date(time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}
</script>
