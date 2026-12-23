<template>
  <div class="user-list-page">
    <DataToolbar>
      <template #filters>
        <van-search
          v-model="keyword"
          placeholder="手机号 / 姓名 / 用户名"
          shape="round"
          class="user-search"
          @search="fetchUsers"
          @clear="fetchUsers"
        />
        <div class="role-filter">
          <van-dropdown-menu>
            <van-dropdown-item v-model="roleFilter" :options="roleFilterOptions" @change="fetchUsers" />
          </van-dropdown-menu>
        </div>
      </template>
      <template #actions>
        <van-button type="primary" size="small" icon="search" @click="fetchUsers">查询</van-button>
        <van-button type="default" size="small" icon="replay" @click="onReset">重置</van-button>
        <van-button
          v-if="canAssign && assignableBackendRoles.length"
          type="primary"
          size="small"
          icon="plus"
          @click="openCreate"
        >
          创建管理员
        </van-button>
      </template>
    </DataToolbar>

    <van-empty v-if="users.length === 0" description="暂无用户数据" />

    <van-cell-group v-else inset style="border-radius: var(--card-radius);">
      <van-cell v-for="u in users" :key="u.id">
        <template #title>
          <div class="user-info">
            <div class="user-name">{{ u.name || '-' }}</div>
            <div class="user-meta">手机号：{{ u.phone || '-' }}</div>
            <div class="user-meta">用户名：{{ u.username || '-' }}</div>
            <div v-if="scopeText(u)" class="user-meta">负责服务：{{ scopeText(u) }}</div>
            <div v-if="u.roleLevel > 0" class="user-meta">
              权限：{{ u.roleLevel >= 100 ? '全部' : `${(u.permissions || []).length} 项` }}（{{ u.permissionsCustomized ? '已自定义' : '角色默认' }}）
            </div>
          </div>
        </template>
        <template #value>
          <div class="user-actions">
            <div class="user-tags">
              <van-tag v-if="u.mustChangePassword && u.roleLevel > 0" type="warning" plain size="medium">
                {{ u.passwordLockedReason === 'default_password' ? '默认密码已停用' : '待改密' }}
              </van-tag>
              <van-tag v-if="u.permissionsCustomized" type="primary" plain size="medium">自定义权限</van-tag>
              <van-tag :type="roleTagType(u)" size="medium">
                {{ u.roleLabel || u.role || '-' }}
              </van-tag>
            </div>
            <div v-if="u.manageable" class="action-buttons">
              <van-button
                v-if="canAssign"
                size="mini"
                type="primary"
                plain
                @click="openRole(u)"
              >
                分配权限
              </van-button>
              <van-button
                v-if="canManageUsers"
                size="mini"
                type="default"
                plain
                @click="openEdit(u)"
              >
                编辑信息
              </van-button>
              <van-button
                v-if="canManageUsers"
                size="mini"
                type="warning"
                plain
                @click="resetPassword(u)"
              >
                重置密码
              </van-button>
              <van-button
                v-if="canManageUsers"
                size="mini"
                type="danger"
                plain
                @click="cancelAccount(u)"
              >
                注销账号
              </van-button>
            </div>
          </div>
        </template>
      </van-cell>
    </van-cell-group>

    <!-- 编辑用户信息弹窗（账号找回：协助修正手机号/用户名） -->
    <van-popup v-model:show="editVisible" position="bottom" :style="{ height: '60%' }" round>
      <div class="edit-popup">
        <div class="edit-header">
          <h3>编辑用户信息</h3>
        </div>

        <van-form @submit="saveUser">
          <van-cell-group inset>
            <van-field v-model="form.name" label="姓名" placeholder="请输入姓名" />
            <van-field
              v-model="form.phone"
              label="手机号"
              type="tel"
              maxlength="11"
              placeholder="请输入11位手机号"
            />
            <van-field v-model="form.username" label="用户名" placeholder="用于账号登录，可留空" />
          </van-cell-group>

          <div class="edit-tip">
            修改手机号或用户名后，请告知用户使用新的登录凭证。
          </div>

          <div style="margin: 16px; padding-bottom: 30px;">
            <van-button round block type="primary" native-type="submit" :loading="saving">
              保存修改
            </van-button>
          </div>
        </van-form>
      </div>
    </van-popup>

    <!-- 调整角色 / 创建管理员 -->
    <van-popup class="access-panel" closeable v-model:show="roleVisible" position="bottom" :style="{ height: '85%' }" round>
      <div class="edit-popup">
        <div class="edit-header">
          <h3>{{ roleMode === 'create' ? '创建管理员' : '调整角色与权限' }}</h3>
          <div v-if="roleMode === 'edit' && roleTarget" class="edit-sub">
            {{ roleTarget.name || '-' }}（{{ roleTarget.username || roleTarget.phone || '-' }}）
          </div>
        </div>

        <van-form @submit="submitRole">
          <van-cell-group v-if="roleMode === 'create'" inset>
            <van-field
              v-model="roleForm.account"
              label="登录账号"
              placeholder="手机号或用户名，4-32位"
              :rules="[{ required: true, message: '请填写登录账号' }]"
            />
            <van-field v-model="roleForm.name" label="名称" placeholder="使用人姓名或岗位，可留空" />
          </van-cell-group>

          <van-cell-group inset title="角色" class="role-group">
            <van-radio-group v-model="roleForm.role">
              <van-cell
                v-for="r in roleOptions"
                :key="r.role"
                clickable
                :title="r.label"
                :label="roleDesc(r)"
                @click="roleForm.role = r.role"
              >
                <template #right-icon>
                  <van-radio :name="r.role" />
                </template>
              </van-cell>
            </van-radio-group>
          </van-cell-group>

          <van-cell-group v-if="selectedRoleDef?.needsScopes" inset title="负责的服务（数据范围）" class="role-group">
            <van-checkbox-group v-model="roleForm.serviceScopes">
              <van-cell
                v-for="s in services"
                :key="s.id"
                clickable
                :title="s.name"
                @click="toggleScope(s.id)"
              >
                <template #right-icon>
                  <van-checkbox :name="s.id" shape="square" @click.stop />
                </template>
              </van-cell>
            </van-checkbox-group>
          </van-cell-group>

          <template v-if="selectedRoleDef?.customizable">
            <div class="perm-header">
              <span>功能权限 · {{ roleForm.permissions.length }} 项</span>
              <van-button v-if="hasPermission('dashboard:view')" native-type="button" size="mini" plain @click="roleForm.permissions = ['dashboard:view']">仅保留概览</van-button>
              <van-button native-type="button" size="mini" plain type="primary" @click="resetPermissions">恢复角色默认</van-button>
            </div>
            <van-cell-group
              v-for="group in permissionGroups"
              :key="group.label"
              inset
              :title="group.label"
              class="role-group"
            >
              <van-cell
                v-for="p in group.permissions"
                :key="p.key"
                :clickable="p.grantable"
                :title="p.label"
                :label="p.grantable ? '' : '你没有该权限，无法授予'"
                @click="p.grantable && togglePermission(p.key)"
              >
                <template #right-icon>
                  <!-- 受控勾选：统一走 togglePermission 处理依赖关系 -->
                  <van-checkbox
                    :model-value="roleForm.permissions.includes(p.key)"
                    shape="square"
                    :disabled="!p.grantable"
                    @click.stop="p.grantable && togglePermission(p.key)"
                  />
                </template>
              </van-cell>
            </van-cell-group>
          </template>

          <div class="edit-tip">
            <template v-if="roleMode === 'create'">
              账号创建后系统会生成一次性临时密码，使用人首次登录须修改密码。
            </template>
            <template v-else>
              保存后，该账号的菜单、功能权限与数据范围在下次请求时立即生效。
            </template>
          </div>

          <div class="access-save">
            <van-button round block type="primary" native-type="submit" :loading="saving">
              {{ roleMode === 'create' ? '创建账号' : '保存' }}
            </van-button>
          </div>
        </van-form>
      </div>
    </van-popup>

    <!-- 临时密码弹窗：明文密码仅展示一次 -->
    <van-dialog v-model:show="resultVisible" :title="resultTitle" confirm-button-text="我已记录">
      <div class="reset-result">
        <div class="reset-user">{{ resultUser }}</div>
        <div class="reset-password" @click="copyPassword">{{ resultPassword }}</div>
        <van-button size="small" type="primary" plain icon="records" @click="copyPassword">
          复制密码
        </van-button>
        <div class="reset-tip">
          该密码仅显示一次，请及时告知使用人。使用该临时密码登录后，将被强制要求设置自己的新密码；原有登录状态已失效。
        </div>
      </div>
    </van-dialog>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted } from 'vue'
