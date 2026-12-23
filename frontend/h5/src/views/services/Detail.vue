<template>
  <div class="service-detail-page" :class="{ 'study-detail-theme': ['9', '6'].includes(serviceId) }">
    <nav class="detail-nav">
      <button aria-label="返回" @click="onBack"><van-icon name="arrow-left" /></button>
      <span>服务详情</span>
      <router-link to="/home" aria-label="返回首页"><van-icon name="wap-home-o" /></router-link>
    </nav>

    <div class="detail-content" v-if="loading">
      <div style="padding: 100px 0; text-align: center;">
        <van-loading vertical>加载中...</van-loading>
      </div>
    </div>

    <van-empty v-else-if="loadError || !serviceConfig.name"
      :description="loadError ? '暂时无法加载服务，请检查网络后重试' : '该服务暂未配置或已下架'">
      <van-button round type="primary" @click="fetchServiceData">重新加载</van-button>
      <van-button round to="/services">返回服务大厅</van-button>
    </van-empty>
    <div class="detail-content" v-else>
      <header class="flight-header">
        <img :key="coverUrl" :src="coverUrl" :alt="serviceConfig.name + '场景示意'" fetchpriority="high"
          :style="{ objectPosition: serviceConfig.headerImagePosition || 'center' }"
          @error="onCoverError" />
        <div class="flight-copy">
          <div class="flight-code"><i></i>{{ String(serviceId).padStart(2, '0') }} / {{ category }}</div>
          <h1>{{ serviceConfig.name }}</h1>
          <p>{{ serviceConfig.slogan }}</p>
        </div>
      </header>
      <main class="detail-body">
      <div class="study-highlights-row" v-if="['9', '6'].includes(serviceId) && serviceConfig.highlights && serviceConfig.highlights.length > 0">
        <div v-for="(hl, idx) in serviceConfig.highlights" :key="idx" class="hl-card">
          <div class="hl-icon-wrap">
            <van-icon :name="hl.icon || 'star'" class="hl-icon" />
          </div>
          <div class="hl-text">
            <div class="hl-title">{{ hl.title }}</div>
            <div class="hl-desc">{{ hl.desc }}</div>
          </div>
        </div>
      </div>

      <!-- 服务介绍 -->
      <div class="section-card" v-if="(serviceId !== '6' || !serviceConfig.trainingInfo) && serviceConfig.intro && serviceId !== '9'">
        <h2 class="section-title">服务概况</h2>
        <p class="section-text">{{ serviceConfig.intro }}</p>
      </div>

      <!-- 研学课程包列表 -->
      <template v-if="serviceId === '9' && studyPackagesList.length > 0">
        <div class="section-card">
          <h2 class="section-title">选择课程</h2>

          <div class="study-package-list">
            <div
              v-for="pkg in studyPackagesList"
              :key="pkg.id"
              class="study-package-card"
              :class="{ recommended: pkg.recommended }"
              @click="goToStudyDetail(pkg.id)"
            >
              <div v-if="pkg.recommended" class="recommend-badge">推荐</div>
              <div class="pkg-card-header">
                <div class="pkg-card-name">{{ pkg.name }}</div>
                <div v-if="pkg.tag" class="pkg-card-tag">{{ pkg.tag }}</div>
              </div>
              <div class="pkg-card-price">
                <span class="currency">¥</span>
                <span class="amount">{{ pkg.price }}</span>
                <span class="unit">/人</span>
              </div>
              <div class="pkg-card-desc">{{ pkg.desc }}</div>
              <div class="pkg-card-highlights" v-if="pkg.highlights && pkg.highlights.length > 0">
                <div v-for="(h, i) in pkg.highlights.slice(0, 4)" :key="i" class="pkg-highlight-item">
                  <van-icon name="success" size="12" color="var(--blue)" />
                  <span>{{ h }}</span>
                </div>
              </div>
              <button class="pkg-card-action">查看详情 <van-icon name="arrow" /></button>
            </div>
          </div>
        </div>
      </template>

        <div class="section-card" v-if="studyShowcase.length">
          <h2 class="section-title">实景与课程</h2>
          <div class="training-showcase-list">
            <div
              v-for="(item, idx) in studyShowcase"
              :key="idx"
              class="training-showcase-item"
              @click="previewStudy(item)"
            >
              <div class="training-showcase-image">
                <van-image :src="getCompressedImage(item.image, 600)" fit="cover" width="100%" height="100%" />
              </div>
              <div class="training-showcase-info">
                <div class="training-showcase-title">{{ item.title }}</div>
                <div class="training-showcase-desc">{{ item.desc }}</div>
              </div>
            </div>
          </div>
        </div>

      <!-- 服务项目 -->
      <div class="section-card" v-if="(serviceId !== '6' || !serviceConfig.trainingInfo) && serviceConfig.projects && serviceConfig.projects.length > 0">
        <h2 class="section-title">服务项目</h2>
        <div class="project-grid">
          <component
            :is="serviceId === '13' || isClickableProject(item) ? 'button' : 'div'"
            v-for="(item, index) in serviceConfig.projects"
            :key="index" 
            class="project-item"
            :class="{ 'clickable-project': serviceId === '13' || isClickableProject(item) }"
            @click="onProjectClick(item)"
          >
            <van-icon :name="normalizeUrl(item.icon)" size="21" />
            <span>{{ item.name }}</span>
            <van-icon v-if="serviceId === '13' || isClickableProject(item)" name="arrow" size="14" />
          </component>
        </div>
      </div>

      <!-- 课程安排 (针对研学) -->
      <div class="section-card" v-if="serviceId === '9' && serviceConfig.courseSchedule">
        <h2 class="section-title">课程安排</h2>
        <div class="schedule-container">
          <div v-for="(step, idx) in serviceConfig.courseSchedule" :key="idx" class="schedule-item">
            <div class="schedule-time">{{ step.time }}</div>
            <div class="schedule-marker">
              <div class="schedule-dot"></div>
            </div>
            <div class="schedule-content">
              <div class="schedule-text">{{ step.content }}</div>
              <div class="schedule-remark" v-if="step.remark">{{ step.remark }}</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 研学费用 (针对研学) -->
      <div class="section-card" v-if="serviceId === '9' && serviceConfig.studyPrice">
        <h2 class="section-title">研学费用</h2>
        <div class="price-list">
          <div class="price-item">
            <span class="label">半日营 - 单纯体验课堂</span>
            <span class="price">{{ serviceConfig.studyPrice }}</span>
          </div>
        </div>
      </div>

      <!-- 服务优势 -->
      <div class="section-card" v-if="(serviceId !== '6' || !serviceConfig.trainingInfo) && serviceConfig.advantages && serviceConfig.advantages.length > 0">
        <h2 class="section-title">服务优势</h2>
        <div class="advantage-list">
          <div v-for="(adv, index) in serviceConfig.advantages" :key="index" class="advantage-item">
            <span class="point-no">{{ String(index + 1).padStart(2, '0') }}</span>
            <span>{{ adv }}</span>
          </div>
        </div>
      </div>

      <!-- 飞手培训专属内容 -->
      <template v-if="serviceId === '6' && serviceConfig.trainingInfo">
        <div class="section-card">
          <h2 class="section-title" :style="{ borderLeftColor: serviceConfig.mainColor }">报名条件</h2>
          <div class="training-list">
            <div v-for="(cond, idx) in serviceConfig.trainingInfo.conditions" :key="idx" class="training-item">
              {{ cond }}
            </div>
          </div>
        </div>

        <div class="section-card">
          <h2 class="section-title" :style="{ borderLeftColor: serviceConfig.mainColor }">培训费用</h2>
          <div class="price-list">
            <div v-for="(p, idx) in serviceConfig.trainingInfo.prices" :key="idx" class="price-item">
              <span class="label">{{ p.label }}</span>
              <span class="price">{{ p.price }}</span>
            </div>
          </div>
        </div>

        <div class="section-card">
          <h2 class="section-title">教学特色</h2>
          <div class="feature-list">
            <div v-for="(f, idx) in serviceConfig.trainingInfo.features" :key="idx" class="feature-item">
              <div class="feature-title">{{ f.title }}</div>
              <div class="feature-desc">{{ f.desc }}</div>
            </div>
          </div>
        </div>

        <!-- [恢复] 公司简介 -->
        <div class="section-card" v-if="serviceConfig.trainingInfo.companyIntro">
          <h2 class="section-title">公司简介</h2>
          <div class="company-intro">
            <div class="intro-title">{{ serviceConfig.trainingInfo.companyIntro.title }}</div>
            <p class="section-text">{{ serviceConfig.trainingInfo.companyIntro.content }}</p>
          </div>
        </div>

        <!-- [恢复] 执照功能 -->
        <div class="section-card" v-if="serviceConfig.trainingInfo.licenseFunction">
          <h2 class="section-title">执照功能</h2>
          <div class="license-intro">
            <p class="section-text">{{ serviceConfig.trainingInfo.licenseFunction.content }}</p>
            <div class="law-quote">{{ serviceConfig.trainingInfo.licenseFunction.quote }}</div>
          </div>
        </div>
      </template>

        <!-- [恢复] 联系方式 (复刻原版) -->
        <div class="section-card contact-section" v-if="serviceConfig.contactPhone || serviceConfig.address">
          <h2 class="section-title">联系方式</h2>
          <div class="contact-list">
            <!-- 电话 1 -->
            <div class="contact-item" v-if="serviceConfig.contactPhone">
              <div class="contact-icon-wrap">
                <van-icon name="phone-o" />
              </div>
              <div class="contact-content">
                <div class="contact-label">联系电话</div>
                <div class="contact-value">{{ serviceConfig.contactPhone }}</div>
              </div>
              <van-button
                type="primary"
                size="small"
                round
                class="call-btn"
                :url="'tel:' + serviceConfig.contactPhone"
              >
                拨打
              </van-button>
            </div>

            <!-- 电话 2 (针对飞手培训、研学等) -->
            <div class="contact-item" v-if="serviceConfig.contactPhone2">
              <div class="contact-icon-wrap">
                <van-icon name="phone-o" />
              </div>
              <div class="contact-content">
                <div class="contact-label">咨询热线</div>
                <div class="contact-value">{{ serviceConfig.contactPhone2 }}</div>
              </div>
              <van-button
                type="primary"
                size="small"
                round
                class="call-btn"
                :url="'tel:' + serviceConfig.contactPhone2"
              >
                拨打
              </van-button>
            </div>

            <!-- 联系地址 -->
            <div class="contact-item" v-if="serviceConfig.address">
              <div class="contact-icon-wrap">
                <van-icon name="location-o" />
              </div>
              <div class="contact-content">
                <div class="contact-label">联系地址</div>
                <div class="contact-value">{{ serviceConfig.address }}</div>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>

    <!-- 底部操作栏 -->
    <div v-if="!loading && !loadError && serviceConfig.name" class="action-bar">
      <a v-if="serviceConfig.contactPhone" :href="'tel:' + serviceConfig.contactPhone">
        <van-icon name="phone-o" size="20" />电话咨询
      </a>
      <button @click="onApply">{{ actionButtonText }}<van-icon name="arrow" /></button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showImagePreview } from 'vant'
