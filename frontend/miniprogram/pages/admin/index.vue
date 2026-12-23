<template>
  <view class="admin-page">
    <view class="tab-header">
      <view 
        v-for="tab in tabs" 
        :key="tab.key" 
        class="tab-item" 
        :class="{ active: activeTab === tab.key }"
        @tap="activeTab = tab.key; fetchTabData(tab.key)"
      >
        {{ tab.label }}
      </view>
    </view>

    <view class="content-body">
      <view v-if="tabs.length === 0" class="empty">当前账号没有可用的管理功能</view>

      <!-- 订单管理 -->
      <view v-if="activeTab === 'orders'" class="data-list">
        <view v-if="orders.length === 0" class="empty">暂无申请数据</view>
        <view 
          v-for="item in orders" 
          :key="item.id || item.orderNo" 
          class="card"
          @tap="showOrderDetail(item)"
        >
          <view class="card-title">
            <text class="name">{{ item.serviceName }}</text>
            <text class="status" :class="getStatusClass(item.status)">{{ item.status || '待处理' }}</text>
          </view>
          <view class="card-info">
            <view class="info-line">申请人：{{ item.contactName || item.traineeName || item.name || '匿名' }}</view>
            <view class="info-line">电话：{{ item.contactPhone || item.traineePhone || item.phone }}</view>
            <view class="info-line date">时间：{{ item.applyTime || '未知' }}</view>
          </view>
        </view>
      </view>

      <!-- 赛事报名 -->
      <view v-if="activeTab === 'competition'" class="data-list">
        <!-- 统计卡片 -->
        <view class="stats-row">
          <view class="stat-card"><text class="stat-num">{{ competitionStats.total }}</text><text class="stat-label">总报名</text></view>
          <view class="stat-card"><text class="stat-num red">{{ competitionStats.athlete }}</text><text class="stat-label">运动员</text></view>
          <view class="stat-card"><text class="stat-num orange">{{ competitionStats.coach }}</text><text class="stat-label">教练员</text></view>
          <view class="stat-card"><text class="stat-num green">{{ competitionStats.referee }}</text><text class="stat-label">裁判员</text></view>
        </view>

        <!-- 角色筛选 -->
        <view class="filter-bar">
          <view 
            v-for="opt in roleFilterOptions" :key="opt.value"
            class="filter-item" :class="{ active: selectedRole === opt.value }"
            @tap="selectedRole = opt.value"
          >{{ opt.label }}</view>
        </view>

        <view v-if="filteredCompetition.length === 0" class="empty">暂无报名数据</view>
        <view 
          v-for="item in filteredCompetition" 
          :key="item.id || item.orderNo" 
          class="card"
          @tap="showOrderDetail(item)"
        >
          <view class="card-title">
            <text class="name">{{ item.name || item.companyName || '未知' }}</text>
            <text class="status primary">{{ item.competitionRoleText || '未知角色' }}</text>
          </view>
          <view class="card-info">
            <view class="info-line">单位：{{ item.companyName || '-' }}</view>
            <view class="info-line">电话：{{ item.phone || item.managerPhone || '-' }}</view>
            <view class="info-line date">时间：{{ item.applyTime || '未知' }}</view>
          </view>
        </view>
      </view>

      <!-- 用户管理（只读；角色与数据范围请在 H5 后台「用户管理」中调整） -->
      <view v-if="activeTab === 'users'" class="data-list">
        <button v-if="canAssign" type="primary" @tap="editAccess(null)">创建管理员</button>
        <view v-if="users.length === 0" class="empty">暂无用户数据</view>
        <view 
          v-for="u in users" 
          :key="u.id" 
          class="card user-card"
        >
          <view class="user-main">
            <view class="user-avatar">👤</view>
            <view class="user-detail">
              <view class="user-name">
                {{ u.name || '未命名' }}
                <text class="role-tag" :class="roleTagClass(u)">{{ u.roleLabel || '用户' }}</text>
              </view>
              <view class="user-phone">{{ u.phone || u.username }}</view>
              <button v-if="canAssign && u.manageable" size="mini" @tap="editAccess(u)">分配权限</button>
            </view>
          </view>
        </view>
      </view>
    </view>

    <view v-if="editor" class="modal">
      <view class="modal-content">
        <view class="modal-title">{{ editor.id ? editor.name + ' · 分配权限' : '创建管理员' }}</view>
        <scroll-view scroll-y style="height: 52vh">
          <input v-if="!editor.id" v-model="editor.account" placeholder="用户名或手机号（4–32 位）" maxlength="32" />
          <view class="access-heading">角色</view>
          <button v-for="r in roles" :key="r.role" size="mini" :type="editor.role === r.role ? 'primary' : 'default'" @tap="selectRole(r)">{{ r.label }}</button>
          <view v-if="editor.role === 'service_admin'">
            <view class="access-heading">负责服务</view>
            <checkbox-group @change="editor.serviceScopes = $event.detail.value">
              <label v-for="item in catalog.services" :key="item.id" class="access-row">
                <checkbox :value="item.id" :checked="editor.serviceScopes.includes(item.id)" />{{ item.name }}
              </label>
            </checkbox-group>
          </view>
          <view v-if="editor.role !== 'user'">
            <view v-for="group in catalog.permissions" :key="group.label">
              <view class="access-heading">{{ group.label }}</view>
              <view v-for="p in group.permissions" :key="p.key" class="access-row" @tap="toggleAccess(p)">
                <text>{{ editor.permissions.includes(p.key) ? '✓' : '○' }}</text>{{ p.label }}
              </view>
            </view>
          </view>
        </scroll-view>
        <button type="primary" :loading="savingAccess" :disabled="savingAccess" @tap="saveAccess">保存</button>
        <button class="close-btn" :disabled="savingAccess" @tap="editor = null">取消</button>
      </view>
    </view>
    <!-- 订单操作弹窗 -->
    <view class="modal" v-if="showModal" @tap="showModal = false">
      <view class="modal-content" @tap.stop>
        <view class="modal-title">订单详情</view>
        <view class="detail-rows" v-if="currentOrder">
          <view class="detail-row"><text class="dlabel">服务：</text><text>{{ currentOrder.serviceName }}</text></view>
          <view class="detail-row"><text class="dlabel">申请人：</text><text>{{ currentOrder.contactName || currentOrder.traineeName || currentOrder.name || '匿名' }}</text></view>
          <view class="detail-row"><text class="dlabel">电话：</text><text>{{ currentOrder.contactPhone || currentOrder.traineePhone || currentOrder.phone || '-' }}</text></view>
          <view class="detail-row"><text class="dlabel">时间：</text><text>{{ currentOrder.applyTime || '-' }}</text></view>
          <view class="detail-row"><text class="dlabel">状态：</text><text>{{ currentOrder.status || '待处理' }}</text></view>
          <view class="detail-row" v-if="currentOrder.competitionRoleText"><text class="dlabel">角色：</text><text>{{ currentOrder.competitionRoleText }}</text></view>
          <view class="detail-row" v-if="currentOrder.companyName"><text class="dlabel">单位：</text><text>{{ currentOrder.companyName }}</text></view>
          <view class="detail-row" v-if="currentOrder.remark"><text class="dlabel">备注：</text><text>{{ currentOrder.remark }}</text></view>
        </view>
        <view class="modal-title" style="margin-top: 16px;" v-if="canManageOrders">修改状态</view>
        <view class="status-options" v-if="canManageOrders">
          <view 
            v-for="opt in statusOptions" 
            :key="opt" 
            class="opt-item"
            @tap="updateStatus(opt)"
          >
            {{ opt }}
          </view>
        </view>
        <button class="close-btn" @tap="showModal = false">取消</button>
      </view>
    </view>
  </view>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { request, getStoredUser } from '../../utils/request'
