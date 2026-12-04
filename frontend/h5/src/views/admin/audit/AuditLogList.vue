<template>
  <div class="audit-page">
    <DataToolbar>
      <template #filters>
        <van-search
          v-model="keyword"
          placeholder="操作人 / 对象ID / IP / 内容"
          shape="round"
          class="audit-search"
          @search="onSearch"
          @clear="onSearch"
        />
        <div class="action-filter">
          <van-dropdown-menu>
            <van-dropdown-item v-model="action" :options="actionOptions" @change="onSearch" />
          </van-dropdown-menu>
        </div>
      </template>
      <template #actions>
        <van-button type="default" size="small" icon="replay" @click="fetchLogs">刷新</van-button>
      </template>
    </DataToolbar>

    <van-empty v-if="!loading && logs.length === 0" description="暂无操作记录" />

    <div v-else class="log-list">
      <div v-for="log in logs" :key="log.id" class="log-card">
        <div class="log-head">
          <van-tag :type="actionTagType(log.action)" plain>{{ log.actionLabel }}</van-tag>
          <span class="log-time">{{ formatTime(log.time) }}</span>
        </div>
        <div class="log-body">
          <div class="row">
            <span class="k">操作人</span>
            <span class="v">{{ log.actorName || '-' }}<template v-if="log.actorRole">（{{ log.actorRole }}）</template></span>
          </div>
          <div v-if="log.targetId" class="row">
            <span class="k">操作对象</span>
            <span class="v">{{ log.targetType ? log.targetType + ' · ' : '' }}{{ log.targetId }}</span>
          </div>
          <div v-if="log.ip" class="row"><span class="k">IP</span><span class="v">{{ log.ip }}</span></div>
          <div v-if="hasDetail(log)" class="row">
            <span class="k">详情</span>
            <span class="v detail">{{ formatDetail(log.detail) }}</span>
          </div>
        </div>
      </div>
    </div>

    <van-pagination
      v-if="pagination.totalPages > 1"
      v-model="page"
      class="audit-pagination"
      :total-items="pagination.total"
      :items-per-page="pagination.limit"
      :show-page-size="5"
      force-ellipses
      @change="fetchLogs"
    />
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import axios from '@/utils/http'
import { showFailToast } from 'vant'
import DataToolbar from '../components/DataToolbar.vue'

const PAGE_SIZE = 20

const loading = ref(false)
const logs = ref([])
const keyword = ref('')
const action = ref('')
const page = ref(1)
const actions = ref({})
const pagination = ref({ page: 1, limit: PAGE_SIZE, total: 0, totalPages: 0 })

const actionOptions = computed(() => [
  { text: '全部操作', value: '' },
  ...Object.entries(actions.value).map(([value, text]) => ({ text, value }))
])

const actionTagType = (a = '') => {
  if (a.endsWith('failed') || a === 'user.cancel') return 'danger'
  if (a.startsWith('user.') || a.startsWith('root.') || a.startsWith('rbac.')) return 'warning'
  if (a.startsWith('auth.')) return 'primary'
  return 'default'
}

const formatTime = (iso) => {
  if (!iso) return '-'
  const d = new Date(iso)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const hasDetail = (log) => log.detail && Object.keys(log.detail).length > 0

const formatDetail = (detail) => {
  try {
    return JSON.stringify(detail)
  } catch (e) {
    return String(detail)
  }
}

const fetchLogs = async () => {
  loading.value = true
  try {
    const params = { page: page.value, limit: PAGE_SIZE }
    const kw = keyword.value.trim()
    if (kw) params.keyword = kw
    if (action.value) params.action = action.value
    const res = await axios.get('/api/admin/audit-logs', { params })
    logs.value = Array.isArray(res.data?.data) ? res.data.data : []
    if (res.data?.actions) actions.value = res.data.actions
    if (res.data?.pagination) pagination.value = res.data.pagination
  } catch (error) {
    showFailToast(error?.response?.data?.message || '获取操作日志失败')
    console.error(error)
  } finally {
    loading.value = false
  }
}

const onSearch = () => {
  page.value = 1
  fetchLogs()
}

onMounted(fetchLogs)
</script>

<style scoped>
.audit-search {
  flex: 1;
  min-width: 0;
  padding: 0;
  background: transparent;
}

.action-filter {
  min-width: 130px;
}

.action-filter :deep(.van-dropdown-menu__bar) {
  height: 34px;
  box-shadow: none;
  background: transparent;
}

.log-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.log-card {
  background: var(--bg-primary, #fff);
  border-radius: var(--card-radius, 12px);
  box-shadow: var(--card-shadow, 0 1px 3px rgba(0, 0, 0, 0.08));
  padding: 12px 16px;
}

.log-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.log-time {
  font-size: 12px;
  color: var(--text-secondary, #86868b);
}

.log-body .row {
  display: flex;
  gap: 12px;
  font-size: 13px;
  line-height: 1.7;
}

.log-body .k {
  flex-shrink: 0;
  width: 64px;
  color: var(--text-secondary, #86868b);
}

.log-body .v {
  flex: 1;
  min-width: 0;
  color: var(--text-color, #1d1d1f);
  word-break: break-all;
}

.log-body .detail {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.audit-pagination {
  margin-top: 14px;
}
</style>
