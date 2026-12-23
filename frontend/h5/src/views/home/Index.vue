<template>
  <div class="home-page">
    <van-pull-refresh v-model="loading" @refresh="onRefresh">
      <!-- 沉浸式背景 (固定定位) -->
      <div class="video-header">
        <img v-if="headerFailed" :src="defaultHeaderImage" class="bg-video" alt="" />
        <img v-else @error="headerFailed = true"
          class="bg-video"
          :src="homeHeaderImage"
          :style="{ objectPosition: homeHeaderImagePosition }"
          alt="background"
        />
        <div class="video-mask"></div>
      </div>

      <!-- 视频占位块 (撑开文档流) -->
      <div class="video-placeholder"></div>

      <!-- 悬浮顶部区域：定位+搜索 -->
      <div class="header-section float-header">
        <div class="location-bar">
          <span class="location-text">温州市 <van-icon name="arrow-down" size="12" /></span>

        </div>
        <div class="search-bar">
          <van-search v-model="search" :placeholder="searchPlaceholder" shape="round" background="transparent" />
          <div v-if="search.trim()" class="service-results">
            <button v-for="item in matches" :key="item.id" @click="goToService(item.id)">
              {{ item.name }} <van-icon name="arrow" />
            </button>
            <span v-if="!matches.length">没有匹配的服务，请换个关键词</span>
          </div>
        </div>
      </div>

      <!-- 功能金刚区 - 悬浮卡片风格 -->
      <div class="main-functions overlay-card">
        <van-swipe class="function-swipe" :loop="false" indicator-color="#1677ff">
          <van-swipe-item v-for="(page, pageIndex) in servicePages" :key="pageIndex">
            <div class="function-grid">
              <div
                v-for="item in page"
                :key="item.id"
                class="function-item"
                :style="{ visibility: item.isEmpty ? 'hidden' : 'visible' }"
                @click="!item.isEmpty && goToService(item.id)"
              >
                <!-- AI 蓝紫色渐变风格 -->
                <div class="function-icon-wrapper">
                  <img v-if="item.icon" :src="item.icon" alt="" width="48" height="48" />
                </div>
                <span class="function-name">{{ item.name }}</span>
              </div>
            </div>
          </van-swipe-item>
        </van-swipe>
      </div>

      <!-- 消息通知栏 -->
      <div class="notice-bar-section">
        <van-notice-bar
          left-icon="volume-o"
          :scrollable="false"
          background="transparent"
          color="#333"
        >
          <van-swipe
            vertical
            class="notice-swipe"
            :autoplay="3000"
            :touchable="false"
            :show-indicators="false"
          >
            <van-swipe-item v-for="(msg, idx) in notices" :key="idx">{{ msg }}</van-swipe-item>
          </van-swipe>
        </van-notice-bar>
      </div>

      <!-- 核心服务卡片区 -->
      <div class="content-area">
        <!-- 轮播 Banner 区 -->
        <div class="banner-section">
          <van-swipe class="my-swipe" :autoplay="5000" indicator-color="white">
            <van-swipe-item v-for="(item, index) in banners" :key="index" @click="handleBannerClick(item)">
              <div class="local-banner" :data-link="item.link">
                <img v-if="bannerImage(item)" :src="bannerImage(item)" class="banner-image" :alt="item.title ? '' : '服务推荐'" @error="item.failed = true" />
                <div v-if="item.title" class="banner-copy">
                  <strong>{{ item.title }}</strong>
                  <span v-if="item.link">{{ bannerAction(item.link) }} <van-icon name="arrow" /></span>
                </div>
              </div>
            </van-swipe-item>
          </van-swipe>
        </div>

        <!-- 左右分栏推荐 -->
        <div class="recommend-grid">
          <div class="recommend-card blue-card" @click="$router.push('/cases')">
            <h4>精选案例</h4>
            <p>行业应用示范</p>
            <van-icon name="video-o" size="32" class="card-icon" />
          </div>
          <div class="recommend-card orange-card" @click="$router.push('/services')">
            <h4>服务大厅</h4>
            <p>一站式办理</p>
            <van-icon name="service-o" size="32" class="card-icon" />
          </div>
        </div>

        <!-- 为你推荐 (服务列表) -->
        <div class="service-feed">
          <div class="section-title">为你推荐</div>
          <div
            v-for="service in displayServices"
            :key="service.id"
            class="feed-card"
            @click="goToDetail(service.id)"
          >
            <div class="feed-icon">
              <img :src="service.icon" alt="" width="48" height="48" />
            </div>
            <div class="feed-content">
              <div class="feed-title">{{ service.name }}</div>
              <div class="feed-desc">{{ service.description }}</div>
            </div>
            <!-- iOS 风格箭头 -->
            <van-icon name="arrow" color="#969799" size="16" />
          </div>
        </div>
      </div>
    </van-pull-refresh>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import axios from 'axios'