import axios from '@/utils/http'
import { showFailToast, showSuccessToast, showConfirmDialog } from 'vant'
import DataToolbar from '../components/DataToolbar.vue'
import { useAuth } from '../composables/useAuth'

import { useRoute, useRouter } from 'vue-router'
const route = useRoute()
const router = useRouter()
const { hasPermission } = useAuth()

// 按钮是否显示同时取决于当前账号的权限点与服务端返回的 manageable（层级更低的账号）
const canAssign = computed(() => hasPermission('role:assign'))
const canManageUsers = computed(() => hasPermission('user:manage'))

const users = ref([])
const keyword = ref('')
const roleFilter = ref(route.query.scope === 'backend' ? 'backend' : '')
const roleFilterOptions = [
  { text: '全部用户', value: '' },
  { text: '后台账号', value: 'backend' },
  { text: '普通用户', value: 'user' }
]

const assignableRoles = ref([])
const services = ref([])
const permissionGroups = ref([])
const serviceNameMap = computed(() => Object.fromEntries(services.value.map(s => [s.id, s.name])))
// 权限依赖：key -> 其隐含的权限
const permissionImplies = computed(() => Object.fromEntries(
  permissionGroups.value.flatMap(g => g.permissions).map(p => [p.key, p.implies || []])
))
// 新建账号只能选后台角色
const assignableBackendRoles = computed(() => assignableRoles.value.filter(r => r.role !== 'user' && !r.legacy))

