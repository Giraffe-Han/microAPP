import { createRouter, createWebHistory } from 'vue-router'
import { showFailToast } from 'vant'
import axios, { authStorage } from '@/utils/http'
import { hasPermissionInfo, canAccessAdmin, canAccessAdminPath, firstAdminPath } from '@/utils/permission'
import { safeReturnTarget, getReturnTarget, rememberReturnTarget, loginLocation, afterLoginLocation } from '@/utils/authNavigation'

const routes = [
  {
    path: '/',
    name: 'Layout',
    component: () => import('@/views/layout/Index.vue'),
    redirect: '/home',
    children: [
      {
        path: '/home',
        name: 'Home',
        component: () => import('@/views/home/Index.vue'),
        meta: { title: '服务大厅', showTabbar: true }
      },
      {
        path: '/services',
        name: 'Services',
        component: () => import('@/views/services/Index.vue'),
        meta: { title: '全部服务', showTabbar: true }
      },
      {
        path: '/applications',
        name: 'Applications',
        component: () => import('@/views/applications/Index.vue'),
        meta: { title: '我的申请', showTabbar: true }
      },
      {
        path: '/mine',
        name: 'Mine',
        component: () => import('@/views/mine/Index.vue'),
        meta: { title: '个人中心', showTabbar: true }
      }
    ]
  },
  {
    path: '/login',
    name: 'Login',
    component: () => import('@/views/login/Index.vue'),
    meta: { title: '登录' }
  },
  {
    path: '/register',
    name: 'Register',
    component: () => import('@/views/register/Index.vue'),
    meta: { title: '注册账号' }
  },
  {
    path: '/agreement/:type',
    name: 'Agreement',
    component: () => import('@/views/agreement/Index.vue'),
    meta: { title: '协议详情' }
  },
  {
    path: '/change-password',
    name: 'ChangePassword',
    component: () => import('@/views/password/Index.vue'),
    meta: { title: '修改密码' }
  },
  {
    path: '/account/:type',
    name: 'AccountRequest',
    component: () => import('@/views/account/Request.vue'),
    meta: { title: '账号申请' }
  },
  {
    path: '/study',
    name: 'StudyIndex',
    component: () => import('@/views/study/Index.vue'),
    meta: { title: '低空研学' }
  },
  {
    path: '/study/packages',
    name: 'StudyPackages',
    component: () => import('@/views/study/Packages.vue'),
    meta: { title: '研学套餐选择' }
  },
  {
    path: '/study/intro',
    name: 'StudyLocationIntro',
    component: () => import('@/views/study/LocationIntro.vue'),
    meta: { title: '研学场馆介绍' }
  },
  {
    path: '/study/:id',
    name: 'StudyDetail',
    component: () => import('@/views/study/Detail.vue'),
    meta: { title: '课程详情' }
  },
  {
    path: '/service-detail/:id',
    name: 'ServiceDetail',
    component: () => import('@/views/services/Detail.vue'),
    meta: { title: '服务详情' }
  },
  {
    path: '/service-apply/:id',
    name: 'ServiceApply',
    component: () => import('@/views/services/Apply.vue'),
    meta: { title: '服务申请' }
  },
  {
    path: '/cases',
    name: 'Cases',
    component: () => import('@/views/cases/Index.vue'),
    meta: { title: '案例展示' }
  },
  {
    path: '/reviews',
    name: 'Reviews',
    component: () => import('@/views/reviews/Index.vue'),
    meta: { title: '服务评价' }
  },
  // 医疗配送模块路由
  {
    path: '/medical',
    name: 'MedicalWorkbench',
    component: () => import('@/views/medical/Index.vue'),
    meta: { title: '医疗配送' }
  },
  {
    path: '/medical/certification',
    name: 'MedicalCertification',
    component: () => import('@/views/medical/Certification.vue'),
    meta: { title: '医疗配送身份登记' }
  },
  {
    path: '/medical/certification/status',
    name: 'MedicalCertificationStatus',
    component: () => import('@/views/medical/CertificationStatus.vue'),
    meta: { title: '身份登记状态' }
  },
  {
    path: '/medical/order/create',
    name: 'MedicalOrderCreate',
    component: () => import('@/views/medical/OrderCreate.vue'),
    meta: { title: '医疗配送下单' }
  },
  {
    path: '/medical/order/map-select',
    name: 'MedicalMapSelect',
    component: () => import('@/views/medical/MapSelect.vue'),
    meta: { title: '选择起降场' }
  },
  {
    path: '/medical/contacts',
    name: 'MedicalContacts',
    component: () => import('@/views/medical/Contacts.vue'),
    meta: { title: '常用联系人' }
  },
  {
    path: '/medical/orders',
    name: 'MedicalOrders',
    component: () => import('@/views/medical/Orders.vue'),
    meta: { title: '我的配送订单' }
  },
  {
    path: '/medical/orders/:id',
    name: 'MedicalOrderDetail',
    component: () => import('@/views/medical/OrderDetail.vue'),
    meta: { title: '订单详情' }
  },
  {
    path: '/medical/orders/:id/rate',
    name: 'MedicalOrderRate',
    component: () => import('@/views/medical/OrderRate.vue'),
    meta: { title: '订单评价' }
  },
  {
    path: '/medical/received',
    name: 'MedicalReceivedOrders',
    component: () => import('@/views/medical/ReceivedOrders.vue'),
    meta: { title: '寄给我的' }
  },
  {
    path: '/admin',
    component: () => import('@/views/admin/AdminLayout.vue'),
    meta: { title: '后台管理' },
    redirect: '/admin/dashboard',
    children: [
      {
        path: 'dashboard',
        name: 'AdminDashboard',
        component: () => import('@/views/admin/Dashboard.vue'),
        meta: { title: '数据概览' }
      },
      {
        path: 'orders',
        name: 'AdminOrders',
        component: () => import('@/views/admin/orders/OrderList.vue'),
        meta: { title: '订单管理' }
      },
      {
        path: 'cases',
        name: 'AdminCases',
        component: () => import('@/views/admin/cases/CaseList.vue'),
        meta: { title: '案例管理' }
      },
      {
        path: 'users',
        name: 'AdminUsers',
        component: () => import('@/views/admin/users/UserList.vue'),
        meta: { title: '用户管理' }
      },
      {
        path: 'account-requests',
        name: 'AdminAccountRequests',
        component: () => import('@/views/admin/account/AccountRequestList.vue'),
        meta: { title: '账号申请' }
      },
      {
        path: 'competition',
        name: 'AdminCompetition',
        component: () => import('@/views/admin/competition/CompetitionList.vue'),
        meta: { title: '赛事管理' }
      },
      {
        path: 'config',
        name: 'AdminConfig',
        component: () => import('@/views/admin/config/ServiceConfigList.vue'),
        meta: { title: '服务配置' }
      },
      {
        path: 'settings',
        name: 'AdminSettings',
        component: () => import('@/views/admin/config/SystemSettings.vue'),
        meta: { title: '系统设置' }
      },
      {
        path: 'reviews',
        name: 'AdminReviews',
        component: () => import('@/views/admin/reviews/ReviewList.vue'),
        meta: { title: '评价管理' }
      },
      {
        path: 'audit-logs',
        name: 'AdminAuditLogs',
        component: () => import('@/views/admin/audit/AuditLogList.vue'),
        meta: { title: '操作日志' }
      },
      // 医疗配送管理端
      {
        path: 'medical/orders',
        name: 'AdminMedicalOrders',
        component: () => import('@/views/admin/medical/OrderList.vue'),
        meta: { title: '配送订单管理' }
      },
      {
        path: 'medical/certifications',
        name: 'AdminMedicalCertifications',
        component: () => import('@/views/admin/medical/CertificationList.vue'),
        meta: { title: '身份登记审核' }
      },
      {
        path: 'medical/pads',
        name: 'AdminMedicalPads',
        component: () => import('@/views/admin/medical/PadList.vue'),
        meta: { title: '起降场管理' }
      }
    ]
  },
  {
    path: '/games',
    name: 'Games',
    component: () => import('@/views/games/Lobby.vue'),
    meta: { title: 'Fruit Box', showTabbar: false }
  },
  {
    path: '/games/play',
    name: 'GamesPlay',
    component: () => import('@/views/games/Play.vue'),
    meta: { title: 'Fruit Box', showTabbar: false }
  }
]