import { hasPermission, canAccessService } from '../../utils/permission'

const COMPETITION_SERVICE_ID = '13'

const currentUser = ref(getStoredUser())

// 按当前账号的权限点与数据范围显示功能，接口层仍会校验
const tabs = computed(() => {
  const u = currentUser.value
  const list = []
  if (hasPermission(u, 'application:read')) {
    list.push({ key: 'orders', label: '订单管理' })
    if (canAccessService(u, COMPETITION_SERVICE_ID)) list.push({ key: 'competition', label: '赛事报名' })
  }
  if (hasPermission(u, 'user:read')) list.push({ key: 'users', label: '用户管理' })
  return list
})
const canManageOrders = computed(() => hasPermission(currentUser.value, 'application:manage'))

const activeTab = ref('')
const orders = ref([])
const competitionOrders = ref([])
const users = ref([])
const showModal = ref(false)
const currentOrder = ref(null)
const statusOptions = ['待处理', '处理中', '已联系', '已完成', '已取消']
const selectedRole = ref('all')

const roleFilterOptions = [
  { label: '全部', value: 'all' },
  { label: '运动员', value: 'athlete' },
  { label: '教练员', value: 'coach' },
  { label: '裁判员', value: 'referee' },
  { label: '俱乐部', value: 'club' }
]

