<template>
  <div class="order-create-page" :style="{ '--keyboard-offset': keyboardOffset + 'px' }">
    <van-nav-bar title="医疗配送下单" left-arrow @click-left="onBack" fixed placeholder />
    <p class="page-intro">先确认配送地点，再填写物品信息</p>
    <div v-if="initializing" class="page-loading"><van-loading>正在准备下单信息…</van-loading></div>
    <div v-else-if="loadError" class="page-loading"><p>{{ loadError }}</p><van-button plain type="primary" @click="initialize">重新加载</van-button></div>
    <van-form v-else ref="formRef" @submit="onSubmit" @failed="onFailed" scroll-to-error>
      <section class="form-card location-card">
        <div class="card-heading"><h2>配送地点</h2><span>起降场配送</span></div>
        <div class="route-row">
          <span class="route-dot departure">寄</span>
          <div class="route-field">
            <van-field :model-value="departureName" name="departure_pad_id" label="起送点" placeholder="请选择起送点" readonly is-link @click="openPadSelect('departure')" :rules="[{ required: true, message: '请选择起送点' }]" />
            <p v-if="departurePad" class="pad-address">{{ departurePad.address || '已选择起送点' }}</p>
          </div>
        </div>
        <div class="route-row">
          <span class="route-dot arrival">收</span>
          <div class="route-field">
            <van-field :model-value="arrivalName" name="arrival_pad_id" label="目的地" placeholder="请选择目的地" readonly is-link @click="openPadSelect('arrival')" :rules="[{ required: true, message: '请选择目的地' }]" />
            <p v-if="arrivalPad" class="pad-address">{{ arrivalPad.address || '已选择目的地' }}</p>
          </div>
        </div>
        <p v-if="deliveryMode === 'platform' && routesLoading" class="field-hint">正在查询可达目的地…</p>
        <p v-else-if="deliveryMode === 'platform' && routesError" class="inline-error">{{ routesError }} <button type="button" class="text-button" @click="loadRouteEnds">重新加载</button></p>
        <p v-else-if="deliveryMode === 'platform' && form.start_site_no && !routeEnds.length" class="field-hint">该起送点暂无可用配送线路，请更换起送点</p>
        <p class="route-note">{{ deliveryMode === 'platform' ? '先选起送点，再选可达目的地，系统自动匹配航线。下单后自动推送物流平台，实际配送安排以配送方为准' : '物流对接未启用，使用本地起降场下单，配送安排请联系管理员' }}</p>
      </section>

      <section ref="senderSection" class="form-card">
        <div class="card-heading"><h2>寄件人</h2><button type="button" class="text-button" @click="senderExpanded = !senderExpanded">{{ senderExpanded ? '收起' : '修改' }}</button></div>
        <div v-show="!senderExpanded" class="contact-summary"><strong>{{ form.sender_name || '请填写寄件人' }}</strong><span>{{ maskPhone(form.sender_phone) }}</span><p>{{ form.sender_org || '请填写所属单位' }}</p></div>
        <div v-show="senderExpanded">
          <van-field v-model="form.sender_name" name="sender_name" label="姓名" placeholder="寄件人姓名" :rules="[{ required: true, message: '请填写寄件人姓名' }]" />
          <van-field v-model="form.sender_phone" name="sender_phone" label="手机号" type="tel" placeholder="寄件人手机号" :rules="phoneRules" />
          <van-field v-model="form.sender_org" name="sender_org" label="单位" placeholder="所属单位全称" :rules="[{ required: true, message: '请填写寄件人单位' }]" />
          <button type="button" class="contact-pick" @click="selectContact('sender')"><van-icon name="friends-o" />选择常用联系人</button>
        </div>
      </section>

      <section ref="receiverSection" class="form-card">
        <div class="card-heading"><h2>收件人</h2><button type="button" class="text-button" @click="receiverExpanded = !receiverExpanded">{{ receiverExpanded ? '收起' : '修改' }}</button></div>
        <div v-show="!receiverExpanded" class="contact-summary"><strong>{{ form.receiver_name || '选择收件人' }}</strong><span>{{ maskPhone(form.receiver_phone) }}</span><p>{{ form.receiver_org || '常用联系人或手动填写' }}</p></div>
        <div v-show="receiverExpanded">
          <button type="button" class="contact-pick" @click="selectContact('receiver')"><van-icon name="friends-o" />选择常用联系人</button>
          <van-field v-model="form.receiver_name" name="receiver_name" label="姓名" placeholder="收件人姓名" :rules="[{ required: true, message: '请填写收件人姓名' }]" />
          <van-field v-model="form.receiver_phone" name="receiver_phone" label="手机号" type="tel" placeholder="收件人手机号" :rules="phoneRules" />
          <van-field v-model="form.receiver_org" name="receiver_org" label="单位" placeholder="所属单位全称" :rules="[{ required: true, message: '请填写收件人单位' }]" />
        </div>
        <p v-if="receiverNotCertified" class="inline-error">收件人需先完成单位人员身份登记并通过审核</p>
      </section>

      <section class="form-card">
        <div class="card-heading"><h2>配送物品</h2><span>请确认包装完好</span></div>
        <van-field :model-value="itemTypeLabel" name="item_type" label="物品类型" placeholder="请选择" is-link readonly @click="showTypePicker = true" :rules="[{ required: true, message: '请选择物品类型' }]" />
        <div class="quantity-row">
          <van-field v-model="form.item_quantity" name="item_quantity" label="数量" type="digit" placeholder="1–999" :rules="[{ required: true, message: '请填写数量' }, { validator: v => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 999, message: '数量需为1–999的整数' }]" />
          <van-field v-model="form.item_unit" name="item_unit" label="单位" placeholder="请选择" is-link readonly @click="showUnitPicker = true" :rules="[{ required: true, message: '请选择单位' }]" />
        </div>
        <div class="option-section"><div class="option-label">温控要求 <span>选填，可多选</span></div>
          <van-checkbox-group v-model="form.temp_requirements" class="pill-options" direction="horizontal"><van-checkbox v-for="t in tempOptions" :key="t.value" :name="t.value" shape="square">{{ t.text }}</van-checkbox></van-checkbox-group>
        </div>
        <div class="photo-section"><div class="option-label">物品照片 <span>必填，1–3 张</span></div>
          <van-uploader v-model="itemImages" :max-count="3" :after-read="onItemImageUpload" accept="image/*" :disabled="submitting">
            <div class="upload-box"><van-icon name="photograph" size="25" /><span>添加照片</span></div>
          </van-uploader>
          <p class="field-hint">拍摄物品及包装，不上传身份证或其他个人证件</p>
          <button v-if="hasFailedUpload" type="button" class="text-button" @click="retryUploads">重试失败照片</button>
          <p v-if="photoError" class="inline-error">{{ photoError }}</p>
        </div>
        <van-field v-model="form.item_description" name="item_description" label="备注" type="textarea" rows="2" maxlength="500" placeholder="选填，如已密封包装、交接注意事项" />
      </section>

      <section class="form-card urgency-card"><div class="card-heading"><h2>紧急程度</h2></div>
        <van-radio-group v-model="form.urgency" direction="horizontal" class="urgency-options"><van-radio v-for="u in urgencyOptions" :key="u.value" :name="u.value">{{ u.text }}</van-radio></van-radio-group>
        <p class="field-hint">预估时长仅供参考，实际安排以配送方确认为准</p>
      </section>

      <div class="submit-section" :style="keyboardOffset ? { bottom: keyboardOffset + 'px' } : undefined">
        <div class="estimate-summary"><span>预估配送时长</span><strong>{{ estimating ? '计算中…' : estimate ? `约 ${estimate.estimated_minutes} 分钟` : '待选择地点' }}</strong><small>仅供参考，不承诺送达时间</small></div>
        <van-button type="primary" round native-type="button" @click="manualSubmit" :loading="submitting" :disabled="uploading || (deliveryMode === 'platform' && (routesLoading || !!routesError || !selectedRoute))" class="submit-button">{{ uploading ? '照片上传中' : '确认下单' }}</van-button>
      </div>
    </van-form>

    <van-action-sheet v-model:show="showContactPicker" title="选择常用联系人"><div class="selection-list">
      <van-cell v-for="c in contacts" :key="c.id" :title="c.name" :label="`${maskPhone(c.phone)} · ${c.org_name || '未填写单位'}`" is-link @click="onContactSelected(c)" />
      <van-empty v-if="!contacts.length" description="暂无常用联系人，可返回手动填写" />
      <div class="picker-footer"><van-button block plain type="primary" native-type="button" @click="manageContacts">管理联系人</van-button></div>
    </div></van-action-sheet>
    <van-action-sheet v-model:show="showPadPicker" :title="padPickerTitle"><div class="selection-list">
      <p class="picker-tip">仅列出可用起降场，不支持任意地址配送</p>
      <van-loading v-if="padTarget === 'arrival' && routesLoading">正在查询可达目的地…</van-loading>
      <template v-else>
        <p v-if="padTarget === 'arrival' && routesError" class="inline-error">{{ routesError }} <button type="button" class="text-button" @click="loadRouteEnds">重新加载</button></p>
        <van-cell v-for="pad in pickerPads" :key="pad.id" :title="pad.name" :label="isDisabledPad(pad) ? '不能与另一端选择同一站点' : pad.address" is-link @click="onPadSelected(pad)" :class="{ 'disabled-pad': isDisabledPad(pad) }" />
        <van-empty v-if="!pickerPads.length && !routesError" :description="padTarget === 'arrival' && deliveryMode === 'platform' ? '该起送点暂无可用配送线路' : '暂无可用站点，请联系平台'" />
      </template>
    </div></van-action-sheet>
    <van-popup v-model:show="showTypePicker" position="bottom" round><van-picker :columns="typeColumns" @confirm="onTypeConfirm" @cancel="showTypePicker = false" title="选择物品类型" /></van-popup>
    <van-popup v-model:show="showUnitPicker" position="bottom" round><van-picker :columns="unitColumns" @confirm="onUnitConfirm" @cancel="showUnitPicker = false" title="选择单位" /></van-popup>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { showSuccessToast, showFailToast, showToast } from 'vant'
