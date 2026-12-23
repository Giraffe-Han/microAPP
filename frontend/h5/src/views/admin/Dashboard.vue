<template>
  <div class="dashboard">
    <section v-if="isRoot" class="admin-access">
      <div>
        <h2>管理员与权限</h2>
        <p>创建后台账号，按岗位分配功能和服务范围。</p>
      </div>
      <van-button round plain type="primary" to="/admin/users?scope=backend">分配权限</van-button>
      <van-button round type="primary" icon="plus" to="/admin/users?action=create">创建管理员</van-button>
    </section>
    <!-- Metric Cards -->
    <div class="metrics-grid">
      <MetricCard label="总订单" :value="stats.overview.totalOrders" :sub="roleLabel + '申请'" />
      <MetricCard label="待处理" :value="stats.overview.pendingOrders" value-color="#ff9f0a" sub="需跟进" />
      <MetricCard label="处理中" :value="stats.overview.processingOrders" value-color="#0071e3" />
      <MetricCard label="已完成" :value="stats.overview.completedOrders" value-color="#34c759" />
      <MetricCard v-if="showCompetition" label="赛事报名" :value="stats.overview.totalCompetition" value-color="#5856d6" />
      <MetricCard v-if="showUsers" label="用户数" :value="stats.overview.totalUsers" />
    </div>

    <!-- Charts -->
    <div class="charts-row">
      <div class="chart-card" :class="showCompetition ? 'chart-wide' : 'chart-full'">
        <h3 class="chart-title">订单趋势（近14天）</h3>
        <v-chart v-if="stats.orderTrend.some(point => point.count)" :option="trendOption" autoresize class="chart" />
        <div v-else class="chart-empty"><van-icon name="chart-trending-o" size="30" />近 14 天暂无订单</div>
      </div>
      <div v-if="showCompetition" class="chart-card chart-narrow">
        <h3 class="chart-title">赛事报名分布</h3>
        <v-chart v-if="stats.overview.totalCompetition" :option="pieOption" autoresize class="chart" />
        <div v-else class="chart-empty"><van-icon name="chart-trending-o" size="30" />暂无赛事报名</div>
      </div>
    </div>

    <div class="charts-row" v-if="showUsers">
      <div class="chart-card chart-wide">
        <h3 class="chart-title">用户增长</h3>
        <v-chart v-if="stats.userGrowth.some(point => point.count)" :option="userGrowthOption" autoresize class="chart" />
        <div v-else class="chart-empty"><van-icon name="chart-trending-o" size="30" />本期暂无新增用户</div>
      </div>
      <div class="chart-card chart-narrow">
        <h3 class="chart-title">订单状态分布</h3>
        <v-chart v-if="stats.overview.totalOrders" :option="statusOption" autoresize class="chart" />
        <div v-else class="chart-empty"><van-icon name="chart-trending-o" size="30" />暂无订单</div>
      </div>
    </div>

    <div class="charts-row" v-if="!showUsers">
      <div class="chart-card chart-full">
        <h3 class="chart-title">订单状态分布</h3>
        <v-chart v-if="stats.overview.totalOrders" :option="statusOption" autoresize class="chart" />
        <div v-else class="chart-empty"><van-icon name="chart-trending-o" size="30" />暂无订单</div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { LineChart, PieChart, BarChart } from 'echarts/charts'
import {
  TitleComponent,
  TooltipComponent,
  LegendComponent,
  GridComponent
} from 'echarts/components'
import VChart from 'vue-echarts'
import axios from '@/utils/http'
import { showFailToast } from 'vant'
import MetricCard from './components/MetricCard.vue'
import { useAuth } from './composables/useAuth'

const { user, isRoot, isAdmin, hasPermission, canAccessService } = useAuth()

const SCOPE_LABELS = { '9': '研学', '13': '赛事' }

const showCompetition = computed(() => canAccessService('13'))
const showUsers = computed(() => hasPermission('user:read'))

const roleLabel = computed(() => {
  if (isAdmin.value) return '所有服务'
  const scopes = user.value?.serviceScopes || []
  if (scopes.length === 1 && SCOPE_LABELS[scopes[0]]) return SCOPE_LABELS[scopes[0]]
  return '负责服务'
})

use([CanvasRenderer, LineChart, PieChart, BarChart, TitleComponent, TooltipComponent, LegendComponent, GridComponent])

const stats = ref({
  overview: {
    totalOrders: 0,
    pendingOrders: 0,
    processingOrders: 0,
    completedOrders: 0,
    totalUsers: 0,
    totalCases: 0,
    totalCompetition: 0
  },
  orderTrend: [],
  competitionByRole: { athlete: 0, coach: 0, referee: 0, club: 0 },
  userGrowth: [],
  statusDist: {}
})

const COLORS = {
  blue: '#0071e3',
  green: '#34c759',
  orange: '#ff9f0a',
  red: '#ff3b30',
  purple: '#5856d6',
  teal: '#5ac8fa',
  gray: '#63768e'
}

