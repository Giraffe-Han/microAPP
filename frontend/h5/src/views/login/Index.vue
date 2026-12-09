<template>
  <div class="login-page">
    <van-nav-bar
      title="登录"
      left-arrow
      @click-left="onBack"
    >
      <template #right>
        <van-icon name="wap-home-o" size="18" class="nav-home" @click="goHome" />
      </template>
    </van-nav-bar>

    <div class="login-container">
      <!-- SSO 自动登录状态 -->
      <div v-if="autoLoginStatus" class="auto-login-area">
        <div class="logo-area">
          <div class="login-avatar">
            <van-loading type="spinner" size="40" color="#667eea" />
          </div>
          <h2 class="app-title">低空综合服务平台</h2>
        </div>
        <div class="auto-login-tip">
          <span>正在验证登录信息...</span>
        </div>
      </div>

      <!-- 正常登录表单 -->
      <template v-else>
        <div class="logo-area">
          <div class="login-avatar" aria-label="default avatar">
            <van-icon name="contact" size="40" color="#8e8e93" />
          </div>
          <h2 class="app-title">低空综合服务平台</h2>
        </div>

        <van-form @submit="onPasswordLogin" class="login-form">
          <van-cell-group inset>
            <van-field
              v-model="loginForm.username"
              name="username"
              label="账号"
              placeholder="请输入手机号/用户名"
              :rules="[{ required: true, message: '请填写账号' }]"
            />
            <van-field
              v-model="loginForm.password"
              type="password"
              name="password"
              label="密码"
              placeholder="请输入密码"
              :rules="[{ required: true, message: '请填写密码' }]"
            />
            <van-field
              v-model="loginForm.captchaCode"
              name="captchaCode"
              label="验证码"
              placeholder="请输入图形验证码"
              maxlength="6"
              autocomplete="off"
              :rules="[{ required: true, message: '请填写图形验证码' }]"
            >
              <template #button>
                <img
                  v-if="captcha.image"
                  :src="captcha.image"
                  class="captcha-img"
                  alt="图形验证码"
                  @click="loadCaptcha"
                />
                <van-loading v-else type="spinner" size="18" />
              </template>
            </van-field>
          </van-cell-group>
          <div class="captcha-tip">看不清？点击图片刷新</div>
          <div style="margin: 24px 16px;">
            <van-button round block type="primary" native-type="submit" :loading="loading">
              登录
            </van-button>
          </div>
        </van-form>

        <div class="agreement-check">
          <van-checkbox v-model="agreed" shape="square" icon-size="16px">
            <span class="agreement-text">
              我已阅读并同意
              <span class="link" @click.stop="goAgreement('user')">《用户协议》</span>
              和
              <span class="link" @click.stop="goAgreement('privacy')">《隐私政策》</span>
            </span>
          </van-checkbox>
        </div>

        <div class="action-links">
          <span @click="goRegister">还没有账号？立即注册</span>
          <span class="link-divider">|</span>
          <span @click="showRecovery">忘记密码 / 找回账号</span>
        </div>

        <div v-if="loginSettings.enableWechatLogin" class="wechat-login">
          <van-divider>其他登录方式</van-divider>
          <div class="wechat-btn-wrapper">
            <van-button
              round
              block
              type="primary"
              color="#07c160"
              icon="wechat"
              @click="onWechatLogin"
              :loading="wechatLoading"
            >
              微信授权登录
            </van-button>
          </div>
        </div>

        <div v-if="loginSettings.enableSsoLogin" class="sso-tip">
          <p>从畅行温州平台进入将自动登录</p>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showSuccessToast, showFailToast } from 'vant'
import axios, { authStorage } from '@/utils/http'
import { smartBack } from '@/utils/miniprogram'
import { canAccessAdmin } from '@/utils/permission'
import { authPageLocation, afterLoginLocation, getReturnTarget, rememberReturnTarget, clearReturnTarget } from '@/utils/authNavigation'