const router = useRouter()

const normalizeUrl = (url) => {
  if (!url) return ''
  if (url.startsWith('http') || url.startsWith('data:') || url.startsWith('/')) return url
  if (url.includes('.') || url.includes('/')) return `/${url}`
  return url
}

const headerFailed = ref(false)
const defaultHeaderImage = '/api/service-covers/1.webp'
const homeHeaderImage = ref(defaultHeaderImage)
const homeHeaderImagePosition = ref('center')
const notices = ref(['交享点无人机外卖配送正式上线', '新开通江心屿无人机外卖配送'])

// 下拉刷新
const loading = ref(false)
const search = ref('')
const matches = computed(() => quickServices.value.filter(item => item.name.includes(search.value.trim())))

// 搜索栏 Placeholder 轮播
const searchPlaceholder = ref('搜索服务')
const searchKeywords = [
  '搜索服务',
  '无人机外卖',
  '医疗配送',
  '飞行服务',
  '低空研学',
  '无人机吊运'
]
let searchTimer = null

onMounted(() => {
  let index = 0
  searchTimer = setInterval(() => {
    index = (index + 1) % searchKeywords.length
    searchPlaceholder.value = searchKeywords[index]
  }, 3000)
})

const onRefresh = async () => {
  try {
    const res = await axios.get('/api/services/config')
    const allConfigs = res?.data?.data || {}
    const cfg = allConfigs?._home || {}
    headerFailed.value = false
    homeHeaderImage.value = normalizeUrl(cfg.headerImage || homeHeaderImage.value)
    homeHeaderImagePosition.value =
      cfg.headerImagePosition === 'top'
        ? 'top'
        : cfg.headerImagePosition === 'bottom'
          ? 'bottom'
          : 'center'
    // 加载后端配置的轮播消息
    if (Array.isArray(cfg.notices) && cfg.notices.length > 0) {
      notices.value = cfg.notices.filter(m => m && typeof m === 'string' && m.trim())
    }
    // 加载后端配置的轮播 Banner
    if (Array.isArray(cfg.banners) && cfg.banners.length > 0) {
      banners.value = cfg.banners.filter(b => b && b.image).map(b => ({
        image: b.image === '/images/delivery.svg' ? '' : normalizeUrl(b.image),
        title: b.title || (b.link === 'delivery' ? '无人机外卖' : ''),
        link: b.link || ''
      }))
    }
  } catch (e) {
    if (loading.value) showToast('刷新失败，已保留当前内容')
  } finally {
    loading.value = false
  }
}
onMounted(onRefresh)

onUnmounted(() => {
  if (searchTimer) {
    clearInterval(searchTimer)
  }
})

// 快捷服务
const quickServices = ref([
  { id: 'flight', name: '飞行服务', icon: '/icons/flight.svg' },
  { id: 8, name: '无人机外卖', icon: '/icons/delivery.svg' },
  { id: 1, name: '无人机物流', icon: '/icons/logistics-drone.svg' },
  { id: 10, name: '无人机销售', icon: '/icons/shop.svg' },
  { id: 14, name: '医疗配送', icon: '/icons/medical-cross.svg' },
  { id: 6, name: '飞手培训', icon: '/icons/training-v2.svg' },
  { id: 9, name: '低空研学', icon: '/icons/study.svg' },
  { id: 13, name: '无人机赛事', icon: '/icons/competition.svg' },
  { id: 'reviews', name: '服务评价', icon: '/icons/reviews.svg' },
  { id: 2, name: '政务服务', icon: '/icons/government.svg' },
  { id: 3, name: '无人机托管', icon: '/icons/maintenance.svg' },
  { id: 5, name: '无人机表演', icon: '/icons/drone-show-v2.svg' },
  { id: 7, name: '无人机租赁', icon: '/icons/rent.svg' },
  { id: 4, name: '无人机吊运', icon: '/icons/lifting.svg' },
  { id: 11, name: '金融服务', icon: '/icons/finance.svg' },
  { id: 12, name: '维修服务', icon: '/icons/wrench.svg' }
])