const editVisible = ref(false)
const saving = ref(false)
const editingId = ref('')
const form = reactive({ name: '', phone: '', username: '' })

const roleVisible = ref(false)
const roleMode = ref('edit')
const roleTarget = ref(null)
const roleForm = reactive({ account: '', name: '', role: '', serviceScopes: [], permissions: [] })
const roleOptions = computed(() => roleMode.value === 'create' ? assignableBackendRoles.value : assignableRoles.value)
const selectedRoleDef = computed(() => assignableRoles.value.find(r => r.role === roleForm.role) || null)

// 切换角色时勾选项改为该角色的默认权限；切回账号原角色时还原其当前权限
const initialPermissions = (role) => {
  const target = roleTarget.value
  if (roleMode.value === 'edit' && target && target.role === role) return [...(target.permissions || [])]
  const def = assignableRoles.value.find(r => r.role === role)
  return [...(def?.defaultPermissions || [])]
}
watch(() => roleForm.role, (role) => {
  roleForm.permissions = initialPermissions(role)
})

const resultVisible = ref(false)
const resultTitle = ref('密码已重置')
const resultUser = ref('')
const resultPassword = ref('')

const roleTagType = (u) => {
  if (u.roleLevel >= 100) return 'danger'
  if (u.roleLevel >= 80) return 'success'
  if (u.roleLevel > 0) return 'primary'
  return 'default'
}

const scopeText = (u) => {
  if (!u.roleLevel || !Array.isArray(u.serviceScopes)) return ''
  if (!u.serviceScopes.length) return '未分配'
  return u.serviceScopes.map(id => serviceNameMap.value[id] || `服务${id}`).join('、')
}

const roleDesc = (r) => {
  if (r.needsScopes) return '只能查看、处理指定服务的数据，功能权限可在下方调整'
  if (Array.isArray(r.defaultScopes) && r.defaultScopes.length) {
    const names = r.defaultScopes.map(id => serviceNameMap.value[id] || `服务${id}`).join('、')
    return `历史角色，固定负责：${names}`
  }
  if (r.role === 'admin') return '可访问全部服务的数据，功能权限可在下方调整，不能管理 root'
  if (r.role === 'user') return '取消后台权限'
  return ''
}

const fetchRoles = async () => {
  try {
    const res = await axios.get('/api/admin/roles')
    const data = res.data?.data || {}
    assignableRoles.value = Array.isArray(data.assignable) ? data.assignable : []
    services.value = Array.isArray(data.services) ? data.services : []
    permissionGroups.value = Array.isArray(data.permissions) ? data.permissions : []
  } catch (error) {
    showFailToast('权限加载失败，请刷新重试')
    console.error('[UserList] 获取角色定义失败', error)
  }
}

const fetchUsers = async () => {
  const kw = keyword.value.trim()
  const params = {}
  if (kw) params.keyword = kw
  if (roleFilter.value) params.role = roleFilter.value
  try {
    const res = await axios.get('/api/admin/users', { params })
    users.value = Array.isArray(res.data?.data) ? res.data.data : []
  } catch (error) {
    showFailToast(error?.response?.data?.message || '获取用户数据失败')
    console.error(error)
  }
}

const onReset = () => {
  keyword.value = ''
  roleFilter.value = ''
  fetchUsers()
}

const toggleScope = (id) => {
  const list = roleForm.serviceScopes
  const idx = list.indexOf(id)
  if (idx === -1) list.push(id)
  else list.splice(idx, 1)
}