const router = useRouter()
const route = useRoute()
const onBack = () => smartBack(router)

const loading = ref(false)
const autoLoginStatus = ref(false)
const wechatLoading = ref(false)

// 隐私政策/用户协议明示同意：默认不勾选，未勾选不得登录
const agreed = ref(false)

const goAgreement = (type) => {
  router.push(`/agreement/${type}`)
}

// 账号找回：跳转到找回申请提交页，核实与办理均在后台完成
const showRecovery = () => {
  router.push('/account/recovery')
}

// 登录方式可见性配置
const loginSettings = ref({
  enableWechatLogin: false,
  enableSsoLogin: false
})

const loginForm = ref({
  username: '',
  password: '',
  captchaCode: ''
})

const captcha = ref({
  captchaId: '',
  image: ''
})

// 验证码在服务端一次性消费，每次登录失败都需重新拉取
const loadCaptcha = async () => {
  captcha.value.image = ''
  loginForm.value.captchaCode = ''
  try {
    const res = await axios.get('/api/auth/captcha')
    if (!res.data?.success) {
      throw new Error(res.data?.message || '获取验证码失败')
    }
    captcha.value = {
      captchaId: res.data.captchaId,
      image: res.data.image
    }
  } catch (error) {
    console.error(error)
    showFailToast('图形验证码加载失败，请点击图片重试')
  }
}

const goHome = () => {
  clearReturnTarget()
  router.replace('/home')
}

const goRegister = () => {
  router.push(authPageLocation('/register', route.query))
}

// 账号密码登录
const onPasswordLogin = async (values) => {
  if (!agreed.value) {
    showFailToast('请先阅读并勾选同意《用户协议》和《隐私政策》')
    return
  }
  loading.value = true
  try {
    const res = await axios.post('/api/auth/login', {
      phone: values.username,
      username: values.username,
      password: values.password,
      captchaId: captcha.value.captchaId,
      captchaCode: values.captchaCode
    })
    if (!res.data?.success) {
      throw new Error(res.data?.message || '登录失败')
    }
    localStorage.setItem('user', JSON.stringify(res.data.user))
    authStorage.setTokens(res.data.accessToken, res.data.refreshToken)
    showSuccessToast('登录成功')
    
    const user = res.data.user
    router.replace(afterLoginLocation(route.query, user, canAccessAdmin(user) ? '/admin' : '/home'))
  } catch (error) {
    console.error(error)
    showFailToast(error?.response?.data?.message || error?.message || '登录失败')
    loadCaptcha()
  } finally {
    loading.value = false
  }
}

// 微信授权登录
const onWechatLogin = async () => {
  if (!agreed.value) {
    showFailToast('请先阅读并勾选同意《用户协议》和《隐私政策》')
    return
  }
  wechatLoading.value = true
  try {
    const res = await axios.get('/api/auth/wechat-oauth-url', {
      params: {
        redirectUrl: window.location.origin + (rememberReturnTarget(getReturnTarget(route.query)) || '/home')
      }
    })
    
    if (!res.data?.success || !res.data?.authUrl) {
      throw new Error(res.data?.message || '获取微信授权URL失败')
    }
    
    // 重定向到微信授权页面
    window.location.href = res.data.authUrl
  } catch (error) {
    console.error(error)
    showFailToast(error?.response?.data?.message || error?.message || '微信授权登录失败')
  } finally {
    wechatLoading.value = false
  }
}

