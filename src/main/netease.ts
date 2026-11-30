/**
 * 网易云音乐 API 模块
 *
 * 从 main.ts 拆出（P3 重构）：加密、请求代理、Cookie 管理、云盘上传下载。
 * 对 main.ts 全局状态零依赖，独立可测。
 */

import { app, ipcMain, dialog, net } from "electron"
import * as path from "path"
import * as fs from "fs"
import * as crypto from "crypto"
import * as http from "http"

// ── v3.1.3：网易云音乐 API 重构（参考 NeteaseCloudMusicApi Enhanced 官方实现）──


const NETEASE_PRESET_KEY = Buffer.from('0CoJUm6Qyw8W8jud', 'utf8')
const NETEASE_IV = Buffer.from('0102030405060708', 'utf8')
const NETEASE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB
-----END PUBLIC KEY-----`
// base62 字符集（与官方一致）
const NETEASE_BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
// 常见中国 IP 段（官方推荐 116.25.146.177），用于 X-Real-IP / X-Forwarded-For 伪装避免 460 cheating
const CN_IPS = ['116.25.146.177', '183.232.231.172', '112.65.208.134', '120.196.165.24', '180.101.49.11']

// v2.9.2：网易云 Cookie 持久化路径
const NETEASE_COOKIE_PATH = path.join(app.getPath('userData'), 'netease-cookies.json')
// 内存 Cookie 存储
const neteaseCookies = new Map<string, string>()

/** v3.1.3：生成随机十六进制字符串 */
function randomHex(bytes: number): string {
  return crypto.randomBytes(bytes).toString('hex')
}

/** v3.1.3：生成设备 ID（与官方 WNMCID 格式一致） */
function generateDeviceId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz'
  let randomString = ''
  for (let i = 0; i < 6; i++) {
    randomString += chars.charAt(Math.floor(Math.random() * chars.length))
  }
  return `${randomString}.${Date.now().toString()}.01.0`
}

// 预生成设备 ID（只生成一次）
const NETEASE_DEVICE_ID = generateDeviceId()

/** 从磁盘加载网易云 Cookie */
function loadNeteaseCookies(): void {
  try {
    if (fs.existsSync(NETEASE_COOKIE_PATH)) {
      const data = JSON.parse(fs.readFileSync(NETEASE_COOKIE_PATH, 'utf-8')) as Record<string, string>
      for (const [k, v] of Object.entries(data)) {
        neteaseCookies.set(k, v)
      }
    }
  } catch { /* ignore */ }
}

/** 保存网易云 Cookie 到磁盘 */
function saveNeteaseCookies(): void {
  try {
    const obj: Record<string, string> = {}
    neteaseCookies.forEach((v, k) => { obj[k] = v })
    fs.writeFileSync(NETEASE_COOKIE_PATH, JSON.stringify(obj, null, 2), 'utf-8')
  } catch { /* ignore */ }
}

/** 解析 Set-Cookie 头并存储 */
function parseSetCookies(setCookie: string | string[] | null): void {
  if (!setCookie) return
  const cookies = Array.isArray(setCookie) ? setCookie : [setCookie]
  for (const cookie of cookies) {
    const kv = cookie.split(';')[0].trim()
    const eq = kv.indexOf('=')
    if (eq > 0) {
      const key = kv.slice(0, eq).trim()
      const val = kv.slice(eq + 1).trim()
      if (key && val) neteaseCookies.set(key, val)
    }
  }
  saveNeteaseCookies()
}

/**
 * v3.1.3：构建完整 Cookie 头（参考官方 processCookieObject）
 * 关键：必须包含 _ntes_nuid, NMTID, WNMCID, WEVNSM, __remember_me, deviceId, osver 等
 * 缺少这些 cookie 会触发 -460 风控
 */
function buildCookieHeader(uri = ''): string {
  // 确保基础匿名 cookie 存在
  if (!neteaseCookies.has('_ntes_nuid')) {
    neteaseCookies.set('_ntes_nuid', randomHex(16))
  }
  if (!neteaseCookies.has('_ntes_nnid')) {
    const nuid = neteaseCookies.get('_ntes_nuid') || randomHex(16)
    neteaseCookies.set('_ntes_nnid', `${nuid},${Date.now().toString()}`)
  }
  if (!neteaseCookies.has('WNMCID')) {
    neteaseCookies.set('WNMCID', NETEASE_DEVICE_ID)
  }
  if (!neteaseCookies.has('WEVNSM')) {
    neteaseCookies.set('WEVNSM', '1.0.0')
  }
  if (!neteaseCookies.has('__remember_me')) {
    neteaseCookies.set('__remember_me', 'true')
  }
  if (!neteaseCookies.has('ntes_kaola_ad')) {
    neteaseCookies.set('ntes_kaola_ad', '1')
  }
  // 设备和系统信息（PC 客户端）
  if (!neteaseCookies.has('os')) neteaseCookies.set('os', 'pc')
  if (!neteaseCookies.has('appver')) neteaseCookies.set('appver', '3.1.17.204416')
  if (!neteaseCookies.has('osver')) neteaseCookies.set('osver', 'Microsoft-Windows-10-Professional-build-19045-64bit')
  if (!neteaseCookies.has('channel')) neteaseCookies.set('channel', 'netease')
  if (!neteaseCookies.has('deviceId')) neteaseCookies.set('deviceId', NETEASE_DEVICE_ID)
  // 非登录接口添加 NMTID（匿名访客 ID，每次请求随机生成）
  const isLogin = uri.includes('login')
  if (!isLogin) {
    neteaseCookies.set('NMTID', randomHex(8))
  }

  const parts: string[] = []
  neteaseCookies.forEach((v, k) => parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`))
  return parts.join('; ')
}

/** 随机中国 IP 用于 X-Real-IP / X-Forwarded-For 伪装 */
function randomCNIP(): string {
  return CN_IPS[Math.floor(Math.random() * CN_IPS.length)]
}

loadNeteaseCookies()

function neteaseAesEncrypt(text: string, key: Buffer): string {
  const cipher = crypto.createCipheriv('aes-128-cbc', key, NETEASE_IV)
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('base64')
}

function neteaseRsaEncrypt(text: string): string {
  const reversed = text.split('').reverse().join('')
  const buf = Buffer.alloc(128, 0)
  const textBuf = Buffer.from(reversed, 'utf8')
  textBuf.copy(buf, 128 - textBuf.length)
  return crypto.publicEncrypt({ key: NETEASE_PUBLIC_KEY, padding: crypto.constants.RSA_NO_PADDING }, buf).toString('hex')
}

