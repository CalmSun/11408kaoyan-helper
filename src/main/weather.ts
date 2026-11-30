/**
 * 天气服务模块
 *
 * 从 main.ts 拆出（P3 重构）：中国天气网代理与 GBK/UTF-8 解码。
 * 对 main.ts 全局状态零依赖。
 */

import { ipcMain, net } from "electron"
import * as http from "http"

// ── 国内天气服务（v2.8.0：中国天气网数据源，主进程代理避免跨域） ──

const gbkDecoder = new TextDecoder('gbk')

/**
 * 解码天气接口响应（v2.8.1 修复乱码）：
 * 中国天气网不同节点返回编码不一致（部分 GBK、部分 UTF-8），
 * 优先按响应头 charset 声明解码；未声明时先尝试严格 UTF-8，失败回退 GBK。
 */
async function decodeWeatherResponse(res: Response): Promise<string> {
  const buf = await res.arrayBuffer()
  const contentType = res.headers.get('content-type') || ''
  if (/charset\s*=\s*(utf-?8)/i.test(contentType)) {
    return new TextDecoder('utf-8').decode(buf)
  }
  if (/charset\s*=\s*(gbk|gb2312|gb18030)/i.test(contentType)) {
    return gbkDecoder.decode(buf)
  }
  try {
    const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    // 少数 GBK 页面恰好能通过 UTF-8 校验：若页面内声明了 gb 系编码则仍按 GBK 解码
    if (/charset\s*=\s*["']?(gbk|gb2312|gb18030)/i.test(utf8Text)) {
      return gbkDecoder.decode(buf)
    }
    return utf8Text
  } catch {
    return gbkDecoder.decode(buf)
  }
}

/** 实时天气：合并实况接口（sk_2d）与今日预报接口（weather_index） */
ipcMain.handle('weather:current', async (_e, cityId: string) => {
  try {
    const id = /^\d{5,12}$/.test(String(cityId || '')) ? cityId : '101010100'
    const ts = Date.now()
    const headers = { Referer: 'http://www.weather.com.cn/' }
    const [skRes, fcRes] = await Promise.all([
      net.fetch(`http://d1.weather.com.cn/sk_2d/${id}.html?_=${ts}`, { headers }),
      net.fetch(`http://d1.weather.com.cn/weather_index/${id}.html?_=${ts}`, { headers }).catch(() => null)
    ])
    if (!skRes.ok) return { success: false, message: `http ${skRes.status}` }
    const skText = await decodeWeatherResponse(skRes)
    const skMatch = skText.match(/var\s+dataSK\s*=\s*(\{[\s\S]*\})/)
    if (!skMatch) return { success: false, message: '解析失败' }
    const data = JSON.parse(skMatch[1]) as Record<string, string>

    // 合并今日最高/最低气温与预报天气（预报接口失败不影响实况）
    if (fcRes && fcRes.ok) {
      try {
        const fcText = await decodeWeatherResponse(fcRes)
        const fcMatch = fcText.match(/var\s+cityDZ\s*=\s*(\{[\s\S]*?\});/)
        if (fcMatch) {
          const fc = JSON.parse(fcMatch[1]) as { weatherinfo?: Record<string, string> }
          const info = fc.weatherinfo || {}
          if (info.temp) data.tempMax = info.temp
          if (info.tempn) data.tempMin = info.tempn
        }
      } catch {
        // 预报解析失败忽略
      }
    }
    return { success: true, data }
  } catch (err) {
    return { success: false, message: String((err as Error)?.message || err) }
  }
})

/** 城市搜索：toy1.weather.com.cn 检索接口 */
ipcMain.handle('weather:search', async (_e, name: string) => {
  try {
    const q = encodeURIComponent(String(name || '').trim())
    if (!q) return { success: false, results: [] }
    const res = await net.fetch(`http://toy1.weather.com.cn/search?cityname=${q}&_=${Date.now()}`, {
      headers: { Referer: 'http://www.weather.com.cn/' }
    })
    if (!res.ok) return { success: false, results: [] }
    const text = await decodeWeatherResponse(res)
    const m = text.match(/\[[\s\S]*\]/)
    if (!m) return { success: true, results: [] }
    const arr = JSON.parse(m[0]) as { ref?: string }[]
    const results = arr
      .map(item => (item.ref || '').split('~'))
      .filter(p => p.length >= 9 && /^\d+$/.test(p[0]))
      .slice(0, 10)
      .map(p => ({ id: p[0], name: p[2], province: p[8] }))
    return { success: true, results }
  } catch (err) {
    return { success: false, results: [], message: String((err as Error)?.message || err) }
  }
})