const roleTagClass = (u) => {
  if (u.roleLevel >= 80) return 'admin'
  if (u.roleLevel > 0) return 'dsl_admin'
  return 'user'
}

const competitionStats = computed(() => {
  const stats = { total: 0, athlete: 0, coach: 0, referee: 0, club: 0 }
  competitionOrders.value.forEach(item => {
    stats.total++
    if (item.competitionRole === 'athlete') stats.athlete++
    else if (item.competitionRole === 'coach') stats.coach++
    else if (item.competitionRole === 'referee') stats.referee++
    else if (item.competitionRole === 'club') stats.club++
  })
  return stats
})

const filteredCompetition = computed(() => {
  if (selectedRole.value === 'all') return competitionOrders.value
  return competitionOrders.value.filter(i => i.competitionRole === selectedRole.value)
})

const fetchOrders = async () => {
  try {
    // 数据范围由服务端按当前账号过滤
    const res = await request({ url: '/api/list' })
    const list = Array.isArray(res) ? res : (res?.data || [])
    orders.value = list.filter(i => String(i.serviceId) !== COMPETITION_SERVICE_ID)
    competitionOrders.value = list.filter(i => String(i.serviceId) === COMPETITION_SERVICE_ID)
  } catch (e) {
    orders.value = []
    competitionOrders.value = []
    uni.showToast({ title: '获取申请数据失败', icon: 'none' })
  }
}

const canAssign = computed(() => currentUser.value?.role === 'root' && hasPermission(currentUser.value, 'role:assign'))
const catalog = ref(null)
const editor = ref(null)
const savingAccess = ref(false)
const roles = computed(() => (catalog.value?.assignable || []).filter(r =>
  (!r.legacy || r.role === editor.value?.original) && (editor.value?.id || r.role !== 'user')))