/** 生成 16 位 base62 随机密钥 */
function generateSecretKey(): string {
  let key = ''
  for (let i = 0; i < 16; i++) {
    key += NETEASE_BASE62[Math.floor(Math.random() * NETEASE_BASE62.length)]
  }
  return key
}

function neteaseWeapi(data: Record<string, unknown>): { params: string; encSecKey: string } {
  const text = JSON.stringify(data)
  const secretKey = generateSecretKey()
  const params = neteaseAesEncrypt(neteaseAesEncrypt(text, NETEASE_PRESET_KEY), Buffer.from(secretKey, 'utf8'))
  const encSecKey = neteaseRsaEncrypt(secretKey)
  return { params, encSecKey }
}

// v3.1.3：eapi 加密（客户端 API，风控更松）
const EAPI_KEY = Buffer.from('e82ckenh8dichen8', 'utf8')
const EAPI_SALT = '36cd479b6b5'

/** v3.1.3：eapi AES-128-ECB 加密，输出 hex */
function eapiAesEncrypt(text: string): string {
  const cipher = crypto.createCipheriv('aes-128-ecb', EAPI_KEY, null)
  cipher.setAutoPadding(true)
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('hex')
}

/**
 * v3.1.3：eapi 加密（参考官方 NeteaseCloudMusicApi Enhanced）
 * 流程：MD5(nobody+url+use+text+md5forencrypt) → 拼接 url-salt-text-salt-digest → AES-128-ECB
 */
function neteaseEapi(url: string, data: Record<string, unknown>): { params: string } {
  const text = JSON.stringify(data)
  const message = `nobody${url}use${text}md5forencrypt`
  const digest = crypto.createHash('md5').update(message, 'utf8').digest('hex')
  const raw = `${url}-${EAPI_SALT}-${text}-${EAPI_SALT}-${digest}`
  return { params: eapiAesEncrypt(raw) }
}

/** v3.1.3：生成 requestId（与官方一致：时间戳_4位随机数） */
function generateRequestId(): string {
  return `${Date.now()}_${Math.floor(Math.random() * 10000).toString().padStart(4, '0')}`
}

/**
 * v3.1.3：eapi 请求（模拟网易云移动端客户端，风控更松）
 * 关键：Cookie 只包含客户端头信息，User-Agent 使用移动端客户端 UA
 */
async function neteaseEapiRequest(path: string, data: Record<string, unknown>): Promise<unknown> {
  const csrf = neteaseCookies.get('__csrf') || ''
  const musicU = neteaseCookies.get('MUSIC_U') || ''
  const musicA = neteaseCookies.get('MUSIC_A') || ''
  // eapi 客户端头信息（放入 Cookie）
  const clientHeader: Record<string, string> = {
    osver: neteaseCookies.get('osver') || 'Microsoft-Windows-10-Professional-build-19045-64bit',
    deviceId: neteaseCookies.get('deviceId') || NETEASE_DEVICE_ID,
    os: neteaseCookies.get('os') || 'pc',
    appver: neteaseCookies.get('appver') || '3.1.17.204416',
    versioncode: '140',
    mobilename: '',
    buildver: Date.now().toString().substring(0, 10),
    resolution: '1920x1080',
    __csrf: csrf,
    channel: neteaseCookies.get('channel') || 'netease',
    requestId: generateRequestId(),
  }
  if (musicU) clientHeader['MUSIC_U'] = musicU
  if (musicA) clientHeader['MUSIC_A'] = musicA
  const cookieStr = Object.entries(clientHeader)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('; ')

  // eapi 数据中需要包含 header
  const eapiData = { ...data, header: clientHeader }
  const { params } = neteaseEapi(`/api${path}`, eapiData)
  const body = new URLSearchParams({ params })
  const url = `https://music.163.com/eapi${path}`
  const ip = randomCNIP()

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Referer': 'https://music.163.com/',
      'Origin': 'https://music.163.com',
      'Accept': '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      // eapi 使用移动端客户端 UA
      'User-Agent': 'NeteaseMusic/9.1.65.240927161425(9001065);Dalvik/2.1.0 (Linux; U; Android 14; 23013RK75C Build/UKQ1.230804.001)',
      'X-Real-IP': ip,
      'X-Forwarded-For': ip,
      'Cookie': cookieStr
    },
    body: body.toString()
  })
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : res.headers.get('set-cookie')
  parseSetCookies(setCookie as string | string[] | null)
  if (!res.ok) {
    throw new Error(`NetEase eapi ${path} HTTP ${res.status}`)
  }
  const json = await res.json() as { code?: number; message?: string }
  // v3.2.4：eapi 若返回无 code 字段或非 200（如喜欢接口 /radio/like 的某些响应），必须抛错，
  // 才能让 neteaseSmartRequest 降级到 weapi（ncm-api-rs 参考实现即用 weapi 处理喜欢）。
  if (json.code !== 200) {
    throw new Error(`NetEase eapi ${path} code=${json.code ?? 'unknown'}${json.message ? ': ' + json.message : ''}`)
  }
  return json
}

/**
 * v3.1.3：智能请求——优先 eapi（客户端，风控松），失败降级 weapi（网页版）
 */
/** 云盘上传/下载段在 main.ts 中复用，导出供其调用 */
export async function neteaseSmartRequest(path: string, data: Record<string, unknown>): Promise<unknown> {
  try {
    return await neteaseEapiRequest(path, data)
  } catch (eapiErr) {
    // eapi 失败时降级到 weapi
    try {
      return await neteaseRequest(path, data)
    } catch {
      // 两个都失败，抛出 eapi 的错误（更可能是风控问题）
      throw eapiErr
    }
  }
}

/**
 * v3.1.3：通用 weapi 请求（参考官方实现）
 * 关键改进：
 * 1. 同时设置 X-Real-IP 和 X-Forwarded-For
 * 2. 完整的浏览器请求头（Accept, Accept-Language 等）
 * 3. Edge 浏览器 User-Agent
 * 4. 完整 cookie（含 _ntes_nuid, NMTID, WNMCID 等）
 */