const trendOption = computed(() => ({
  tooltip: { trigger: 'axis' },
  grid: { left: 40, right: 16, top: 16, bottom: 24 },
  xAxis: {
    type: 'category',
    data: stats.value.orderTrend.map(d => d.date.slice(5)),
    axisLine: { lineStyle: { color: '#e5e5e7' } },
    axisLabel: { color: '#63768e', fontSize: 11 },
    axisTick: { show: false }
  },
  yAxis: {
    type: 'value',
    minInterval: 1,
    splitLine: { lineStyle: { color: '#f0f0f2' } },
    axisLabel: { color: '#63768e', fontSize: 11 }
  },
  series: [{
    data: stats.value.orderTrend.map(d => d.count),
    type: 'line',
    smooth: true,
    symbol: 'circle',
    symbolSize: 6,
    lineStyle: { color: COLORS.blue, width: 2 },
    itemStyle: { color: COLORS.blue },
    areaStyle: {
      color: {
        type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
        colorStops: [
          { offset: 0, color: 'rgba(0, 113, 227, 0.15)' },
          { offset: 1, color: 'rgba(0, 113, 227, 0.01)' }
        ]
      }
    }
  }]
}))

const pieOption = computed(() => {
  const r = stats.value.competitionByRole
  return {
    tooltip: { trigger: 'item' },
    legend: { bottom: 0, textStyle: { color: '#63768e', fontSize: 11 } },
    series: [{
      type: 'pie',
      radius: ['45%', '70%'],
      center: ['50%', '42%'],
      avoidLabelOverlap: true,
      label: { show: false },
      data: [
        { value: r.athlete, name: '运动员', itemStyle: { color: COLORS.blue } },
        { value: r.coach, name: '教练员', itemStyle: { color: COLORS.orange } },
        { value: r.referee, name: '裁判员', itemStyle: { color: COLORS.green } },
        { value: r.club, name: '俱乐部', itemStyle: { color: COLORS.purple } }
      ]
    }]
  }
})

const userGrowthOption = computed(() => ({
  tooltip: { trigger: 'axis' },
  grid: { left: 40, right: 16, top: 16, bottom: 24 },
  xAxis: {
    type: 'category',
    data: stats.value.userGrowth.map(d => d.month.slice(5) + '月'),
    axisLine: { lineStyle: { color: '#e5e5e7' } },
    axisLabel: { color: '#63768e', fontSize: 11 },
    axisTick: { show: false }
  },
  yAxis: {
    type: 'value',
    minInterval: 1,
    splitLine: { lineStyle: { color: '#f0f0f2' } },
    axisLabel: { color: '#63768e', fontSize: 11 }
  },
  series: [{
    data: stats.value.userGrowth.map(d => d.count),
    type: 'bar',
    barMaxWidth: 36,
    itemStyle: { color: COLORS.blue, borderRadius: [7, 7, 0, 0] }
  }]
}))

const statusOption = computed(() => {
  const colorMap = {
    '待处理': COLORS.orange,
    '处理中': COLORS.blue,
    '已完成': COLORS.green,
    '已取消': COLORS.gray
  }
  const dist = stats.value.statusDist
  return {
    tooltip: { trigger: 'item' },
    legend: { bottom: 0, textStyle: { color: '#63768e', fontSize: 11 } },
    series: [{
      type: 'pie',
      radius: ['45%', '70%'],
      center: ['50%', '42%'],
      label: { show: false },
      data: Object.entries(dist).map(([name, value]) => ({
        value,
        name,
        itemStyle: { color: colorMap[name] || COLORS.gray }
      }))
    }]
  }
})

const fetchStats = async () => {
  try {
    const res = await axios.get('/api/admin/stats')
    if (res.data?.success) {
      stats.value = res.data.data
    }
  } catch (err) {
    console.error(err)
    showFailToast('获取统计数据失败')
  }
}

onMounted(fetchStats)
</script>

<style scoped>
.admin-access {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 22px;
  margin-bottom: 18px;
  border-radius: 20px;
  background: radial-gradient(circle at 0 0, #ddf5ff, transparent 55%), linear-gradient(120deg, white, #eef3ff);
}
.admin-access div { flex: 1 1 240px; }
.admin-access h2 { font-size: 20px; }
.admin-access p { color: #485d75; font-size: 14px; margin-top: 6px; }
@media (max-width: 540px) {
  .admin-access .van-button { flex: 1; padding: 0 8px; }
}
.dashboard {
  max-width: 1200px;
  margin: 0 auto;
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16px;
  margin-bottom: 20px;
}

.charts-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-bottom: 16px;
}

.chart-wide {
  grid-column: span 1;
}

.chart-narrow {
  grid-column: span 1;
}

.chart-full {
  grid-column: span 2;
}

.chart-card {
  background: var(--bg-primary, #fff);
  border-radius: var(--card-radius, 12px);
  padding: 20px;
  box-shadow: var(--card-shadow, 0 1px 3px rgba(0, 0, 0, 0.08));
}

.chart-empty { display: grid; place-content: center; justify-items: center; gap: 10px; height: 156px; background: linear-gradient(#f4f9fe,#fff); border-radius: 14px; color:#60758d; font-size: 13px; }
.chart-empty .van-icon { color: #7da7d3; }
.chart-card { min-width: 0; }
.chart-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-color, #1d1d1f);
  margin: 0 0 12px 0;
}

.chart {
  width: 100%;
  height: 240px;
}

/* Tablet */
@media (max-width: 1024px) {
  .metrics-grid {
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
  }
}

/* Mobile */
@media (max-width: 767px) {
  .metrics-grid {
    grid-template-columns: repeat(2, 1fr);
    gap: 10px;
    margin-bottom: 14px;
  }
  .charts-row {
    grid-template-columns: 1fr;
    gap: 12px;
    margin-bottom: 12px;
  }
  .chart-full {
    grid-column: span 1;
  }
  .chart {
    height: 200px;
  }
  .chart-card {
    padding: 14px;
  }
}
</style>