function selectRole(r) {
  editor.value.role = r.role
  editor.value.permissions = [...r.defaultPermissions]
}
async function editAccess(user) {
  try {
    const res = await request({ url: '/api/admin/roles' })
    if (!res.success) throw new Error(res.message)
    catalog.value = res.data
    editor.value = { id: user?.id, name: user?.name || user?.username, original: user?.role,
      account: '', role: user?.role, permissions: [...(user?.permissions || [])],
      serviceScopes: (user?.serviceScopes || []).map(String) }
    if (!user) selectRole(roles.value.find(r => r.role === 'service_admin') || roles.value[0])
  } catch {
    editor.value = null
    uni.showToast({ title: '权限加载失败，请重试', icon: 'none' })
  }
}
function toggleAccess(p) {
  if (!p.grantable) return
  const selected = new Set(editor.value.permissions)
  if (selected.delete(p.key)) {
    for (const group of catalog.value.permissions) {
      for (const item of group.permissions) if (item.implies?.includes(p.key)) selected.delete(item.key)
    }
  } else {
    selected.add(p.key)
    for (const key of p.implies || []) selected.add(key)
  }
  editor.value.permissions = [...selected]
}
async function saveAccess() {
  if (savingAccess.value) return
  savingAccess.value = true
  try {
    const { id, account, role, permissions, serviceScopes } = editor.value
    if (role === 'admin' && !(await uni.showModal({ title: '确认授权', content: '平台管理员可以访问全部服务范围。' })).confirm) return
    const res = await request({ url: id ? '/api/admin/users/' + id + '/role' : '/api/admin/users',
      method: 'POST', data: { account: account.trim(), role, permissions, serviceScopes } })
    if (!res.success) throw new Error(res.message)
    editor.value = null
    if (id) uni.showToast({ title: '权限已更新' })
    else uni.showModal({ title: '已创建管理员', content: '临时密码仅显示一次，首次登录须修改。\\n' + res.password, showCancel: false })
    await fetchUsers()
  } catch (error) {
    uni.showToast({ title: error.message || '保存失败', icon: 'none' })
  } finally { savingAccess.value = false }
}

const fetchUsers = async () => {
  try {
    const res = await request({ url: '/api/admin/users' })
    users.value = Array.isArray(res?.data) ? res.data : []
  } catch (e) {
    users.value = []
    uni.showToast({ title: '获取用户数据失败', icon: 'none' })
  }
}

const fetchTabData = (key) => {
  if (key === 'orders' || key === 'competition') fetchOrders()
  if (key === 'users') fetchUsers()
}

onMounted(async () => {
  // 权限以服务端为准，进入页面时刷新一次当前账号信息
  try {
    const me = await request({ url: '/api/auth/me' })
    if (me?.user) {
      currentUser.value = me.user
      uni.setStorageSync('user', JSON.stringify(me.user))
    }
  } catch (e) { /* 沿用本地缓存 */ }
  activeTab.value = tabs.value[0]?.key || ''
  fetchTabData(activeTab.value)
})

const getStatusClass = (status) => {
  if (!status) return 'default'
  if (status.includes('完成') || status.includes('成功')) return 'success'
  if (status.includes('处理')) return 'warning'
  if (status.includes('联系')) return 'primary'
  return 'default'
}

const showOrderDetail = (item) => {
  currentOrder.value = item
  showModal.value = true
}

const updateStatus = async (newStatus) => {
  if (!currentOrder.value) return

  try {
    await request({
      url: '/api/update',
      method: 'POST',
      data: { id: currentOrder.value.id || currentOrder.value.orderNo, status: newStatus }
    })
  } catch (e) {
    uni.showToast({ title: e?.statusCode === 403 ? '无权处理该申请' : '修改失败', icon: 'none' })
    return
  }

  currentOrder.value.status = newStatus
  showModal.value = false
  uni.showToast({ title: '修改成功' })
}
</script>