import axios from 'axios'
import { smartBack } from '@/utils/miniprogram'

const route = useRoute()
const router = useRouter()
const onBack = () => smartBack(router)
const serviceId = computed(() => String(route.params.id))
const categories = ['LOGISTICS', 'PUBLIC SERVICES', 'FLEET MANAGEMENT', 'HEAVY LIFT', 'DRONE SHOW', 'PILOT TRAINING', 'RENTAL', 'FOOD DELIVERY', 'EDUCATION', 'SALES', 'FINANCE', 'MAINTENANCE', 'RACING', 'MEDICAL DELIVERY']
const category = computed(() => categories[Number(serviceId.value) - 1] || 'UAV')
const loadError = ref(false)
let requestId = 0

const loading = ref(true)
const serviceConfig = ref({})
const studyShowcase = ref([])
const defaultCover = computed(() => `/api/service-covers/${serviceId.value}.webp`)
const coverUrl = computed(() => {
  const url = serviceConfig.value.headerImage
  if (!url || url.startsWith('/api/service-covers/')) return defaultCover.value
  return getCompressedImage(url, 1280)
})

function onCoverError(event) {
  const image = event.currentTarget
  if (image.getAttribute('src') !== defaultCover.value) image.src = defaultCover.value
  else image.hidden = true
}