// 将服务分组，每页 7 个 + 1 个更多
const servicePages = computed(() => {
  const pages = []
  const pageSize = 7
  const moreItem = { id: 'more', name: '更多服务', icon: '/icons/apps.svg' }

  for (let i = 0; i < quickServices.value.length; i += pageSize) {
    const page = quickServices.value.slice(i, i + pageSize)
    // 填充空位
    while (page.length < 7) {
      page.push({ id: `empty-${pages.length}-${page.length}`, isEmpty: true })
    }
    // 添加更多服务按钮
    page.push(moreItem)
    pages.push(page)
  }
  return pages
})

// 推荐服务列表
const displayServices = ref([
  { id: 1, name: '无人机物流', description: '城市极速配送，解决最后一公里难题', icon: '/icons/logistics-drone.svg' },
  { id: 2, name: '政务服务', description: '高效环保监测、交通疏导、安全巡查', icon: '/icons/government.svg' },
  { id: 3, name: '无人机托管', description: '专业机库托管，定期维护保养', icon: '/icons/maintenance.svg' }, // 绿色渐变
  { id: 4, name: '无人机吊运', description: '建筑材料、基站设备高空精准吊运', icon: '/icons/lifting.svg' }
])

const goToService = (id) => {
  if (id === 'flight') {
    window.location.href = 'https://wx.zndkfx.com'
  } else if (id === 8) {
    goToDelivery()
  } else if (id === 9) {
    router.push('/study')
  } else if (id === 14) {
    router.push('/medical')
  } else if (id === 'reviews') {
    router.push('/reviews')
  } else if (id === 'more') {
    // 切换到服务列表 Tab (假设 Tabbar中有这个路径，或者跳转到列表页)
    router.push('/services')
  } else {
    router.push(`/service-detail/${id}`)
  }
}

const goToDetail = (id) => {
  router.push(`/service-detail/${id}`)
}

// Banner 数据（从后端 _home.banners 配置加载，以下为默认兜底）
const defaultBanners = [
  { title: '无人机外卖', link: 'delivery', image: '/api/service-covers/8.webp' },
  { title: '无人机飞手培训', link: '/service-detail/6', image: '/api/service-covers/6.webp' },
  { title: '医疗配送', link: '/medical', image: '/api/service-covers/14.webp' }
]
const banners = ref(defaultBanners.map(item => ({ ...item })))
const bannerImage = (item) => item.image && !item.failed
  ? item.image
  : defaultBanners.find(b => b.link === item.link)?.image
const bannerAction = (link) => link === 'delivery' ? '去下单' : link === '/medical' ? '进入工作台' : '查看详情'

const handleBannerClick = (item) => {
  if (item.link === 'delivery') return goToDelivery()
  if (typeof item.link === 'string' && item.link.startsWith('/') && !item.link.startsWith('//')) {
    const path = item.link.startsWith('/cases/') ? '/cases' : item.link
    if (router.resolve(path).matched.length) router.push(path)
  }
}

const goToDelivery = () => {
  window.location.href = 'https://app.wzsjy.com:8446/h5/#/pages/diy/diy?pageId=130&title=%E6%97%A0%E4%BA%BA%E6%9C%BA%E5%A4%96%E5%8D%96%E9%85%8D%E9%80%81&jyauthcode='
}
</script>