async function neteaseRequest(path: string, data: Record<string, unknown>): Promise<unknown> {
  const csrf = neteaseCookies.get('__csrf') || ''
  const { params, encSecKey } = neteaseWeapi({ ...data, csrf_token: csrf })
  const body = new URLSearchParams({ params, encSecKey })
  const url = csrf
    ? `https://music.163.com/weapi${path}?csrf_token=${csrf}`
    : `https://music.163.com/weapi${path}`
  const ip = randomCNIP()
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Referer': 'https://music.163.com/',
    'Origin': 'https://music.163.com',
    'Accept': '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0',
    'X-Real-IP': ip,
    'X-Forwarded-For': ip,
    'Cookie': buildCookieHeader(path)
  }
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: body.toString()
  })
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : res.headers.get('set-cookie')
  parseSetCookies(setCookie as string | string[] | null)
  if (!res.ok) {
    throw new Error(`NetEase API ${path} HTTP ${res.status}`)
  }
  const json = await res.json() as { code?: number; message?: string }
  // v3.2.4：与 eapi 一致——无 code 或非 200 视为失败抛错，避免静默返回错误响应
  if (json.code !== 200) {
    throw new Error(`NetEase API ${path} code=${json.code ?? 'unknown'}${json.message ? ': ' + json.message : ''}`)
  }
  return json
}

/** v3.1.3：普通 API 请求（不加密，用于二维码登录等接口） */
async function neteasePlainRequest(path: string, data: Record<string, unknown>): Promise<unknown> {
  const body = new URLSearchParams(data as Record<string, string>)
  const ip = randomCNIP()
  const res = await fetch(`https://music.163.com/api${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Referer': 'https://music.163.com/',
      'Origin': 'https://music.163.com',
      'Accept': '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0',
      'X-Real-IP': ip,
      'X-Forwarded-For': ip,
      'Cookie': buildCookieHeader(path)
    },
    body: body.toString()
  })
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : res.headers.get('set-cookie')
  parseSetCookies(setCookie as string | string[] | null)
  if (!res.ok) {
    throw new Error(`NetEase API ${path} HTTP ${res.status}`)
  }
  return res.json()
}

/** v3.1.3：网易云 GET 请求辅助 */
async function neteaseGetRequest(path: string, query: Record<string, string> = {}): Promise<unknown> {
  const params = new URLSearchParams({ ...query, timestamp: Date.now().toString() })
  const ip = randomCNIP()
  const res = await fetch(`https://music.163.com/api${path}?${params.toString()}`, {
    method: 'GET',
    headers: {
      'Referer': 'https://music.163.com/',
      'Origin': 'https://music.163.com',
      'Accept': '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0',
      'X-Real-IP': ip,
      'X-Forwarded-For': ip,
      'Cookie': buildCookieHeader(path)
    }
  })
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : res.headers.get('set-cookie')
  parseSetCookies(setCookie as string | string[] | null)
  if (!res.ok) throw new Error(`NetEase GET ${path} HTTP ${res.status}`)
  return res.json()
}

ipcMain.handle('netease:search', async (_e, keyword: string, limit = 30, offset = 0) => {
  try {
    const data = await neteaseSmartRequest('/cloudsearch/get/web', {
      s: keyword,
      type: 1,
      limit,
      offset,
      total: true
    }) as { result?: { songs?: Array<{ id: number; name: string; ar?: Array<{ name: string }>; al?: { name: string; picUrl?: string } }>; songCount?: number } }
    const songs = (data.result?.songs || []).map(s => ({
      id: s.id,
      name: s.name,
      artist: (s.ar || []).map(a => a.name).join(' / '),
      album: s.al?.name || '',
      cover: s.al?.picUrl || ''
    }))
    return { success: true, songs, total: data.result?.songCount || 0 }
  } catch (err) {
    return { success: false, songs: [], total: 0, message: String(err) }
  }
})

ipcMain.handle('netease:song-url', async (_e, ids: number[], level?: string) => {
  try {
    // v3.3.3：支持音质等级选择（standard/higher/exhigh/lossless/hires）
    const qualityLevel = level || 'exhigh'
    // v3.1.2：优先使用新版 /song/url/v1 接口，失败时降级到旧版
    let data: { data?: Array<{ id: number; url: string | null; br?: number }> }
    try {
      data = await neteaseSmartRequest('/song/url/v1', {
        id: ids.join(','),
        level: qualityLevel
      }) as { data?: Array<{ id: number; url: string | null; br?: number }> }
      // 如果 v1 返回空 url，降级到旧版
      if (!data.data || data.data.every(d => !d.url)) {
        throw new Error('v1 returned empty urls')
      }
    } catch {
      // v3.3.3：降级时根据音质等级映射 br 值
      const brMap: Record<string, number> = {
        standard: 128000, higher: 192000, exhigh: 320000,
        lossless: 999000, hires: 999000
      }
      data = await neteaseSmartRequest('/song/enhance/player/url', {
        ids,
        br: brMap[qualityLevel] || 320000
      }) as { data?: Array<{ id: number; url: string | null; br?: number }> }
    }
    const urls = (data.data || []).map(d => ({ id: d.id, url: d.url, br: d.br || 0 }))
    return { success: true, urls }
  } catch (err) {
    return { success: false, urls: [], message: String(err) }
  }
})

ipcMain.handle('netease:lyric', async (_e, id: number) => {
  try {
    // v3.6.8：lv/kv/tv 取普通歌词与翻译，yv/ytv 取逐字歌词（yrc）与其翻译
    const data = await neteaseSmartRequest('/song/lyric', {
      id,
      lv: -1,
      kv: -1,
      tv: -1,
      yv: -1,
      ytv: -1
    }) as {
      lrc?: { lyric?: string }
      tlyric?: { lyric?: string }
      yrc?: { lyric?: string }
      ytlrc?: { lyric?: string }
      yromalrc?: { lyric?: string }
    }
    return {
      success: true,
      lyric: data.lrc?.lyric || '',
      tlyric: data.tlyric?.lyric || '',
      yrc: data.yrc?.lyric || '',
      ytlrc: data.ytlrc?.lyric || ''
    }
  } catch (err) {
    return { success: false, lyric: '', tlyric: '', message: String(err) }
  }
})

// ── v2.9.2：二维码登录 ──

/** v3.0.0：获取二维码登录 key（新版 /api/login/qr/key）
 *  v3.2.0：修复二维码不显示问题
 *  - 同时尝试 /api/login/qrcode/unikey 与 /api/login/qr/key
 *  - 兼容 qrimg 字段缺少 data URI 前缀的情况
 *  - qrimg 为空时使用 qrurl 通过在线服务生成二维码
 */
