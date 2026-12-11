// 会话内草稿按账号隔离；只保留表单白名单和已上传图片地址。
export const DRAFT_KEY = 'medicalOrderDraft'
export const DRAFT_TTL = 30 * 60 * 1000
const textKeys = ['sender_name', 'sender_phone', 'sender_org', 'receiver_name', 'receiver_phone', 'receiver_org', 'departure_pad_id', 'arrival_pad_id', 'start_site_no', 'end_site_no', 'item_type', 'item_unit', 'item_description', 'urgency']
export function draftFields(form = {}) {
  const data = {}
  for (const key of textKeys) if (typeof form[key] === 'string') data[key] = form[key].slice(0, 2000)
  if (typeof form.item_quantity === 'string' || typeof form.item_quantity === 'number') data.item_quantity = String(form.item_quantity).slice(0, 3)
  data.temp_requirements = (Array.isArray(form.temp_requirements) ? form.temp_requirements : []).filter(v => ['normal', 'refrigerated', 'frozen', 'lightproof'].includes(v))
  data.item_images = (Array.isArray(form.item_images) ? form.item_images : []).filter(v => typeof v === 'string' && /^\/(?!\/)(?:api\/)?uploads\//.test(v)).slice(0, 3)
  return data
}
function session() { try { return globalThis.sessionStorage } catch { return null } }
export function clearMedicalDraft(storage = session()) {
  try { storage?.removeItem(DRAFT_KEY); storage?.removeItem('reorderData') } catch { /* 存储禁用 */ }
}
export function saveMedicalDraft(userId, form, storage = session(), now = Date.now()) {
  if (!userId) return
  try { storage?.setItem(DRAFT_KEY, JSON.stringify({ userId: String(userId), savedAt: now, data: draftFields(form) })) } catch { /* 草稿失败不影响下单 */ }
}
export function loadMedicalDraft(userId, storage = session(), now = Date.now()) {
  try {
    const draft = JSON.parse(storage?.getItem(DRAFT_KEY) || 'null')
    if (!draft) return null
    if (!userId || draft.userId !== String(userId) || !Number.isFinite(draft.savedAt) || draft.savedAt > now || now - draft.savedAt >= DRAFT_TTL) {
      clearMedicalDraft(storage)
      return null
    }
    return draftFields(draft.data)
  } catch { clearMedicalDraft(storage); return null }
}