<style scoped>
.service-results {
  background: white;
  border-radius: 16px;
  box-shadow: 0 12px 32px #17335420;
  max-height: 42vh;
  overflow: auto;
  color: #243653;
}
.service-results :is(button, span) {
  display: flex;
  justify-content: space-between;
  background: none;
  border: none;
  width: 100%;
  padding: 14px 18px;
  font-size: 15px;
  color: inherit;
}
.service-results button:hover { background: #eff7ff; }
.home-page {
  background-color: transparent;
  min-height: 100vh;
  /* 与 Tabbar 实际占位高度保持一致，确保底部卡片完整露出且“贴合” */
  padding-bottom: var(--tabbar-height);
  width: 100%;
  max-width: var(--page-max-width);
  margin: 0 auto;

  /* === Home 首屏可调参数 ===
   * - 背景高度固定，不跟“调参”变化（避免背景被压缩裁切）
   * - 只调金刚区覆盖高度，下面整体会跟着动
   */
  --home-bg-height: 300px;
  --home-overlay-overlap: 40px;
}

/* 沉浸式视频背景 */
.video-header {
  height: var(--home-bg-height);
  position: fixed; /* 固定定位 */
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 100%;
  max-width: var(--page-max-width);
  z-index: 0;
  overflow: hidden;
  background: #000;
}

.video-placeholder {
  height: var(--home-bg-height);
  width: 100%;
  max-width: var(--page-max-width);
  margin: 0 auto;
}

.bg-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
  display: block;
}

.video-mask {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: linear-gradient(180deg, rgba(0,0,0,0.3) 0%, rgba(0,0,0,0) 50%, rgba(0,0,0,0.1) 100%);
  pointer-events: none;
}

/* 悬浮顶部区域 */
.float-header {
  position: fixed; /* 固定定位 */
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 100%;
  max-width: var(--page-max-width);
  z-index: 100;
  padding: calc(12px + env(safe-area-inset-top)) 16px 20px;
  color: #fff;
  background: linear-gradient(180deg, rgba(0,0,0,0.4) 0%, transparent 100%);
}

.location-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
  font-size: 14px;
}

.location-text {
  display: flex;
  align-items: center;
  gap: 4px;
  color: #fff;
  text-shadow: 0 1px 2px rgba(0,0,0,0.5);
}

.weather-info {
  color: #fff;
  text-shadow: 0 1px 2px rgba(0,0,0,0.5);
}

.search-bar :deep(.van-search) {
  padding: 0;
  background: transparent;
}

.search-bar :deep(.van-search__content) {
  background: rgba(255, 255, 255, 0.15); /* 毛玻璃背景 */
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border-radius: 20px; /* iOS 风格大圆角 */
  border: 1px solid rgba(255, 255, 255, 0.2);
}

.search-bar :deep(.van-field__control) {
  color: #fff;
}

.search-bar :deep(.van-icon) {
  color: rgba(255, 255, 255, 0.8);
}

.search-bar :deep(input::placeholder) {
  color: rgba(255, 255, 255, 0.6);
}

/* 功能金刚区 - 悬浮卡片 (磨玻璃) */
.overlay-card {
  position: relative;
  z-index: 10;
  margin: calc(-1 * var(--home-overlay-overlap)) 12px 10px; /* 向上重叠，左右留空 */
  background: rgba(255, 255, 255, 0.25); /* 极简透明度 */
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border-top: 1px solid rgba(255, 255, 255, 0.3); /* 细腻顶部边框 */
  border-radius: 24px 24px 24px 24px; /* iOS 风格大圆角 */
  padding: 24px 0 0; /* 增加顶部留白 */
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.05); /* 柔和投影 */
}

.function-swipe {
  padding-bottom: 28px;
}

.function-swipe :deep(.van-swipe__indicator) {
  width: 12px;
  height: 4px;
  border-radius: 2px;
  background-color: rgba(0, 0, 0, 0.1);
  opacity: 1;
  transition: all 0.3s;
}

.function-swipe :deep(.van-swipe__indicator--active) {
  width: 20px;
  background-color: #1a1a1a; /* 深色指示器 */
}

.function-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  row-gap: 20px; /* 增加行间距 */
}

.function-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px; /* 增加图标与文字间距 */
  cursor: pointer;
}

.function-icon-wrapper, .feed-icon {
  width: 48px;
  height: 48px;
  display: grid;
  place-items: center;
  border-radius: 13px;
}

.function-name {
  font-size: 13px; /* 微调字号 */
  color: #1a1a1a; /* 主体深色文本 */
  font-weight: 500;
}

/* 消息通知 */
.notice-bar-section {
  margin: 0 12px 20px; /* 增加底部间距 */
  background: rgba(255, 255, 255, 0.25); /* 极简透明度 */
  border-radius: 16px; /* iOS 风格圆角 */
  overflow: hidden;
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border: 1px solid rgba(255, 255, 255, 0.3); /* 细腻边框 */
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.05); /* 柔和投影 */
}