ipcMain.handle('netease:qr-key', async () => {
  try {
    // 真实接口：/api/login/qrcode/unikey，返回 { code, unikey }（unikey 在顶层）
    // v3.2.1：修复二维码不显示——原实现读取 data.data?.unikey（响应实际在顶层），且调用了不存在的 /login/qr/create
    let key = ''
    // 兼容 GET/POST 与将 unikey 包裹在 data 下的节点
    try {
      const data1 = await neteaseGetRequest('/login/qrcode/unikey') as { unikey?: string; code?: number; data?: { unikey?: string } }
      key = data1.unikey || data1.data?.unikey || ''
    } catch { /* fallthrough */ }
    if (!key) {
      // GET 未取到时尝试 POST（部分节点要求 POST 且需传 type=3）
      try {
        const data1b = await neteasePlainRequest('/login/qrcode/unikey', { type: 3 }) as { unikey?: string; data?: { unikey?: string } }
        key = data1b.unikey || data1b.data?.unikey || ''
      } catch { /* fallthrough */ }
    }
    if (!key) return { success: false, key: '', qrimg: '', message: '获取二维码 key 失败' }
    // v3.2.1：网易云音乐不返回二维码图片 base64，需自行生成
    // qrurl 由 unikey 本地构造（对齐 ncm-api-rs login_qr_create 实现）
    const qrurl = `https://music.163.com/login?codekey=${key}`
    // 通过在线二维码生成服务生成图片（应用本身已可访问外网加载封面等资源）
    const qrimg = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(qrurl)}`
    return { success: true, key, qrimg, qrurl }
  } catch (err) {
    return { success: false, key: '', qrimg: '', message: String(err) }
  }
})

/** v3.0.0：检查二维码登录状态
 *  v3.2.1：修复——真实接口为 /api/login/qrcode/client/login（原 /login/qr/check 不存在）
 *  801=等待扫码, 802=扫码待确认, 803=登录成功, 800=过期
 *  登录成功时 cookie 主要通过 Set-Cookie 响应头返回（请求辅助函数已自动入库） */
ipcMain.handle('netease:qr-check', async (_e, key: string) => {
  const tryParse = (data: { code?: number; message?: string; cookie?: string }) => {
    const code = data?.code || 0
    if (code === 803) {
      // 兼容响应体中携带 cookie 字符串的情况
      if (data?.cookie) {
        String(data.cookie).split(';').forEach(pair => {
          const [k, ...v] = pair.trim().split('=')
          if (k && v.length) neteaseCookies.set(k, v.join('='))
        })
      }
      // Set-Cookie 响应头已被 neteaseGetRequest/neteasePlainRequest 解析入库，这里持久化
      saveNeteaseCookies()
    }
    return { success: true, code, message: data?.message || '', cookie: data?.cookie || '' }
  }
  // 真实接口：/api/login/qrcode/client/login，兼容 GET/POST
  try {
    const data = await neteaseGetRequest('/login/qrcode/client/login', { key, type: '3' }) as { code?: number; message?: string; cookie?: string }
    return tryParse(data)
  } catch {
    try {
      const data = await neteasePlainRequest('/login/qrcode/client/login', { key, type: 3 }) as { code?: number; message?: string; cookie?: string }
      return tryParse(data)
    } catch (err) {
      return { success: false, code: 0, message: String(err), cookie: '' }
    }
  }
})

/** 获取当前登录状态 / 用户信息 */
ipcMain.handle('netease:login-status', async () => {
  try {
    const data = await neteaseSmartRequest('/w/nuser/account/get', {}) as {
      code?: number
      profile?: { userId?: number; nickname?: string; avatarUrl?: string; signature?: string; level?: number }
      account?: { id?: number; userName?: string }
    }
    if (data.code === 200 && data.profile) {
      return {
        success: true,
        loggedIn: true,
        user: {
          id: data.profile.userId || 0,
          nickname: data.profile.nickname || '',
          avatar: data.profile.avatarUrl || '',
          signature: data.profile.signature || '',
          level: data.profile.level || 0
        }
      }
    }
    return { success: true, loggedIn: false, user: null }
  } catch (err) {
    return { success: false, loggedIn: false, user: null, message: String(err) }
  }
})

/** 退出登录 */
ipcMain.handle('netease:logout', async () => {
  try {
    await neteaseSmartRequest('/logout', {})
  } catch { /* ignore */ }
  neteaseCookies.clear()
  saveNeteaseCookies()
  return { success: true }
})

/** v3.1.0：通过 Cookie 字符串登录（用户从浏览器复制 Cookie 粘贴） */
ipcMain.handle('netease:set-cookie', async (_e, cookieStr: string) => {
  try {
    if (!cookieStr || typeof cookieStr !== 'string') {
      return { success: false, message: 'Cookie 不能为空' }
    }
    // 解析 Cookie 字符串：key1=value1; key2=value2; ...
    cookieStr.split(';').forEach(pair => {
      const idx = pair.indexOf('=')
      if (idx > 0) {
        const k = pair.substring(0, idx).trim()
        const v = pair.substring(idx + 1).trim()
        if (k && v) neteaseCookies.set(k, v)
      }
    })
    saveNeteaseCookies()
    // 验证登录状态
    const data = await neteaseSmartRequest('/w/nuser/account/get', {}) as {
      code?: number
      profile?: { userId?: number; nickname?: string; avatarUrl?: string }
    }
    if (data.code === 200 && data.profile) {
      return {
        success: true,
        loggedIn: true,
        user: {
          id: data.profile.userId || 0,
          nickname: data.profile.nickname || '',
          avatar: data.profile.avatarUrl || ''
        }
      }
    }
    return { success: true, loggedIn: false, user: null, message: 'Cookie 已保存但登录验证失败，请检查 Cookie 是否有效' }
  } catch (err) {
    return { success: false, message: String(err) }
  }
})

// ── v3.1.9：手机号登录 ──

ipcMain.handle('netease:login-phone', async (_e, phone: string, password: string, countrycode = '86') => {
  try {
    if (!phone || !password) {
      return { success: false, message: '手机号和密码不能为空' }
    }
    const md5Password = crypto.createHash('md5').update(password, 'utf8').digest('hex')
    const data = await neteasePlainRequest('/w/login/cellphone', {
      type: '1',
      https: 'true',
      phone,
      countrycode,
      remember: 'true',
      password: md5Password
    }) as { code?: number; msg?: string; message?: string; profile?: { userId?: number; nickname?: string; avatarUrl?: string } }

    if (data.code === 200 && data.profile) {
      // 验证登录状态
      const accountData = await neteaseSmartRequest('/w/nuser/account/get', {}) as {
        code?: number
        profile?: { userId?: number; nickname?: string; avatarUrl?: string; signature?: string; level?: number }
      }
      if (accountData.code === 200 && accountData.profile) {
        return {
          success: true,
          loggedIn: true,
          user: {
            id: accountData.profile.userId || data.profile.userId || 0,
            nickname: accountData.profile.nickname || data.profile.nickname || '',
            avatar: accountData.profile.avatarUrl || data.profile.avatarUrl || ''
          }
        }
      }
      return {
        success: true,
        loggedIn: true,
        user: {
          id: data.profile.userId || 0,
          nickname: data.profile.nickname || '',
          avatar: data.profile.avatarUrl || ''
        }
      }
    }
    return { success: false, message: data.msg || data.message || `登录失败 (code=${data.code})` }
  } catch (err) {
    return { success: false, message: String(err) }
  }
})

// ── v2.9.2：用户歌单 ──

/** 获取用户歌单列表 */
ipcMain.handle('netease:user-playlist', async (_e, uid: number, limit = 30, offset = 0) => {
  try {
    const data = await neteaseSmartRequest('/user/playlist', {
      uid,
      limit,
      offset,
      includeVideo: true
    }) as {
      playlist?: Array<{
        id: number; name: string; coverImgUrl?: string; playCount?: number
        trackCount?: number; creator?: { nickname?: string }
      }>
      code?: number
    }
    const playlists = (data.playlist || []).map(p => ({
      id: p.id,
      name: p.name,
      cover: p.coverImgUrl || '',
      playCount: p.playCount || 0,
      trackCount: p.trackCount || 0,
      creator: p.creator?.nickname || ''
    }))
    return { success: true, playlists }
  } catch (err) {
    return { success: false, playlists: [], message: String(err) }
  }
})

/** 获取歌单详情（含歌曲列表） */
ipcMain.handle('netease:playlist-detail', async (_e, id: number) => {
  try {
    const data = await neteaseSmartRequest('/v6/playlist/detail', {
      id,
      n: 100000,
      s: 8
    }) as {
      playlist?: {
        id: number; name: string; coverImgUrl?: string; playCount?: number
        trackCount?: number; description?: string
        tracks?: Array<{
          id: number; name: string; ar?: Array<{ name: string }>
          al?: { name: string; picUrl?: string }; dt?: number
        }>
      }
      code?: number
    }
    const pl = data.playlist
    if (!pl) return { success: false, playlist: null, tracks: [], message: '歌单不存在' }

    const mapTrack = (t: any) => ({
      id: t.id,
      name: t.name,
      artist: (t.ar || []).map((a: any) => a.name).join(' / '),
      album: t.al?.name || '',
      cover: t.al?.picUrl || '',
      duration: t.dt || 0
    })
    // 兜底：/v6/playlist/detail 返回的 tracks（前约1000首），保证即使全量接口失败也有内容
    let tracks = (pl.tracks || []).map(mapTrack)

    // 尝试：用 /v1/playlist/track/all 分页拉取全部歌曲（/v6 只返回前约1000首）。
    // 任一分页失败都回退到上面的兜底 tracks，绝不让歌单内容为空。
    try {
      const allTracks: any[] = []
      const LIMIT = 500
      for (let offset = 0; offset < 100000; offset += LIMIT) {
        const page = await neteaseSmartRequest('/v1/playlist/track/all', {
          id,
          limit: LIMIT,
          offset
        }) as { code?: number; songs?: any[] }
        const songs = page.songs || []
        if (songs.length === 0) break
        allTracks.push(...songs)
        if (songs.length < LIMIT) break
      }
      if (allTracks.length > 0) {
        tracks = allTracks.map(mapTrack)
      }
    } catch (e) {
      // 全量接口失败：保持兜底 tracks，不中断
      console.error('[PlaylistDetail] track/all 失败，使用 detail 兜底:', String(e))
    }

    return {
      success: true,
      playlist: {
        id: pl.id,
        name: pl.name,
        cover: pl.coverImgUrl || '',
        playCount: pl.playCount || 0,
        trackCount: pl.trackCount || 0,
        description: pl.description || ''
      },
      tracks
    }
  } catch (err) {
    return { success: false, playlist: null, tracks: [], message: String(err) }
  }
})

// v3.1.3：网易云歌曲评论
ipcMain.handle('netease:comments', async (_e, id: number, pageNo = 1, pageSize = 20, sortType = 1) => {
  try {
    const offset = (pageNo - 1) * pageSize
    const data = await neteaseSmartRequest(`/v1/resource/comments/R_SO_4_${id}`, {
      rid: id,
      limit: pageSize,
      offset,
      beforeTime: pageNo > 1 ? String(Date.now()) : '0'
    }) as {
      hotComments?: Array<{
        commentId: number; content: string; time: number; likedCount: number
        user?: { nickname: string; avatarUrl?: string; userId?: number }
        beReplied?: Array<{ content: string; user?: { nickname: string } }>
      }>
      comments?: Array<{
        commentId: number; content: string; time: number; likedCount: number
        user?: { nickname: string; avatarUrl?: string; userId?: number }
        beReplied?: Array<{ content: string; user?: { nickname: string } }>
      }>
      total?: number
      code?: number
    }
    const mapComment = (c: any) => ({
      commentId: c.commentId,
      content: c.content,
      time: c.time,
      likedCount: c.likedCount || 0,
      nickname: c.user?.nickname || '匿名用户',
      avatar: c.user?.avatarUrl || '',
      userId: c.user?.userId || 0,
      repliedContent: c.beReplied?.[0]?.content || '',
      repliedNickname: c.beReplied?.[0]?.user?.nickname || ''
    })
    const allComments = [...(data.hotComments || []), ...(data.comments || [])]
    const hot = sortType === 2 ? allComments : (data.hotComments || [])
    const regular = sortType === 2 ? allComments : (data.comments || [])
    return {
      success: true,
      comments: regular.map(mapComment),
      hotComments: hot.map(mapComment),
      total: data.total || 0
    }
  } catch (err) {
    return { success: false, comments: [], hotComments: [], total: 0, message: String(err) }
  }
})

// ── v3.1.5：热搜列表 ──

ipcMain.handle('netease:hot-search', async () => {
  try {
    const data = await neteaseSmartRequest('/search/hot', { type: 1111 }) as {
      result?: { hots?: Array<{ first: string; second?: number; third?: number; iconUrl?: string }> }
      code?: number
    }
    const hots = (data.result?.hots || []).map((h, i) => ({
      rank: i + 1,
      keyword: h.first,
      score: h.second || 0,
      iconUrl: h.iconUrl || ''
    }))
    return { success: true, hots }
  } catch (err) {
    return { success: false, hots: [], message: String(err) }
  }
})

// ── v3.1.5：排行榜列表 ──

ipcMain.handle('netease:toplist', async () => {
  try {
    const data = await neteaseSmartRequest('/toplist/detail', {}) as {
      list?: Array<{
        id: number; name: string; coverImgUrl?: string; updateFrequency?: string
        description?: string; playCount?: number; tracks?: Array<{ first: string; second: string }>
      }>
      code?: number
    }
    const lists = (data.list || []).map(l => ({
      id: l.id,
      name: l.name,
      cover: l.coverImgUrl || '',
      updateFrequency: l.updateFrequency || '',
      description: l.description || '',
      playCount: l.playCount || 0,
      topTracks: (l.tracks || []).slice(0, 3).map(t => ({ name: t.first, artist: t.second }))
    }))
    return { success: true, lists }
  } catch (err) {
    return { success: false, lists: [], message: String(err) }
  }
})

// ── v3.1.5：排行榜详情（含歌曲列表） ──

ipcMain.handle('netease:toplist-detail', async (_e, id: number) => {
  try {
    const data = await neteaseSmartRequest('/v6/playlist/detail', {
      id,
      n: 100000,
      s: 8
    }) as {
      playlist?: {
        id: number; name: string; coverImgUrl?: string; playCount?: number
        trackCount?: number; description?: string
        tracks?: Array<{
          id: number; name: string; ar?: Array<{ name: string }>
          al?: { name: string; picUrl?: string }; dt?: number
        }>
      }
      code?: number
    }
    const pl = data.playlist
    if (!pl) return { success: false, playlist: null, tracks: [], message: '榜单不存在' }
    const tracks = (pl.tracks || []).map(t => ({
      id: t.id,
      name: t.name,
      artist: (t.ar || []).map(a => a.name).join(' / '),
      album: t.al?.name || '',
      cover: t.al?.picUrl || '',
      duration: t.dt || 0
    }))
    return {
      success: true,
      playlist: {
        id: pl.id,
        name: pl.name,
        cover: pl.coverImgUrl || '',
        playCount: pl.playCount || 0,
        trackCount: pl.trackCount || 0,
        description: pl.description || ''
      },
      tracks
    }
  } catch (err) {
    return { success: false, playlist: null, tracks: [], message: String(err) }
  }
})

// ── v3.1.5：用户详情 ──

ipcMain.handle('netease:user-detail', async (_e, uid: number) => {
  try {
    const data = await neteaseSmartRequest(`/v1/user/detail/${uid}`, {}) as {
      profile?: {
        userId?: number; nickname?: string; avatarUrl?: string; signature?: string
        level?: number; gender?: number; birthday?: number; province?: number; city?: number
        followeds?: number; follows?: number; playlistCount?: number
        eventCount?: number; createdPlaylistCount?: number
      }
      level?: number
      listenSongs?: number
      code?: number
    }
    const p = data.profile
    if (!p) return { success: false, user: null, message: '获取用户详情失败' }
    return {
      success: true,
      user: {
        id: p.userId || 0,
        nickname: p.nickname || '',
        avatar: p.avatarUrl || '',
        signature: p.signature || '',
        level: p.level || data.level || 0,
        gender: p.gender || 0,
        birthday: p.birthday || 0,
        followeds: p.followeds || 0,
        follows: p.follows || 0,
        playlistCount: p.playlistCount || 0,
        listenSongs: data.listenSongs || 0
      }
    }
  } catch (err) {
    return { success: false, user: null, message: String(err) }
  }
})

// ── v3.1.5：账号信息 ──

ipcMain.handle('netease:user-account', async () => {
  try {
    const data = await neteaseSmartRequest('/w/nuser/account/get', {}) as {
      code?: number
      profile?: { userId?: number; nickname?: string; avatarUrl?: string; signature?: string; level?: number; birthday?: number; gender?: number }
      account?: { id?: number; userName?: string; email?: string; phone?: string; alias?: string }
      bound?: Array<{ bindingStatus?: number; bindTime?: number; type?: number; expired?: boolean }>
      viptype?: number
      createTime?: number
      createDays?: number
    }
    if (data.code !== 200 || !data.profile) return { success: false, message: '获取账号信息失败' }
    const bPhone = (data.bound || []).find(b => b.type === 2)
    const bEmail = (data.bound || []).find(b => b.type === 3)
    const bindTime = bPhone?.bindTime
    const emailBindTime = bEmail?.bindTime
    const phoneStr = (bindTime && bindTime > 0 && !bPhone?.expired) ? `${bindTime.toString().slice(0,3)}****${bindTime.toString().slice(-4)}` : ''
    const emailStr = (bEmail && bEmail.bindingStatus === 1 && emailBindTime && emailBindTime > 0) ? `${emailBindTime.toString().slice(0,3)}@***` : ''
    return {
      success: true,
      data: {
        id: data.account?.id || data.profile.userId || 0,
        username: data.account?.userName || '',
        nickname: data.profile.nickname || '',
        phone: phoneStr,
        email: emailStr,
        vipType: data.viptype || 0,
        createTime: data.createTime || 0,
        createDays: data.createDays || 0,
        gender: data.profile.gender || 0,
        birthday: data.profile.birthday || 0
      }
    }
  } catch (err) {
    return { success: false, message: String(err) }
  }
})

// ── v3.1.5：喜欢音乐 ──

ipcMain.handle('netease:like', async (_e, songId: number, like: boolean = true) => {
  try {
    // v3.2.8：根据 NeteaseCloudMusicApiEnhanced(song_like.js) 与 ncm-api-rs(song_like.rs) 源码，
    // /song/like 端点无需易盾反作弊 token（仅发评论等敏感操作需要）。
    // 移除 getAntiCheatToken 调用，改用 neteaseSmartRequest（eapi 优先，weapi 降级），
    // 参数对齐 song_like.js：{ trackId, like }（userid 由 MUSIC_U cookie 标识）。
    await neteaseSmartRequest('/song/like', { trackId: songId, like })
    return { success: true, liked: like }
  } catch (err) {
    return { success: false, liked: false, message: String(err) }
  }
})

// ── v3.1.5：歌曲是否已喜欢（支持单个或批量，传入逗号分隔的 ID 字符串可批量查询）
//  v3.2.0：修复歌曲喜爱状态检查 bug
//  - 兼容两种响应格式：数组 [{songId,liked:1/0}] 与对象 {"id": true/false}
//  - 修复参数名与响应字段映射，确保已喜爱歌曲正确返回 true ──

ipcMain.handle('netease:song-like-status', async (_e, songId: number | string) => {
  try {
    const ids = String(songId)
    const data = await neteaseSmartRequest('/song/like/check', {
      trackIds: ids
    }) as { code?: number; data?: Array<{ songId?: number; liked?: number | boolean }> | { [key: string]: number | boolean } }
    const firstId = ids.split(',')[0]
    const likedMap: Record<string, boolean> = {}
    // 兼容两种响应格式
    if (Array.isArray(data.data)) {
      // 数组格式：[{ songId: 123, liked: 1 }]
      for (const item of data.data) {
        if (item && item.songId !== undefined) {
          likedMap[String(item.songId)] = !!item.liked
        }
      }
    } else if (data.data && typeof data.data === 'object') {
      // 对象格式：{"123": true, "456": false} 或 {"123": 1, "456": 0}
      for (const [k, v] of Object.entries(data.data)) {
        likedMap[k] = !!v
      }
    }
    return { success: true, liked: !!likedMap[firstId], likedMap }
  } catch (err) {
    return { success: false, liked: false, likedMap: {} }
  }
})

// ── v3.2.1：喜欢音乐列表（/api/song/like/get，对齐 ncm-api-rs likelist）
//   原实现使用不存在的 /song/like/check 导致已喜爱歌曲状态始终为 false。
//   正确做法：一次性拉取当前用户已喜欢的全部歌曲 ID，前端按集合成员判断 ──

ipcMain.handle('netease:likelist', async (_e, uid?: number) => {
  try {
    let userId = Number(uid) || 0
    if (!userId) {
      // 未传 uid 时从登录态获取
      const acc = await neteaseSmartRequest('/w/nuser/account/get', {}) as {
        code?: number
        profile?: { userId?: number }
        account?: { id?: number }
      }
      if (acc.code === 200 && acc.profile) {
        userId = acc.profile.userId || acc.account?.id || 0
      }
    }
    if (!userId) return { success: false, ids: [], message: '未登录' }
    const data = await neteaseSmartRequest('/song/like/get', { uid: userId }) as {
      code?: number
      ids?: number[]
      data?: { ids?: number[] } | number[]
    }
    // 兼容多种响应结构：{ ids: [] } | { data: { ids: [] } } | { data: [] }
    let ids: number[] = []
    if (Array.isArray(data.ids)) {
      ids = data.ids
    } else if (Array.isArray(data.data)) {
      ids = data.data
    } else if (data.data && Array.isArray((data.data as { ids?: number[] }).ids)) {
      ids = (data.data as { ids: number[] }).ids
    }
    return { success: true, ids: ids.map(Number).filter(id => id > 0) }
  } catch (err) {
    return { success: false, ids: [], message: String(err) }
  }
})

// ── v3.1.5：心动模式（官方 intelligence list API）
//  v3.2.1：修复 API 参数错误
//  - 旧实现把查询参数 {id,pid,sid} 当作请求体发送，与服务端期望不符
//  - 正确请求体（对齐 NeteaseCloudMusicApiEnhanced playmode_intelligence_list）：
//    { songId, type: 'fromPlayOne', playlistId, startMusicId, count } ──

ipcMain.handle('netease:intelligence-list', async (_e, songId: number, playlistId: number) => {
  try {
    const data = await neteaseSmartRequest('/playmode/intelligence/list', {
      songId: songId,
      type: 'fromPlayOne',
      playlistId: playlistId,
      startMusicId: songId,
      count: 1
    }) as {
      data?: Array<{
        songInfo?: {
          id: number; name: string; ar?: Array<{ name: string }>
          al?: { name: string; picUrl?: string }; dt?: number
        }
        recommended?: boolean
      }>
      code?: number
    }
    const songs = (data.data || [])
      .filter(item => item.songInfo)
      .map(item => {
        const s = item.songInfo!
        return {
          id: s.id,
          name: s.name,
          artist: (s.ar || []).map(a => a.name).join(' / '),
          album: s.al?.name || '',
          cover: s.al?.picUrl || '',
          duration: s.dt || 0,
          recommended: item.recommended || false
        }
      })
    return { success: true, songs }
  } catch (err) {
    return { success: false, songs: [], message: String(err) }
  }
})

// ── v3.2.0：评论点赞（/api/v1/comment/{like|unlike}） ──

ipcMain.handle('netease:comment-like', async (_e, songId: number, commentId: number, like: boolean) => {
  try {
    // v3.2.8：根据 NeteaseCloudMusicApiEnhanced(comment_like.js) 与 ncm-api-rs(comment_like.rs) 源码，
    // 评论点赞无需易盾反作弊 token（仅发评论 comment.js 需要 checkToken='v2'）。
    // 改用 neteaseSmartRequest（eapi 优先，weapi 降级），移除 getAntiCheatToken 调用。
    const path = like ? '/v1/comment/like' : '/v1/comment/unlike'
    // threadId 格式：R_SO_4_{songId}（歌曲资源类型前缀）
    await neteaseSmartRequest(path, {
      threadId: `R_SO_4_${songId}`,
      commentId: String(commentId)
    })
    return { success: true, liked: like }
  } catch (err) {
    return { success: false, liked: !like, message: String(err) }
  }
})

// ── v3.2.2：网易云云盘歌曲列表（/api/v1/cloud/get） ──

ipcMain.handle('netease:cloud-drive', async (_e, pageSize = 50, pageNo = 0) => {
  try {
    const data = await neteaseSmartRequest('/v1/cloud/get', {
      limit: pageSize,
      offset: pageNo * pageSize
    }) as {
      code?: number
      count?: number
      data?: Array<{
        songId?: number
        album?: string
        albumId?: number
        artist?: string
        bitrate?: number
        cover?: number | string
        fileName?: string
        fileSize?: number
        level?: string
        playTime?: number
        simpleSong?: {
          id: number
          name?: string
          ar?: Array<{ name: string; id?: number }>
          al?: { name?: string; picUrl?: string; id?: number }
          dt?: number
        }
        addTime?: number
        version?: number
      }>
    }
    const count = Number(data.count || 0)
    const list = (data.data || []).map(item => {
      const ss = item.simpleSong
      const id = Number(item.songId || ss?.id || 0)
      const name = ss?.name || item.fileName || String(id)
      const artist = ss?.ar?.map(a => a.name).join(' / ') || item.artist || ''
      const album = ss?.al?.name || item.album || ''
      const cover = ss?.al?.picUrl || (item.cover ? String(item.cover) : '')
      const duration = Number(ss?.dt || item.playTime || 0)
      return {
        id,
        name,
        artist,
        album,
        cover,
        duration,
        fileName: item.fileName || '',
        fileSize: Number(item.fileSize || 0),
        addTime: Number(item.addTime || 0),
        level: item.level || ''
      }
    })
    return { success: true, songs: list, count }
  } catch (err) {
    return { success: false, songs: [], count: 0, message: String(err) }
  }
})

// ── v3.5.3：网易云歌曲下载URL获取（支持高音质） ──

ipcMain.handle('netease:download-url', async (_e, songId: number, level = 'exhigh') => {
  try {
    // 优先使用下载接口（免费歌曲可获取更高音质）
    let data: any
    try {
      data = await neteaseSmartRequest('/song/enhance/download/url/v1', {
        id: songId,
        level,
        encodeType: 'mp3'
      }) as any
    } catch {
      // 降级到试听接口
      data = await neteaseSmartRequest('/song/enhance/player/url/v1', {
        ids: JSON.stringify([songId]),
        level,
        encodeType: 'mp3'
      }) as any
    }
    const songData = data.data?.[0] || data.data
    if (!songData?.url) {
      return { success: false, message: '无法获取下载链接' }
    }
    return {
      success: true,
      url: songData.url,
      level: songData.level,
      size: songData.size,
      type: songData.type,
      br: songData.br,
      md5: songData.md5
    }
  } catch (err) {
    return { success: false, message: String(err) }
  }
})

// ── v3.5.3：网易云歌曲下载（主进程下载，控制文件名） ──

ipcMain.handle('netease:download-song', async (_e, songId: number, artist: string, name: string, level = 'exhigh') => {
  try {
    // 获取下载URL
    let data: any
    try {
      data = await neteaseSmartRequest('/song/enhance/download/url/v1', {
        id: songId,
        level,
        encodeType: 'mp3'
      }) as any
    } catch {
      data = await neteaseSmartRequest('/song/enhance/player/url/v1', {
        ids: JSON.stringify([songId]),
        level,
        encodeType: 'mp3'
      }) as any
    }
    const songData = data.data?.[0] || data.data
    if (!songData?.url) {
      return { success: false, message: '无法获取下载链接' }
    }

    // 让用户选择保存位置
    const result = await dialog.showSaveDialog({
      title: '保存歌曲',
      defaultPath: `${artist} - ${name}.${songData.type || 'mp3'}`,
      filters: [
        { name: '音频文件', extensions: [songData.type || 'mp3'] }
      ]
    })

    if (result.canceled || !result.filePath) {
      return { success: false, message: '用户取消' }
    }

    // 下载文件
    const response = await net.fetch(songData.url)
    if (!response.ok) {
      return { success: false, message: `下载失败: HTTP ${response.status}` }
    }

    const buffer = Buffer.from(await response.arrayBuffer())
    fs.writeFileSync(result.filePath, buffer)

    // 同时下载歌词
    let lyricSaved = false
    try {
      const lyricData = await neteaseSmartRequest('/song/lyric', { id: songId, lv: -1, kv: -1, tv: -1 }) as any
      if (lyricData?.lrc?.lyric) {
        const lyricPath = result.filePath.replace(/\.[^.]+$/, '.lrc')
        fs.writeFileSync(lyricPath, lyricData.lrc.lyric, 'utf-8')
        lyricSaved = true
      }
    } catch { /* 歌词下载失败不影响主流程 */ }

    return {
      success: true,
      filePath: result.filePath,
      lyricPath: lyricSaved ? result.filePath.replace(/\.[^.]+$/, '.lrc') : null,
      level: songData.level,
      size: songData.size,
      type: songData.type
    }
  } catch (err) {
    return { success: false, message: String(err) }
  }
})

// ── v3.5.3：云盘上传检查（检查文件是否已在云盘/CDN） ──

ipcMain.handle('netease:cloud-upload-check', async (_e, songs: Array<{md5: string; songId: number; bitrate: number; fileSize: number}>) => {
  try {
    const data = await neteaseSmartRequest('/cloud/upload/check/v2', {
      uploadType: 0,
      songs: JSON.stringify(songs)
    }) as any
    return { success: true, data: data.data || [] }
  } catch (err) {
    return { success: false, message: String(err), data: [] }
  }
})

// ── v3.5.3：云盘歌曲导入 ──

ipcMain.handle('netease:cloud-song-import', async (_e, songs: Array<{songId: number; bitrate: number; song: string; artist: string; album: string; fileName: string}>) => {
  try {
    const data = await neteaseSmartRequest('/cloud/user/song/import', {
      uploadType: 0,
      songs: JSON.stringify(songs)
    }) as any
    return { success: true, data: data.data || {} }
  } catch (err) {
    return { success: false, message: String(err), data: {} }
  }
})

// ── v3.5.3：云盘歌曲匹配纠正 ──

ipcMain.handle('netease:cloud-song-match', async (_e, songId: number, adjustSongId: number) => {
  try {
    const data = await neteaseSmartRequest('/cloud/user/song/match', {
      songId,
      adjustSongId
    }) as any
    return { success: data.code === 200, code: data.code, message: data.message || data.msg }
  } catch (err) {
    return { success: false, message: String(err) }
  }
})

// ── v3.5.3：云盘歌曲删除 ──

ipcMain.handle('netease:cloud-song-delete', async (_e, songIds: number[]) => {
  try {
    const data = await neteaseSmartRequest('/cloud/del', {
      songIds: songIds.join(',')
    }) as any
    return { success: data.code === 200, code: data.code }
  } catch (err) {
    return { success: false, message: String(err) }
  }
})