// 处理微信授权回调
const handleWechatCallback = () => {
  const wechatAuth = route.query.wechat_auth
  const userData = route.query.user
  const tokensData = route.query.tokens
  
  if (wechatAuth === '1' && userData && tokensData) {
    try {
      // 解析用户信息
      const user = JSON.parse(atob(userData))
      const tokens = JSON.parse(atob(tokensData))
      
      // 保存到本地存储
      localStorage.setItem('user', JSON.stringify(user))
      authStorage.setTokens(tokens.accessToken, tokens.refreshToken)
      
      showSuccessToast('微信授权登录成功')
      
      router.replace(afterLoginLocation(route.query, user, canAccessAdmin(user) ? '/admin' : '/home'))
    } catch (error) {
      console.error('解析微信登录数据失败:', error)
      showFailToast('微信授权登录失败，请重试')
    }
  }
  
  // 处理错误
  const error = route.query.error
  if (error) {
    showFailToast('微信授权登录失败，请重试')
  }
}

// 授权码自动登录（SSO）- 从畅行温州平台跳转时自动触发
const ssoLogin = async (code) => {
  autoLoginStatus.value = true
  try {
    const res = await axios.post('/api/sso/login', { authcode: code })
    if (!res.data?.success) {
      throw new Error(res.data?.message || '授权登录失败')
    }
    localStorage.setItem('user', JSON.stringify(res.data.user))
    authStorage.setTokens(res.data.accessToken, res.data.refreshToken)
    showSuccessToast('登录成功')
    router.replace(afterLoginLocation(route.query, res.data.user, canAccessAdmin(res.data.user) ? '/admin' : '/home'))
  } catch (error) {
    console.error(error)
    throw error
  } finally {
    autoLoginStatus.value = false
  }
}

onMounted(() => {
  // 获取登录方式可见性配置
  axios.get('/api/system-settings/login').then(res => {
    if (res.data?.success) {
      loginSettings.value = res.data.data
    }
  }).catch(() => {})

  // 检查是否是微信授权回调
  handleWechatCallback()
  
  // 检查 URL 中是否有授权码参数（从畅行温州平台跳转时自动携带）
  const code = route.query.authcode || route.query.jyauthcode
  if (typeof code === 'string' && code.trim()) {
    // 自动执行授权码登录，用户无需手动操作
    ssoLogin(code.trim()).catch((error) => {
      console.error('Auto SSO login failed:', error)
      showFailToast(error?.response?.data?.message || error?.message || '自动登录失败，请使用账号密码登录')
      loadCaptcha()
    })
  } else {
    loadCaptcha()
  }
})
</script>

<style scoped>
.login-page {
  min-height: 100vh;
  background: #f7f8fa;
}

.nav-home {
  color: #1d1d1f;
}

.login-container {
  padding-top: 40px;
}

.logo-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-bottom: 32px;
}

.login-avatar {
  width: 80px;
  height: 80px;
  border-radius: 50%;
  background: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(0, 0, 0, 0.06);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.06);
}

.app-title {
  margin-top: 16px;
  font-size: 20px;
  color: #333;
  font-weight: 600;
}

.login-form {
  margin-top: 16px;
}

.captcha-img {
  display: block;
  width: 96px;
  height: 36px;
  border-radius: 4px;
  cursor: pointer;
}

.captcha-tip {
  margin: 8px 32px 0;
  font-size: 12px;
  color: #969799;
  text-align: right;
}

.action-links {
  text-align: center;
  margin-top: 16px;
  color: #667eea;
  font-size: 14px;
  cursor: pointer;
}

.action-links .link-divider {
  margin: 0 8px;
  color: #dcdee0;
}

.agreement-check {
  margin: 16px 16px 0;
}

.agreement-text {
  font-size: 13px;
  color: #646566;
  line-height: 1.5;
}

.agreement-check .link {
  color: #667eea;
}

.wechat-login {
  margin-top: 24px;
}

.wechat-btn-wrapper {
  padding: 0 16px;
}

.auto-login-area {
  padding-top: 60px;
}

.auto-login-tip {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 24px;
  color: #666;
  font-size: 14px;
}

.sso-tip {
  margin-top: 32px;
  padding: 0 16px;
  text-align: center;
}

.sso-tip p {
  color: #969799;
  font-size: 13px;
  margin-top: 8px;
}
</style>