.notice-swipe {
  height: 40px;
  line-height: 40px;
}

/* 内容区域 */
.content-area {
  padding: 0 12px;
}

/* 特色卡片 */
.banner-section {
  margin-bottom: 12px;
  border-radius: 16px; /* iOS 风格圆角 */
  overflow: hidden;
}

.my-swipe .van-swipe-item {
  color: #fff;
  font-size: 20px;
  text-align: center;
}

.local-banner { position: relative; height: clamp(138px, 42vw, 210px); background: #144e87; }
.banner-copy {
  position: absolute;
  inset: 0;
  padding: 0 5% 23px;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  background: linear-gradient(transparent 32%, rgba(4, 21, 43, .85));
}
.banner-copy strong { font-size: clamp(19px, 5.4vw, 25px); line-height: 32px; }
.banner-copy span { padding: 0 11px; line-height: 32px; font-size: 12px; font-weight: 600; color: #17385a; border-radius: 20px; background: white; }
.banner-copy .van-icon { vertical-align: middle; }
.my-swipe :deep(.van-swipe__indicators) { bottom: 9px; }
.my-swipe :deep(.van-swipe__indicator--active) { width: 16px; border-radius: 4px; }
.local-banner[data-link="delivery"] .banner-image { object-position: center 38%; }
.local-banner[data-link="/service-detail/6"] .banner-image { object-position: center 28%; }
.banner-image {
  width: 100%;
  height: clamp(138px, 42vw, 210px);
  object-fit: cover;
  display: block;
}

.recommend-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-bottom: 20px;
}

.recommend-card {
  padding: 16px;
  border-radius: 16px; /* iOS 风格圆角 */
  position: relative;
  height: 100px;
}

.blue-card {
  background: linear-gradient(rgba(0,0,0,0.3), rgba(0,0,0,0.3)), url('https://images.unsplash.com/photo-1473968512647-3e447244af8f?ixlib=rb-4.0.3&auto=format&fit=crop&w=600&q=80');
  background-size: cover;
  background-position: center;
  color: #fff;
}

.orange-card {
  background: linear-gradient(rgba(0,0,0,0.3), rgba(0,0,0,0.3)), url('https://www-cdn.djiits.com/dps/71685a7a83e4c70907f3c504f6806561.jpg');
  background-size: cover;
  background-position: center;
  color: #fff;
}

.recommend-card h4 {
  font-size: 16px;
  font-weight: bold;
  margin-bottom: 4px;
  text-shadow: 0 1px 2px rgba(0,0,0,0.5);
}

.recommend-card p {
  font-size: 12px;
  opacity: 0.9;
  text-shadow: 0 1px 2px rgba(0,0,0,0.5);
}

.card-icon {
  position: absolute;
  bottom: 12px;
  right: 12px;
  opacity: 0.8;
  color: #fff;
}

/* 推荐列表 */
.service-feed {
  background: rgba(255, 255, 255, 0.25); /* 极度克制的透明度 0.1 ~ 0.25 */
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border-radius: 20px; /* 圆润圆角 16~20px */
  padding: 24px; /* 内部大留白 */
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.05); /* 轻微投影 */
  border: 1px solid rgba(255, 255, 255, 0.3); /* 细腻边框 */
  margin-bottom: 20px;
}

.section-title {
  font-size: 18px;
  font-weight: 600;
  margin-bottom: 20px;
  color: #1a1a1a; /* 主体深色文本 */
  letter-spacing: 0.5px;
}

.feed-card {
  display: flex;
  align-items: center;
  gap: 16px; /* 增加间距 */
  padding: 16px 0;
  border-bottom: 1px solid rgba(0, 0, 0, 0.03); /* 极淡分割线 */
}

.feed-card:first-child {
  padding-top: 0;
}

.feed-card:last-child {
  border-bottom: none;
  padding-bottom: 0;
}

.feed-content {
  flex: 1;
}

.feed-title {
  font-size: 16px;
  font-weight: 600;
  color: #1a1a1a; /* 主体深色 */
  margin-bottom: 6px;
}

.feed-desc {
  font-size: 13px;
  color: rgba(0, 0, 0, 0.5); /* 次要信息克制淡灰 */
  line-height: 1.4;
}
</style>