// 勾选时补齐依赖权限，取消时一并取消依赖它的权限（与服务端规则一致）
const togglePermission = (key) => {
  const list = roleForm.permissions
  if (list.includes(key)) {
    roleForm.permissions = list.filter(p => p !== key && !(permissionImplies.value[p] || []).includes(key))
  } else {
    roleForm.permissions = [...new Set([...list, key, ...(permissionImplies.value[key] || [])])]
  }
}

const resetPermissions = () => {
  const def = selectedRoleDef.value
  roleForm.permissions = [...(def?.defaultPermissions || [])]
}

const openCreate = () => {
  roleMode.value = 'create'
  roleTarget.value = null
  roleForm.account = ''
  roleForm.name = ''
  roleForm.role = assignableBackendRoles.value.find(r => r.role === 'service_admin')?.role ||
    assignableBackendRoles.value[0]?.role || ''
  roleForm.serviceScopes = []
  roleForm.permissions = initialPermissions(roleForm.role)
  roleVisible.value = true
}

const openRole = (user) => {
  roleMode.value = 'edit'
  roleTarget.value = user
  roleForm.role = user.role || 'user'
  roleForm.serviceScopes = user.role === 'service_admin' && Array.isArray(user.serviceScopes)
    ? [...user.serviceScopes]
    : []
  roleForm.permissions = initialPermissions(roleForm.role)
  roleVisible.value = true
}

const submitRole = async () => {
  if (saving.value) return
  if (!roleForm.role) {
    showFailToast('请选择角色')
    return
  }
  const needsScopes = !!selectedRoleDef.value?.needsScopes
  if (needsScopes && roleForm.serviceScopes.length === 0) {
    showFailToast('请至少选择一个负责的服务')
    return
  }
  const customizable = !!selectedRoleDef.value?.customizable
  if (customizable && roleForm.permissions.length === 0) {
    showFailToast('请至少勾选一项功能权限')
    return
  }
  const payload = {
    role: roleForm.role,
    serviceScopes: needsScopes ? [...roleForm.serviceScopes] : undefined,
    permissions: customizable ? [...roleForm.permissions] : undefined
  }

  saving.value = true
  try {
    if (roleForm.role === 'admin' && (roleMode.value === 'create' || roleTarget.value?.role !== 'admin')) {
      try {
        await showConfirmDialog({ title: '授予平台管理员权限？', message: '该账号将能访问全部服务范围。请确认已核对所选功能权限。', confirmButtonText: '确认授权' })
      } catch { return }
    }
    if (roleMode.value === 'create') {
      const account = roleForm.account.trim()
      if (!/^[A-Za-z0-9_@.\-]{4,32}$/.test(account)) {
        showFailToast('登录账号需为4-32位字母、数字或 _ @ . -')
        return
      }
      const res = await axios.post('/api/admin/users', { ...payload, account, name: roleForm.name.trim() })
      if (!res.data?.success) throw new Error(res.data?.message || '创建失败')
      roleVisible.value = false
      keyword.value = ''
      roleFilter.value = 'backend'
      resultTitle.value = '账号已创建'
      resultUser.value = `${res.data.data?.name || account}（${account}）· ${res.data.data?.roleLabel || ''}`
      resultPassword.value = res.data.password
      resultVisible.value = true
    } else {
      const target = roleTarget.value
      if (!target) return
      const res = await axios.post(`/api/admin/users/${target.id}/role`, payload)
      if (!res.data?.success) throw new Error(res.data?.message || '保存失败')
      showSuccessToast('角色与权限已更新')
      roleVisible.value = false
    }
    await fetchUsers()
  } catch (error) {
    showFailToast(error?.response?.data?.message || error.message || '保存失败')
    console.error(error)
  } finally {
    saving.value = false
  }
}

const openEdit = (user) => {
  editingId.value = user.id
  form.name = user.name || ''
  form.phone = user.phone || ''
  form.username = user.username || ''
  editVisible.value = true
}

const saveUser = async () => {
  const phone = form.phone.trim()
  if (phone && !/^1[3-9]\d{9}$/.test(phone)) {
    showFailToast('手机号格式不正确')
    return
  }
  saving.value = true
  try {
    const res = await axios.put(`/api/admin/users/${editingId.value}`, {
      name: form.name.trim(),
      phone,
      username: form.username.trim()
    })
    if (!res.data?.success) throw new Error(res.data?.message || '保存失败')
    showSuccessToast('用户信息已更新')
    editVisible.value = false
    await fetchUsers()
  } catch (error) {
    showFailToast(error?.response?.data?.message || error.message || '保存失败')
    console.error(error)
  } finally {
    saving.value = false
  }
}

