import axios from '@/utils/http'
import { showFailToast, showLoadingToast, closeToast } from 'vant'

/**
 * 导出服务申请为 Excel
 * 导出接口需要登录态，不能用 window.open 直接打开（不会携带 Authorization 头），改为带鉴权下载后保存
 */
export async function exportApplications(params = {}) {
  const query = {}
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '' || value === 'all') return
    query[key] = value instanceof Date ? value.toISOString() : value
  })

  showLoadingToast({ message: '导出中...', forbidClick: true, duration: 0 })
  try {
    const res = await axios.get('/api/export', { params: query, responseType: 'blob' })
    const url = window.URL.createObjectURL(new Blob([res.data]))
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', `export_${Date.now()}.xlsx`)
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.URL.revokeObjectURL(url)
    closeToast()
  } catch (error) {
    closeToast()
    console.error('[export] 导出失败', error)
    showFailToast(error?.response?.status === 403 ? '无导出权限' : '导出失败')
  }
}