import { useMedicalStore } from '@/stores/medical'
import axios from '@/utils/http'
import { smartBack } from '@/utils/miniprogram'
import { draftFields, saveMedicalDraft, loadMedicalDraft, clearMedicalDraft } from '@/utils/medicalDraft'

const router = useRouter()
const route = useRoute()
const onBack = () => smartBack(router)
const store = useMedicalStore()
const formRef = ref(null)
const senderSection = ref(null)
const receiverSection = ref(null)
const form = reactive({ sender_name: '', sender_phone: '', sender_org: '', receiver_name: '', receiver_phone: '', receiver_org: '', departure_pad_id: '', arrival_pad_id: '', start_site_no: '', end_site_no: '', route_no: '', direction: '', item_type: '', item_quantity: '', item_unit: '', temp_requirements: [], item_images: [], item_description: '', urgency: 'normal' })
const initializing = ref(true)
const loadError = ref('')
const senderExpanded = ref(false)
const receiverExpanded = ref(true)
const itemImages = ref([])
const submitting = ref(false)
const photoError = ref('')
const receiverNotCertified = ref(false)
const estimate = ref(null)
const estimating = ref(false)
const keyboardOffset = ref(0)
const contacts = computed(() => store.contacts)
const pads = computed(() => store.pads.filter(p => p.enabled !== false))
const deliveryMode = ref('local')
const platformSites = ref([])
const routeEnds = ref([])
const routesLoading = ref(false)
const routesError = ref('')
const sitePad = site => ({ id: site.siteNo, name: site.name, address: site.region || '' })
const departureSites = computed(() => deliveryMode.value === 'platform' ? platformSites.value.map(sitePad) : pads.value)
const arrivalSites = computed(() => deliveryMode.value === 'platform' ? routeEnds.value.map(end => sitePad(end.site)) : pads.value)
const departureId = computed(() => deliveryMode.value === 'platform' ? form.start_site_no : form.departure_pad_id)
const arrivalId = computed(() => deliveryMode.value === 'platform' ? form.end_site_no : form.arrival_pad_id)
const departurePad = computed(() => departureSites.value.find(p => p.id === departureId.value))
const arrivalPad = computed(() => arrivalSites.value.find(p => p.id === arrivalId.value))
const selectedRoute = computed(() => routeEnds.value.find(end => end.site.siteNo === form.end_site_no)?.routes?.[0])
const departureName = computed(() => departurePad.value?.name || '')
const arrivalName = computed(() => arrivalPad.value?.name || '')
const showContactPicker = ref(false)
const showPadPicker = ref(false)
const showTypePicker = ref(false)
const showUnitPicker = ref(false)
const contactTarget = ref('receiver')
const padTarget = ref('departure')
const padPickerTitle = computed(() => padTarget.value === 'departure' ? '选择起送点' : '选择目的地')
const pickerPads = computed(() => padTarget.value === 'departure' ? departureSites.value : arrivalSites.value)
const typeColumns = [{ text: '血液制品', value: 'blood' }, { text: '检验样本', value: 'sample' }, { text: '药品制剂', value: 'medicine' }, { text: '医疗器械', value: 'equipment' }, { text: '其他', value: 'other' }]
const unitColumns = ['件', '箱', '袋', '盒', '支', '瓶', '份'].map(v => ({ text: v, value: v }))
const tempOptions = [{ text: '常温', value: 'normal' }, { text: '冷藏', value: 'refrigerated' }, { text: '冷冻', value: 'frozen' }, { text: '避光', value: 'lightproof' }]
const urgencyOptions = [{ text: '普通', value: 'normal' }, { text: '加急', value: 'urgent' }, { text: '特急', value: 'critical' }]
const phoneRules = [{ required: true, message: '请填写手机号' }, { pattern: /^1[3-9]\d{9}$/, message: '手机号格式错误' }]
const itemTypeLabel = computed(() => typeColumns.find(t => t.value === form.item_type)?.text || '')
const uploading = computed(() => itemImages.value.some(f => f.status === 'uploading'))
const hasFailedUpload = computed(() => itemImages.value.some(f => f.status === 'failed'))
let userId = ''
let disposed = false
let draftReady = false
let submitted = false
let estimateSequence = 0
let routesSequence = 0
let initializeSequence = 0
function sameAccount() {
  try { return String(JSON.parse(localStorage.getItem('user') || 'null')?.id || '') === userId } catch { return false }
}
function syncSelectedRoute() {
  form.route_no = selectedRoute.value?.routeNo || ''
  form.direction = selectedRoute.value?.direction || ''
}
async function loadRouteEnds() {
  const sequence = ++routesSequence
  const start = form.start_site_no
  routesError.value = ''
  routeEnds.value = []
  form.route_no = ''; form.direction = ''
  estimate.value = null
  routesLoading.value = false
  if (deliveryMode.value !== 'platform' || !start) return
  routesLoading.value = true
  try {
    const res = await axios.get('/api/medical/delivery/ends', { params: { start_site_no: start }, timeout: 15000 })
    if (disposed || sequence !== routesSequence || start !== form.start_site_no || !sameAccount()) return
    if (!res.data?.success || !Array.isArray(res.data.data?.ends)) throw new Error('配送线路暂未加载成功')
    routeEnds.value = res.data.data.ends
    if (!arrivalSites.value.some(p => p.id === form.end_site_no)) form.end_site_no = ''
    syncSelectedRoute()
  } catch (e) {
    if (!disposed && sequence === routesSequence && sameAccount()) {
      form.end_site_no = ''
      routesError.value = e.response?.data?.message || e.message || '配送线路加载失败，请重试'
    }
  } finally { if (sequence === routesSequence) routesLoading.value = false }
}
watch(() => form.start_site_no, () => {
  if (initializing.value || deliveryMode.value !== 'platform') return
  form.end_site_no = ''
  void loadRouteEnds()
}, { flush: 'sync' })
watch(() => form.end_site_no, syncSelectedRoute, { flush: 'sync' })
function maskPhone(phone) { return String(phone || '').replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') }
function onTypeConfirm({ selectedOptions }) { form.item_type = selectedOptions[0]?.value || ''; showTypePicker.value = false }
function onUnitConfirm({ selectedOptions }) { form.item_unit = selectedOptions[0]?.value || ''; showUnitPicker.value = false }

async function initialize() {
  const sequence = ++initializeSequence
  ++routesSequence
  initializing.value = true
  loadError.value = ''
  draftReady = false
  try {
    userId = String(JSON.parse(localStorage.getItem('user') || 'null')?.id || '')
    // 使用当前账号的新响应，不能复用上个账号的 Pinia 缓存。
    const [certRes, padsRes, contactsRes] = await Promise.all([
      axios.get('/api/medical/certification/status', { timeout: 15000 }),
      axios.get('/api/medical/delivery/sites', { timeout: 15000 }),
      axios.get('/api/medical/contacts', { timeout: 15000 })
    ])
    if (disposed || sequence !== initializeSequence || !sameAccount()) return
    if (!certRes.data?.success || !padsRes.data?.success || !contactsRes.data?.success ||
      !['platform', 'local'].includes(padsRes.data.data?.mode) || !Array.isArray(padsRes.data.data?.sites)) throw new Error('下单信息暂未加载成功')
    store.certification = certRes.data.data
    deliveryMode.value = padsRes.data.data.mode
    platformSites.value = deliveryMode.value === 'platform' ? padsRes.data.data.sites : []
    store.pads = deliveryMode.value === 'local' ? padsRes.data.data.sites : []
    routeEnds.value = []
    store.contacts = contactsRes.data.data || []
    if (!store.isApproved) {
      showFailToast('请先完成单位人员身份登记并通过审核')
      router.replace('/medical/certification/status')
      return
    }
    const c = store.certification
    form.sender_name = c.real_name || ''
    form.sender_phone = c.phone || ''
    form.sender_org = c.org_name || ''
    let restored = loadMedicalDraft(userId)
    if (route.query.reorder) {
      try {
        const reorder = JSON.parse(sessionStorage.getItem('reorderData') || 'null')
        if (reorder) restored = draftFields(reorder)
        sessionStorage.removeItem('reorderData')
      } catch { /* 无有效再次下单数据 */ }
    }
    if (restored) {
      Object.assign(form, restored)
      let invalidPad = false
      if (deliveryMode.value === 'platform') {
        // 旧本地站点 ID 不冒充平台编号；草稿和再次下单都重新取航线。
        if (form.departure_pad_id || form.arrival_pad_id) invalidPad = true
        form.departure_pad_id = ''; form.arrival_pad_id = ''
        form.route_no = ''; form.direction = ''
        if (form.start_site_no && !platformSites.value.some(s => s.siteNo === form.start_site_no)) {
          form.start_site_no = ''; invalidPad = true
        }
        const oldEnd = form.end_site_no
        if (form.start_site_no) await loadRouteEnds()
        else form.end_site_no = ''
        if (oldEnd && oldEnd !== form.end_site_no) invalidPad = true
        if (disposed || sequence !== initializeSequence || !sameAccount()) return
      } else {
        if (form.start_site_no || form.end_site_no) invalidPad = true
        form.start_site_no = ''; form.end_site_no = ''; form.route_no = ''; form.direction = ''
        for (const key of ['departure_pad_id', 'arrival_pad_id']) {
          if (form[key] && !pads.value.some(p => p.id === form[key])) { form[key] = ''; invalidPad = true }
        }
        if (form.departure_pad_id && form.departure_pad_id === form.arrival_pad_id) { form.arrival_pad_id = ''; invalidPad = true }
      }
      if (!typeColumns.some(t => t.value === form.item_type)) form.item_type = ''
      if (!unitColumns.some(t => t.value === form.item_unit)) form.item_unit = ''
      if (!urgencyOptions.some(t => t.value === form.urgency)) form.urgency = 'normal'
      itemImages.value = form.item_images.map(url => ({ url, uploadedUrl: url, status: 'done' }))
      showToast(invalidPad ? '已恢复填写，部分站点已失效，请重新选择' : '已恢复上次填写')
    }
    receiverExpanded.value = !(form.receiver_name && form.receiver_phone && form.receiver_org)
    senderExpanded.value = !(form.sender_name && form.sender_phone && form.sender_org)
    draftReady = true
  } catch (e) {
    if (!disposed && sequence === initializeSequence && sameAccount()) loadError.value = e.response?.data?.message || '下单信息加载失败，请重试'
  } finally {
    if (sequence === initializeSequence) initializing.value = false
  }
}
function persistDraft() { if (draftReady && !submitted) saveMedicalDraft(userId, form) }
watch(form, persistDraft, { deep: true, flush: 'sync' })
watch(itemImages, files => {
  form.item_images = files.filter(f => f.status === 'done' && f.uploadedUrl).map(f => f.uploadedUrl)
}, { deep: true, flush: 'sync' })

watch(() => [departureId.value, arrivalId.value, form.route_no, form.direction, form.urgency, form.temp_requirements.join(',')], async () => {
  const sequence = ++estimateSequence
  estimate.value = null
  estimating.value = false
  if (!departureId.value || !arrivalId.value || !form.urgency ||
    (deliveryMode.value === 'platform' && (!form.route_no || !form.direction))) return
  estimating.value = true
  try {
    const params = deliveryMode.value === 'platform'
      ? { start_site_no: form.start_site_no, end_site_no: form.end_site_no, route_no: form.route_no, direction: form.direction }
      : { departure_pad_id: form.departure_pad_id, arrival_pad_id: form.arrival_pad_id }
    const res = await axios.get('/api/medical/orders/estimate', { params: { ...params, urgency: form.urgency, temp_requirements: form.temp_requirements.join(',') }, timeout: 15000 })
    if (!disposed && sequence === estimateSequence && res.data?.success) estimate.value = res.data.data
  } catch { /* 不把估算失败显示为送达承诺 */ }
  finally { if (sequence === estimateSequence) estimating.value = false }
})
function selectContact(target) { contactTarget.value = target; showContactPicker.value = true }
function onContactSelected(c) {
  const prefix = contactTarget.value
  form[prefix + '_name'] = c.name || ''
  form[prefix + '_phone'] = c.phone || ''
  form[prefix + '_org'] = c.org_name || ''
  if (prefix === 'sender') senderExpanded.value = !(c.name && c.phone && c.org_name)
  else { receiverExpanded.value = !(c.name && c.phone && c.org_name); receiverNotCertified.value = false }
  showContactPicker.value = false
}
function manageContacts() { persistDraft(); showContactPicker.value = false; router.push('/medical/contacts') }
function openPadSelect(target) {
  if (deliveryMode.value === 'platform' && target === 'arrival' && !form.start_site_no) { showToast('请先选择起送点'); return }
  padTarget.value = target; showPadPicker.value = true
}
function isDisabledPad(pad) { return pad.id === (padTarget.value === 'departure' ? arrivalId.value : departureId.value) }
function onPadSelected(pad) {
  if (submitting.value || isDisabledPad(pad) || !pickerPads.value.some(p => p.id === pad.id)) return
  const key = deliveryMode.value === 'platform'
    ? (padTarget.value === 'departure' ? 'start_site_no' : 'end_site_no')
    : (padTarget.value === 'departure' ? 'departure_pad_id' : 'arrival_pad_id')
  form[key] = pad.id
  showPadPicker.value = false
}

async function uploadFile(file) {
  file.status = 'uploading'
  file.message = '上传中…'
  photoError.value = ''
  try {
    const body = new FormData()
    body.append('file', file.file)
    const res = await axios.post('/api/upload', body, { timeout: 30000 })
    if (!res.data?.url) throw new Error('照片上传失败')
    if (disposed) return
    file.uploadedUrl = res.data.url
    file.status = 'done'
    file.message = ''
  } catch {
    file.status = 'failed'
    file.message = '上传失败'
    photoError.value = '照片上传失败，请重试或删除后重新添加'
  }
}
function onItemImageUpload(files) { return Promise.all((Array.isArray(files) ? files : [files]).map(uploadFile)) }
function retryUploads() { itemImages.value.filter(f => f.status === 'failed' && f.file).forEach(uploadFile) }
function manualSubmit() {
  if (submitting.value || uploading.value) return
  if (hasFailedUpload.value || !form.item_images.length) { photoError.value = '请上传1–3张照片，失败照片需重试或删除'; showFailToast(photoError.value); return }
  formRef.value?.submit()
}
async function onFailed({ errors = [] } = {}) {
  if (errors.some(e => String(e.name).startsWith('sender_'))) senderExpanded.value = true
  if (errors.some(e => String(e.name).startsWith('receiver_'))) receiverExpanded.value = true
  await nextTick()
  const first = errors[0]
  const section = String(first?.name).startsWith('sender_') ? senderSection.value : String(first?.name).startsWith('receiver_') ? receiverSection.value : null
  section?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  showFailToast(first?.message || '请检查并填写完整必填项')
}
async function onSubmit() {
  if (submitting.value || uploading.value) return
  if (hasFailedUpload.value || form.item_images.length < 1 || form.item_images.length > 3) { showFailToast('请上传1–3张有效物品照片'); return }
  if (!departurePad.value || !arrivalPad.value || departureId.value === arrivalId.value) { showFailToast('请重新选择有效且不同的起送点和目的地'); return }
  if (deliveryMode.value === 'platform' && (routesLoading.value || routesError.value || !selectedRoute.value ||
    form.route_no !== selectedRoute.value.routeNo || form.direction !== selectedRoute.value.direction)) { showFailToast('请先加载并选择可达目的地'); return }
  if (!sameAccount()) { showFailToast('登录账号已变化，请重新进入下单页面'); return }
  submitting.value = true
  receiverNotCertified.value = false
  try {
    const res = await store.createOrder({ ...form, item_images: [...form.item_images], temp_requirements: [...form.temp_requirements] })
    if (disposed || !sameAccount()) return
    if (!res?.success) throw new Error(res?.message || '下单失败')
    submitted = true
    clearMedicalDraft()
    showSuccessToast(res.message || '订单已提交')
    router.replace('/medical/orders')
  } catch (e) {
    if (disposed || !sameAccount()) return
    const msg = e.response?.data?.message || e.message || '下单失败'
    if (/收货人|收件人/.test(msg)) { receiverNotCertified.value = true; receiverExpanded.value = true }
    showFailToast(msg)
    if (deliveryMode.value === 'platform' && /航线|起送点|目的地/.test(msg)) {
      form.end_site_no = ''
      await loadRouteEnds()
    }
  } finally { submitting.value = false }
}
function updateKeyboardOffset() {
  const viewport = window.visualViewport
  keyboardOffset.value = viewport && viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0
}
onMounted(() => {
  initialize()
  window.addEventListener('pagehide', persistDraft)
  window.visualViewport?.addEventListener('resize', updateKeyboardOffset)
  window.visualViewport?.addEventListener('scroll', updateKeyboardOffset)
})
onBeforeUnmount(() => {
  persistDraft()
  disposed = true
  ++estimateSequence
  ++routesSequence
  ++initializeSequence
  window.removeEventListener('pagehide', persistDraft)
  window.visualViewport?.removeEventListener('resize', updateKeyboardOffset)
  window.visualViewport?.removeEventListener('scroll', updateKeyboardOffset)
})
</script>

<style scoped>
.order-create-page { min-height: 100vh; background: var(--background-color); padding-bottom: calc(128px + var(--keyboard-offset, 0px) + env(safe-area-inset-bottom)); max-width: var(--page-max-width); margin: 0 auto; color: var(--text-color); }
.order-create-page :deep(.van-nav-bar--fixed) { left: 50%; transform: translateX(-50%); width: 100%; max-width: var(--page-max-width); }
.order-create-page :deep(.van-nav-bar .van-icon) { color: var(--accent-color); }
.page-intro { padding: 14px 16px; font-size: 12px; color: var(--text-secondary); margin: 0; }
.form-card { margin: 0 12px 12px; padding: 16px; background: var(--bg-primary); border-radius: var(--card-radius); }
.card-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; gap: 8px; }
.card-heading h2 { margin: 0; font-size: 16px; font-weight: 600; }
.card-heading > span, .field-hint { font-size: 12px; color: var(--text-secondary); }
.form-card :deep(.van-field) { padding: 12px 0; background: transparent; }
.form-card :deep(.van-field__label) { width: 64px; color: var(--text-secondary); }
.route-row { display: flex; gap: 12px; align-items: flex-start; position: relative; }
.route-row:nth-of-type(2)::after { content: ''; position: absolute; left: 12px; top: 42px; bottom: -8px; border-left: 1px dashed var(--border-color); }
.route-dot { position: relative; z-index: 1; flex-shrink: 0; width: 24px; height: 24px; line-height: 24px; text-align: center; border-radius: 4px; margin-top: 12px; font-size: 12px; }
.departure { color: var(--accent-color); background: var(--accent-light); }.arrival { color: var(--text-secondary); background: var(--background-color); }
.route-field { flex: 1; min-width: 0; }.route-field :deep(.van-field__label) { width: 54px; }
.route-field :deep(.van-field__control) { font-weight: 500; color: var(--text-color); }
.pad-address { font-size: 12px; color: var(--text-secondary); margin: -4px 0 12px 66px; line-height: 1.5; overflow-wrap: anywhere; }
.route-note { border-top: 1px solid var(--border-color); margin: 8px 0 0; padding-top: 10px; color: var(--text-secondary); font-size: 12px; line-height: 1.6; }
.text-button { border: 0; background: transparent; color: var(--accent-color); font-size: 13px; padding: 8px 2px; min-height: 36px; cursor: pointer; }
.contact-summary { padding: 8px 0 2px; font-size: 14px; }.contact-summary strong { margin-right: 12px; font-weight: 500; }.contact-summary > span { color: var(--text-secondary); font-size: 13px; }.contact-summary p { margin: 8px 0 0; color: var(--text-secondary); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.contact-pick { display: flex; align-items: center; gap: 7px; background: transparent; border: 0; color: var(--accent-color); padding: 10px 0; width: 100%; font-size: 13px; margin: 4px 0; cursor: pointer; }
.quantity-row { display: flex; gap: 12px; }.quantity-row :deep(.van-field:first-child) { flex: 1.15; min-width: 0; }.quantity-row :deep(.van-field:last-child) { flex: 1; min-width: 0; }.quantity-row :deep(.van-field__label) { width: 36px; }
.option-section, .photo-section { padding: 14px 0; border-bottom: 1px solid var(--border-color); }.option-label { font-size: 14px; margin-bottom: 12px; }.option-label span { color: var(--text-secondary); font-size: 12px; margin-left: 6px; }
.pill-options { display: flex; flex-wrap: wrap; gap: 6px 18px; }.pill-options :deep(.van-checkbox) { margin: 0; padding: 6px 0; font-size: 13px; }
.upload-box { width: 76px; height: 76px; border: 1px dashed var(--border-color); background: var(--background-color); border-radius: 8px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px; color: var(--text-secondary); font-size: 12px; }
.photo-section :deep(.van-uploader__preview-image) { border-radius: 8px; }.field-hint { margin: 10px 0 0; line-height: 1.6; }.inline-error { color: var(--danger-color); font-size: 12px; line-height: 1.6; }
.urgency-options { display: flex; justify-content: space-between; gap: 8px; }.urgency-options :deep(.van-radio) { margin: 0; padding: 8px 0; font-size: 14px; }
.submit-section { position: fixed; bottom: 0; left: 50%; transform: translateX(-50%); box-sizing: border-box; width: 100%; max-width: var(--page-max-width); padding: 14px 16px calc(14px + env(safe-area-inset-bottom)); background: var(--bg-primary); border-top: 1px solid var(--border-color); display: flex; align-items: center; gap: 14px; z-index: 100; }
.estimate-summary { flex: 1; min-width: 0; line-height: 1.5; }.estimate-summary span, .estimate-summary small { display: block; color: var(--text-secondary); font-size: 10px; }.estimate-summary strong { display: block; font-size: 16px; margin: 4px 0; color: var(--text-color); white-space: nowrap; }.submit-button { flex: 0 0 126px; width: 126px; height: 48px; background: var(--accent-color); border-color: var(--accent-color); border-radius: 8px; font-size: 15px; }
.selection-list { max-height: 65vh; overflow-y: auto; padding-bottom: env(safe-area-inset-bottom); }.picker-tip { margin: 8px 16px; color: var(--text-secondary); font-size: 12px; }.picker-footer { padding: 16px; }.disabled-pad { opacity: .4; }.page-loading { text-align: center; padding: 40px 16px; color: var(--text-secondary); }
@media (max-width: 360px) { .form-card { padding: 14px 12px; }.pill-options { gap: 6px 12px; }.estimate-summary strong { font-size: 15px; }.submit-section { padding-left: 12px; padding-right: 12px; gap: 8px; } }
</style>