const router = createRouter({
  history: createWebHistory('/'),
  routes
})

router.beforeEach(async (to, from, next) => {
  document.title = to.meta.title || '低空综合服务平台'
  if (to.path === '/login' || to.path === '/register') {
    const target = getReturnTarget(to.query) || (/^\/medical(?:\/|$)/.test(from.path) ? safeReturnTarget(from.fullPath) : '')
    if (target) rememberReturnTarget(target)
  }

  // 处理微信OAuth回调（可能落在任意页面）
  const wechatAuth = to.query.wechat_auth
  const userData = to.query.user
  const tokensData = to.query.tokens
  if (wechatAuth === '1' && userData && tokensData) {
    try {
      const user = JSON.parse(atob(userData))
      const tokens = JSON.parse(atob(tokensData))
      localStorage.setItem('user', JSON.stringify(user))
      authStorage.setTokens(tokens.accessToken, tokens.refreshToken)
      const fallback = canAccessAdmin(user) ? '/admin' : '/home'
      const target = (to.path !== '/home' ? safeReturnTarget(to.fullPath) : '') || getReturnTarget(to.query) || fallback
      next(afterLoginLocation({ redirect: target }, user, fallback))
      return
    } catch (e) {
      console.error('解析微信登录数据失败:', e)
    }
  }
  
  // 支持 jyauthcode 和 authcode 两种参数名
  const authcode = (typeof to.query.jyauthcode === 'string' ? to.query.jyauthcode.trim() : '') ||
                   (typeof to.query.authcode === 'string' ? to.query.authcode.trim() : '')
  if (authcode) {
    const lastAuthcode = sessionStorage.getItem('ssoAuthcode')
    if (lastAuthcode !== authcode) {
      try {
        const res = await axios.post('/api/sso/login', { authcode })
        if (!res.data?.success) {
          throw new Error(res.data?.message || '授权登录失败')
        }
        localStorage.setItem('user', JSON.stringify(res.data.user))
        authStorage.setTokens(res.data.accessToken, res.data.refreshToken)
        sessionStorage.setItem('ssoAuthcode', authcode)
        const user = res.data.user
        const fallback = canAccessAdmin(user) ? '/admin' : '/home'
        const target = (to.path !== '/home' ? safeReturnTarget(to.fullPath) : '') || getReturnTarget(to.query) || fallback
        next(afterLoginLocation({ redirect: target }, user, fallback))
        return
      } catch (error) {
        console.error(error)
        showFailToast(error?.message || '授权登录失败')
        next(loginLocation(to.fullPath))
        return
      }
    }
  }

  // 登录返回目标不能绕过强制改密。
  if (authStorage.getAccessToken() && !['/login', '/register', '/change-password'].includes(to.path) && !to.path.startsWith('/agreement/')) {
    try {
      const user = JSON.parse(localStorage.getItem('user') || 'null')
      if (user?.mustChangePassword) {
        next(afterLoginLocation({ redirect: safeReturnTarget(to.fullPath) || getReturnTarget() || '/home' }, user))
        return
      }
    } catch { /* 无有效用户缓存，由原权限守卫处理 */ }
  }

  // Medical module route protection - require login
  if (to.path.startsWith('/medical')) {
    const accessToken = authStorage.getAccessToken()
    if (!accessToken) {
      showFailToast('请先登录后再使用医疗配送功能')
      next(loginLocation(to.fullPath))
      return
    }
  }

  // Admin route protection
  if (to.path.startsWith('/admin')) {
    const accessToken = authStorage.getAccessToken()
    const userStr = localStorage.getItem('user')
    if (!accessToken && !userStr) {
      next(loginLocation(to.fullPath))
      return
    }
    let user = null
    if (userStr) {
      try {
        user = JSON.parse(userStr)
      } catch (e) {
        user = null
      }
    }
    // 旧版本缓存的 user 不含权限信息，先向服务端刷新
    if ((!user || !hasPermissionInfo(user)) && accessToken) {
      try {
        const res = await axios.get('/api/auth/me')
        if (res.data?.success) {
          user = res.data.user
          localStorage.setItem('user', JSON.stringify(user))
        }
      } catch (e) {
        user = null
      }
    }
    if (!user) {
      next(loginLocation(to.fullPath))
      return
    }
    if (!canAccessAdmin(user)) {
      showFailToast('无管理权限，请使用管理员账号登录')
      next(loginLocation(to.fullPath))
      return
    }
    if (!canAccessAdminPath(user, to.path)) {
      const fallback = firstAdminPath(user)
      if (fallback && fallback !== to.path) {
        next({ path: fallback, replace: true })
      } else {
        showFailToast('无权访问该页面')
        next('/')
      }
      return
    }
  }
  
  next()
})

export default router