const resetPassword = async (user) => {
  try {
    await showConfirmDialog({
      title: '确认重置密码',
      message: `将为 ${user.name || user.phone || '该用户'} 生成一个临时密码，重置后该用户需重新登录并设置自己的新密码。`
    })
  } catch {
    return
  }
  try {
    const res = await axios.post(`/api/admin/users/${user.id}/reset-password`, {})
    if (!res.data?.success) throw new Error(res.data?.message || '重置失败')
    resultTitle.value = '密码已重置'
    resultUser.value = `${user.name || '-'}（${user.username || user.phone || '-'}）`
    resultPassword.value = res.data.password
    resultVisible.value = true
    await fetchUsers()
  } catch (error) {
    showFailToast(error?.response?.data?.message || error.message || '重置失败')
    console.error(error)
  }
}

// 后台人工注销：核实用户身份后删除账号登录凭证与个人资料
const cancelAccount = async (user) => {
  try {
    await showConfirmDialog({
      title: '确认注销账号',
      message: `将注销 ${user.name || user.phone || '该用户'} 的账号，删除其登录凭证与个人资料，且不可恢复。请确认已完成身份核实。`,
      confirmButtonText: '确认注销',
      confirmButtonColor: '#ee0a24'
    })
  } catch {
    return
  }
  try {
    const res = await axios.delete(`/api/admin/users/${user.id}`)
    if (!res.data?.success) throw new Error(res.data?.message || '注销失败')
    showSuccessToast('账号已注销')
    await fetchUsers()
  } catch (error) {
    showFailToast(error?.response?.data?.message || error.message || '注销失败')
    console.error(error)
  }
}

const copyPassword = async () => {
  const text = resultPassword.value
  if (!text) return
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      // 非 HTTPS 环境下 clipboard API 不可用，回退到 execCommand
      const input = document.createElement('textarea')
      input.value = text
      input.style.position = 'fixed'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.select()
      document.execCommand('copy')
      document.body.removeChild(input)
    }
    showSuccessToast('已复制')
  } catch (error) {
    showFailToast('复制失败，请手动记录')
    console.error(error)
  }
}

onMounted(async () => {
  fetchUsers()
  await fetchRoles()
  if (route.query.action === 'create' && canAssign.value && assignableBackendRoles.value.length) {
    openCreate()
    router.replace({ path: route.path })
  }
})
</script>

<style scoped>
.access-panel { max-width: 650px; left: 0; right: 0; margin: auto; background: #f1f6fc; }
.access-panel .edit-popup { padding: 0; scroll-padding: 78px 0 90px; }
.access-panel .edit-header { position: sticky; top: 0; z-index: 2; padding: 16px 50px 14px 20px; background: #f1f6fc; border-bottom: 1px solid #deebf7; }
.access-panel :deep(.van-popup__close-icon) { z-index: 3; }
.access-save { position: sticky; bottom: 0; z-index: 2; padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); background: #fffffffa; box-shadow: 0 -6px 24px #14385c0a; }
.access-panel :deep(.van-cell:has(.van-radio__icon--checked)) { background: #e7f2ff; }
.user-search {
  flex: 1;
  min-width: 0;
  padding: 0;
  background: transparent;
}

.role-filter {
  min-width: 110px;
}

.role-filter :deep(.van-dropdown-menu__bar) {
  height: 34px;
  box-shadow: none;
  background: transparent;
}

.user-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.user-name {
  font-weight: 600;
  color: var(--text-color);
}

.user-meta {
  font-size: 12px;
  color: var(--text-secondary);
}

.user-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}

.user-tags {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
}

.action-buttons {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

.edit-popup {
  padding: 20px;
  overflow-y: auto;
  height: 100%;
  box-sizing: border-box;
}

.edit-header {
  margin-bottom: 16px;
}

.edit-header h3 {
  margin: 0;
  font-size: 18px;
}

.edit-sub {
  margin-top: 4px;
  font-size: 13px;
  color: var(--text-secondary);
}

.role-group {
  margin-top: 12px;
}

.perm-header {
  flex-wrap: wrap;
  gap: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 16px 16px 0;
  font-size: 14px;
  color: var(--text-color);
}

.edit-tip {
  margin: 12px 16px 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.reset-result {
  padding: 20px 16px;
  text-align: center;
}

.reset-user {
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 10px;
}

.reset-password {
  font-size: 22px;
  font-weight: 600;
  letter-spacing: 2px;
  color: var(--text-color);
  margin-bottom: 12px;
  word-break: break-all;
  cursor: pointer;
}

.reset-tip {
  margin-top: 12px;
  font-size: 12px;
  color: #ee0a24;
  line-height: 1.6;
  text-align: left;
}
</style>
