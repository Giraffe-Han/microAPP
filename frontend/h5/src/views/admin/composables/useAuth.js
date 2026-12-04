import { ref, computed } from 'vue'
import axios, { authStorage } from '@/utils/http'
import {
  getStoredUser,
  hasPermission as userHasPermission,
  canAccessService as userCanAccessService,
  hasFullScope,
  canAccessAdmin as userCanAccessAdmin,
  isRoot as userIsRoot,
  getVisibleMenus
} from '@/utils/permission'

// 后台各页面共享同一份当前用户，刷新后菜单与按钮同步更新
const currentUser = ref(getStoredUser())

export function useAuth() {
  // 登录/路由守卫会直接写 localStorage，这里重新同步一次，避免沿用上一个账号的信息
  currentUser.value = getStoredUser()

  const userRole = computed(() => currentUser.value?.role || 'user')
  const roleLabel = computed(() => currentUser.value?.roleLabel || '')
  const isRoot = computed(() => userIsRoot(currentUser.value))
  // 不限数据范围的管理员（root / admin）
  const isAdmin = computed(() => hasFullScope(currentUser.value) && userCanAccessAdmin(currentUser.value))
  const canManage = computed(() => userCanAccessAdmin(currentUser.value))
  const visibleMenus = computed(() => getVisibleMenus(currentUser.value))

  const hasPermission = (permission) => userHasPermission(currentUser.value, permission)
  const canAccessService = (serviceId) => userCanAccessService(currentUser.value, serviceId)

  const refreshCurrentUser = async () => {
    const accessToken = authStorage.getAccessToken()
    if (!accessToken) return currentUser.value
    try {
      const res = await axios.get('/api/auth/me')
      if (res.data?.success) {
        const current = res.data.user || null
        localStorage.setItem('user', JSON.stringify(current))
        currentUser.value = current
      }
    } catch (error) {
      // 仅在明确的认证失败(401)时清除登录状态
      // 网络错误、500等非认证问题不应导致登出
      if (error?.response?.status === 401) {
        authStorage.clearTokens()
        localStorage.removeItem('user')
        currentUser.value = null
      }
    }
    return currentUser.value
  }

  return {
    user: currentUser,
    userRole,
    roleLabel,
    isRoot,
    isAdmin,
    canManage,
    visibleMenus,
    hasPermission,
    canAccessService,
    refreshCurrentUser
  }
}