// 研学课程包列表
const studyPackagesList = computed(() => {
  if (serviceId.value !== '9') return []
  const packages = serviceConfig.value?.packages || {}
  return Object.entries(packages)
    .filter(([_, pkg]) => pkg)
    .map(([id, pkg]) => ({
      id,
      name: pkg.name || '',
      tag: pkg.tag || '',
      price: pkg.price || 0,
      recommended: pkg.recommended || false,
      desc: pkg.desc || pkg.intro || '',
      highlights: pkg.cardHighlights || []
    }))
    .sort((a, b) => (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0))
})

// 跳转到研学课程包详情
const goToStudyDetail = (pkgId) => {
  router.push(`/study/${pkgId}`)
}

const normalizeUrl = (url) => {
  if (!url) return ''
  // 如果是远程地址、base64 或已经以 / 开头，直接返回
  if (url.startsWith('http') || url.startsWith('data:') || url.startsWith('/')) return url
  // 如果包含点（如 .svg, .png）或者是存放在特定目录下的，补齐开头的 /
  if (url.includes('.') || url.includes('/')) return `/${url}`
  // 否则认为是 Vant 内置图标名，不加斜杠（加了斜杠 Vant 会当成图片加载导致 404）
  return url
}

// 获取压缩后的图片URL
const getCompressedImage = (url, width = 800) => {
  if (!url) return ''
  const normalizedUrl = normalizeUrl(url)
  if (!normalizedUrl) return ''
  if (/\.svg(?:$|[?#])/i.test(normalizedUrl) || /^(https?:|data:)/i.test(normalizedUrl)) return normalizedUrl
  return `/api/image?url=${encodeURIComponent(normalizedUrl)}&width=${width}&quality=75`
}


const fetchServiceData = async () => {
  const current = ++requestId
  loading.value = true
  loadError.value = false
  serviceConfig.value = {}
  studyShowcase.value = []
  try {
    const { data } = await axios.get('/api/services/config')
    if (current !== requestId) return
    if (!data?.success || !data.data) throw new Error('配置加载失败')
    const config = data.data[serviceId.value]
    if (!config?.name?.trim()) return
    serviceConfig.value = config
    let gallery = config.studyShowcase || config.trainingInfo?.showcase
    if (serviceId.value === '9' && !gallery?.length) {
      const result = await axios.get('/api/study/showcase').catch(() => null)
      if (current !== requestId) return
      gallery = result?.data?.data
    }
    if (Array.isArray(gallery)) studyShowcase.value = gallery.filter(item => item?.image)
  } catch {
    if (current === requestId) loadError.value = true
  } finally {
    if (current === requestId) loading.value = false
  }
}

const previewStudy = (item) => {
  if (!item?.image) return
  showImagePreview([getCompressedImage(item.image, 1200)])
}

const actionButtonText = computed(() => {
  if (serviceId.value === '14') return '进入医疗配送工作台'
  if (['1', '4', '8'].includes(serviceId.value)) return '立即下单'
  if (serviceId.value === '13') return '立即报名'
  if (['6', '9'].includes(serviceId.value)) return '立即报名'
  return '立即办理'
})

const onApply = () => {
  if (serviceId.value === '14') return router.push('/medical')
  if (serviceId.value === '8') {
    window.location.href = 'https://app.wzsjy.com:8446/h5/#/pages/diy/diy?pageId=130&title=%E6%97%A0%E4%BA%BA%E6%9C%BA%E5%A4%96%E5%8D%96%E9%85%8D%E9%80%81&jyauthcode='
  } else if (serviceId.value === '9') {
    // 研学服务：如果有课程包，跳转到第一个推荐的或第一个课程包
    const packages = studyPackagesList.value
    if (packages.length > 0) {
      const recommended = packages.find(p => p.recommended)
      const targetPkg = recommended || packages[0]
      router.push(`/study/${targetPkg.id}`)
    } else {
      router.push(`/service-apply/${serviceId.value}`)
    }
  } else {
    router.push(`/service-apply/${serviceId.value}`)
  }
}

// 判断服务项目是否可点击跳转
const isClickableProject = (item) => {
  if (serviceId.value === '1' && item.name === '医疗运输') return true
  return false
}

const onProjectClick = (item) => {
  if (serviceId.value === '13') {
    const roleMap = {
      '裁判员': 'referee', '教练员': 'coach', '运动员': 'athlete', '俱乐部': 'club'
    }
    const role = roleMap[item.name]
    if (role) {
      router.push({ path: `/service-apply/${serviceId.value}`, query: { role } })
    }
  } else if (serviceId.value === '1' && item.name === '医疗运输') {
    // 与「医疗配送」入口保持一致，进入订单工作台。
    router.push('/medical')
  }
}

watch(serviceId, fetchServiceData, { immediate: true })
</script>

<style scoped>
@import './service-detail.css';
.study-highlights-row {
  display: flex;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  padding: 18px 0;
  gap: 12px;
  border-bottom: 1px solid var(--line);
}
.hl-card {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 min(88%, 275px);
  background: #f3f7fc;
  padding: 14px;
  scroll-snap-align: start;
  border-radius: 6px;
}
.hl-icon { color: var(--blue); font-size: 24px; }
.hl-title { font-size: 15px; font-weight: 600; margin-bottom: 5px; }
.hl-desc { font-size: 13px; color: #48617a; line-height: 1.5; }
.price-list {
  margin-top: 4px;
}

.price-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 0;
  border-bottom: 1px dashed #ebedf0; /* 恢复原版虚线 */
}

.price-item:last-child {
  border-bottom: none;
}

.price-item .label {
  font-size: 14px;
  color: #323233;
}

.price-item .price {
  font-size: 16px;
  font-weight: 700;
  color: var(--ink); /* 恢复原版警告红 */
}

.training-list {
  padding: 4px 0;
}

.training-item {
  font-size: 14px;
  color: #424245;
  margin-bottom: 12px;
  line-height: 1.7;
  padding-left: 12px;
  position: relative;
}

.training-item::before {
  content: "";
  position: absolute;
  left: 0;
  top: 9px;
  width: 4px;
  height: 4px;
  background: #0071e3; /* 改为品牌蓝 */
  border-radius: 50%;
}

.feature-item {
  margin-bottom: 24px;
  padding-bottom: 20px;
  border-bottom: 1px solid #f5f5f7;
}

.feature-item:last-child {
  margin-bottom: 0;
  padding-bottom: 0;
  border-bottom: none;
}

.feature-title {
  font-size: 17px;
  font-weight: 700;
  color: #1d1d1f;
  margin-bottom: 8px;
  letter-spacing: -0.3px;
}

.feature-desc {
  font-size: 14px;
  color: #597085;
  line-height: 1.6;
}

/* 恢复飞手培训图文展示样式（左图右文） */
.training-showcase-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.training-showcase-item {
  display: flex;
  gap: 12px;
  padding: 12px;
  border-radius: 12px;
  background: #f7f8fa;
}

.training-showcase-image {
  flex: 0 0 110px;
  height: 80px;
  border-radius: 8px;
  overflow: hidden;
}

.training-showcase-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.training-showcase-title {
  font-size: 15px;
  font-weight: 700;
  color: #323233;
  margin-bottom: 4px;
}

.training-showcase-desc {
  font-size: 12px;
  color: #646566;
  line-height: 1.5;
  display: -webkit-box;
  line-clamp: 2;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 研学课程表样式 */
.schedule-container {
  padding: 10px 0;
}

.schedule-item {
  display: grid;
  grid-template-columns: 96px 22px 1fr;
  column-gap: 14px;
  padding-bottom: 24px;
  position: relative;
}

.schedule-item:last-child {
  padding-bottom: 0;
}

.schedule-time {
  font-size: 13px;
  color: #597085;
  padding-top: 2px;
  text-align: right;
  white-space: pre-line; /* 支持 “早班/午班” 两行时间 */
  line-height: 1.15;
}

.schedule-marker {
  position: relative;
  width: 22px;
  display: flex;
  justify-content: center;
  padding-top: 6px; /* 让点与第一行文本视觉对齐 */
}

.schedule-item:not(:last-child) .schedule-marker::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 14px; /* dot center */
  bottom: -24px; /* 延伸到下一项 */
  transform: translateX(-0.5px);
  width: 1px;
  border-left: 1px dashed #d2d2d7;
}

.schedule-dot {
  width: 8px;
  height: 8px;
  background: #0071e3;
  border-radius: 50%;
  position: relative;
  z-index: 1;
  box-shadow: 0 0 0 4px rgba(0, 113, 227, 0.1);
}

.schedule-content {
  flex: 1;
}

.schedule-text {
  font-size: 15px;
  font-weight: 600;
  color: #1d1d1f;
  margin-bottom: 4px;
}

.schedule-remark {
  font-size: 13px;
  color: #597085;
}

/* 飞手培训专项样式恢复 */
.intro-title {
  font-size: 17px;
  font-weight: 700;
  color: #1d1d1f;
  margin-bottom: 12px;
}

.law-quote {
  margin-top: 16px;
  padding: 16px;
  background: #f5f5f7;
  border-radius: 16px;
  font-size: 13px;
  color: #597085;
  line-height: 1.6;
  border-left: 4px solid #0071e3;
}

/* 联系方式复刻原版样式 */
.contact-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.contact-item {
  display: flex;
  align-items: center;
  gap: 12px;
}

.contact-icon-wrap {
  width: 32px;
  height: 32px;
  background: #f0f7ff;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #0071e3;
  font-size: 18px;
}

.contact-content {
  flex: 1;
}

.contact-label {
  font-size: 12px;
  color: #969799;
  margin-bottom: 2px;
}

.contact-value {
  font-size: 15px;
  font-weight: 500;
  color: #323233;
}

.call-btn {
  height: 28px !important;
  padding: 0 12px !important;
  font-size: 12px !important;
}

.study-package-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.study-package-card {
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 8px;
  cursor: pointer;
}
.study-package-card.recommended { border-left: 3px solid var(--blue); }
.recommend-badge {
  color: var(--blue);
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 8px;
}
.pkg-card-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.pkg-card-name {
  font-size: 16px;
  font-weight: 700;
  color: #1d1d1f;
  flex: 1;
}

.pkg-card-tag {
  font-size: 11px;
  color: #0071e3;
  background: rgba(0, 113, 227, 0.08);
  padding: 3px 10px;
  border-radius: 20px;
  font-weight: 500;
}

.pkg-card-price {
  display: flex;
  align-items: baseline;
  margin-bottom: 10px;
}

.pkg-card-price .currency {
  font-size: 14px;
  font-weight: 700;
  color: var(--ink);
}

.pkg-card-price .amount {
  font-size: 28px;
  font-weight: 800;
  color: var(--ink);
  line-height: 1;
  margin: 0 2px;
}

.pkg-card-price .unit {
  font-size: 12px;
  color: #597085;
}

.pkg-card-desc {
  font-size: 13px;
  color: #597085;
  line-height: 1.6;
  margin-bottom: 12px;
}

.pkg-card-highlights {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 16px;
}

.pkg-highlight-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #424245;
}

.pkg-card-action {
  display: flex;
  align-items: center;
  margin-left: auto;
  background: none;
  border: 0;
  color: var(--blue);
  font-size: 14px;
  cursor: pointer;
}
</style>