<style scoped>
.access-heading { margin: 18px 0 8px; font-weight: 600; text-align: left; }
.access-row { display: flex; gap: 10px; align-items: center; min-height: 42px; }
.access-row text { color: #1468df; width: 22px; }
.admin-page { min-height: 100vh; background: #f7f8fa; }
.tab-header { display: flex; background: #fff; position: sticky; top: 0; z-index: 10; border-bottom: 1px solid #eee; }
.tab-item { flex: 1; text-align: center; padding: 14px 0; font-size: 14px; color: #646566; position: relative; }
.tab-item.active { color: #667eea; font-weight: bold; }
.tab-item.active::after { content: ''; position: absolute; bottom: 0; left: 30%; right: 30%; height: 3px; background: #667eea; border-radius: 2px; }

.content-body { padding: 12px; }
.empty { text-align: center; padding: 100px 0; color: #969799; font-size: 14px; }
.tip { font-size: 12px; color: #969799; padding: 0 4px 10px; }

.stats-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
.stat-card { background: #fff; border-radius: 10px; padding: 12px 8px; text-align: center; }
.stat-num { font-size: 20px; font-weight: bold; color: #667eea; display: block; }
.stat-num.red { color: #ee0a24; }
.stat-num.orange { color: #ff976a; }
.stat-num.green { color: #07c160; }
.stat-label { font-size: 11px; color: #969799; margin-top: 4px; display: block; }

.filter-bar { display: flex; gap: 8px; margin-bottom: 12px; overflow-x: auto; }
.filter-item { padding: 6px 14px; background: #fff; border-radius: 20px; font-size: 13px; color: #646566; white-space: nowrap; border: 1px solid #ebedf0; }
.filter-item.active { background: #667eea; color: #fff; border-color: #667eea; }

.card { background: #fff; border-radius: 12px; padding: 16px; margin-bottom: 12px; box-shadow: 0 2px 8px rgba(0,0,0,0.02); }
.card-title { display: flex; justify-content: space-between; margin-bottom: 12px; border-bottom: 1px solid #f2f3f5; padding-bottom: 10px; }
.card-title .name { font-size: 16px; font-weight: bold; }
.status { font-size: 12px; padding: 2px 8px; border-radius: 4px; }
.status.success { background: #e8f9f0; color: #07c160; }
.status.warning { background: #fff7e8; color: #ff976a; }
.status.primary { background: #eef5ff; color: #667eea; }
.status.default { background: #f7f8fa; color: #969799; }

.card-info { font-size: 13px; color: #646566; }
.info-line { margin-bottom: 6px; }
.info-line.date { color: #969799; font-size: 12px; }

.user-card { display: flex; justify-content: space-between; align-items: center; }
.user-main { display: flex; gap: 12px; align-items: center; }
.user-avatar { width: 40px; height: 40px; background: #f0f2f5; border-radius: 20px; display: flex; align-items: center; justify-content: center; font-size: 20px; }
.user-name { font-size: 15px; font-weight: bold; display: flex; align-items: center; gap: 6px; }
.user-phone { font-size: 13px; color: #969799; }
.role-tag { font-size: 10px; padding: 1px 4px; border-radius: 3px; font-weight: normal; }
.role-tag.admin { background: #fff2f0; color: #ff4d4f; border: 1px solid #ffa39e; }
.role-tag.dsl_admin { background: #f0f0ff; color: #667eea; border: 1px solid #b0b4ff; }
.role-tag.user { background: #e6f7ff; color: #1890ff; border: 1px solid #91d5ff; }

.action-btn { font-size: 12px; border-radius: 8px; }

.modal { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.6); display: flex; align-items: flex-end; z-index: 100; }
.modal-content { background: #fff; width: 100%; border-radius: 16px 16px 0 0; padding: 24px 16px; max-height: 80vh; overflow-y: auto; }
.modal-title { font-size: 17px; font-weight: bold; text-align: center; margin-bottom: 16px; }
.detail-rows { margin-bottom: 12px; }
.detail-row { display: flex; padding: 8px 0; border-bottom: 1px solid #f7f8fa; font-size: 14px; }
.dlabel { color: #969799; width: 70px; flex-shrink: 0; }
.status-options { display: flex; flex-direction: column; gap: 10px; margin-bottom: 20px; }
.opt-item { background: #f7f8fa; padding: 14px; text-align: center; border-radius: 10px; font-size: 15px; }
.opt-item:active { background: #ebedf0; }
.close-btn { border-radius: 99px; font-size: 15px; }
</style>
