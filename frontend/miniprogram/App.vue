<script>
	export default {
		onLaunch: function() {
			console.log('App Launch')
			this.tryWxSilentLogin()
		},
		onShow: function() {
			console.log('App Show')
		},
		onHide: function() {
			console.log('App Hide')
		},
		methods: {
			tryWxSilentLogin() {
				// #ifdef MP-WEIXIN
				const token = uni.getStorageSync('accessToken')
				if (token) return

				uni.login({
					provider: 'weixin',
					success: (loginRes) => {
						const { request, authStorage } = require('./utils/request')
						request({
							url: '/api/auth/wx-login',
							method: 'POST',
							data: { code: loginRes.code }
						}).then(res => {
							if (res?.success && !res.isNewUser) {
								uni.setStorageSync('user', JSON.stringify(res.user))
								authStorage.setTokens(res.accessToken, res.refreshToken)
								console.log('微信静默登录成功')
							}
						}).catch(() => {})
					}
				})
				// #endif
			}
		}
	}
</script>

<style>
	page { background: #f3f7fc; color: #192d46; }
  page .admin-page, page .applications-page, page .apply-page, page .cases-page,
  page .login-page, page .mine-page, page .profile-page, page .register-page,
  page .services-page, page .study-page, page .service-detail-page, page .auth-page,
  page .case-detail-page, page .study-detail-page, page .agreement-page, page .acct-page, page .cp-page {
    background: linear-gradient(155deg, #dcefff 0, #f3f7fc 480rpx);
  }
  page .card, page .section-card, page .application-card, page .info-card,
  page .case-card, page .service-group-card, page .user-card, page .package-card {
    border-radius: 32rpx;
    box-shadow: 0 10rpx 40rpx rgba(35,71,115,.06);
  }
  page button[type=primary]:not([disabled]) {
    background: linear-gradient(120deg,#1981ee,#205bd9);
    border-radius: 48rpx;
  }
</style>
