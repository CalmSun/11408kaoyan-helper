import { app, BrowserWindow, ipcMain, dialog, nativeTheme, protocol, net, Tray, Menu, nativeImage, shell, screen } from 'electron'
import { autoUpdater } from 'electron-updater'
import * as path from 'path'
import * as fs from 'fs'
import * as http from 'http'
import { pathToFileURL } from 'url'
import * as crypto from 'crypto'

import { neteaseSmartRequest } from './netease'
import './weather'

// v3.1.2：全局未捕获异常处理，防止主进程崩溃弹窗
process.on('uncaughtException', (err) => {
  console.error('[Main] uncaughtException:', err.message)
})
process.on('unhandledRejection', (reason) => {
  console.error('[Main] unhandledRejection:', String(reason))
})

// GitHub 项目地址（设置页展示 + 更新来源说明）
export const GITHUB_REPO_URL = 'https://github.com/CalmSun/11408kaoyan-helper'

// ── 数据目录（v2.8.0）：默认"文档\11408kaoyan-helper"，不在 C 盘应用数据区，可在设置中自定义 ──

const DATA_DIR_CONFIG = path.join(app.getPath('userData'), 'data-dir.json')
const MUSIC_FOLDER_CONFIG = path.join(app.getPath('userData'), 'music-folder.json')
// v2.9.0：资料文件夹配置
const MATERIALS_FOLDER_CONFIG = path.join(app.getPath('userData'), 'materials-folder.json')
let cachedDataDir: string | null = null

/** 跨平台：备份导出目录名（实际父目录由各平台系统"文档"目录决定） */
const EXPORT_DIR_NAME = '11408kaoyan-helper'

/** 默认数据目录：用户文档下的"11408kaoyan-helper"（文档通常不在 C 盘系统区，且用户可自行迁移） */
function defaultDataDir(): string {
  return path.join(app.getPath('documents'), '11408kaoyan-helper')
}

/** 读取已配置的数据目录（带缓存） */
function getDataDir(): string {
  if (cachedDataDir) return cachedDataDir
  try {
    if (fs.existsSync(DATA_DIR_CONFIG)) {
      const cfg = JSON.parse(fs.readFileSync(DATA_DIR_CONFIG, 'utf-8')) as { dir?: string }
      if (cfg.dir && typeof cfg.dir === 'string' && fs.existsSync(cfg.dir)) {
        cachedDataDir = cfg.dir
        return cfg.dir
      }
    }
  } catch {
    // 配置损坏：回退默认目录
  }
  cachedDataDir = defaultDataDir()
  return cachedDataDir
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
}

/** 自定义背景图存储路径（v2.8.0：移至数据目录） */
function customBgPath(): string {
  return path.join(getDataDir(), 'custom-bg.jpg')
}

/** 自动备份文件路径（数据目录内，应用每次启动覆盖一份最新数据） */
function autoBackupPath(): string {
  return path.join(getDataDir(), 'auto-backup.json')
}

/** 启动迁移：旧版本存于 userData 的背景图与自动备份，迁移到数据目录 */
function migrateLegacyDataFiles(): void {
  try {
    ensureDir(getDataDir())
    const legacyBg = path.join(app.getPath('userData'), 'custom-bg.jpg')
    if (fs.existsSync(legacyBg) && !fs.existsSync(customBgPath())) {
      fs.copyFileSync(legacyBg, customBgPath())
      fs.unlinkSync(legacyBg)
    }
    const legacyBackup = path.join(app.getPath('userData'), 'auto-backup.json')
    if (fs.existsSync(legacyBackup) && !fs.existsSync(autoBackupPath())) {
      fs.copyFileSync(legacyBackup, autoBackupPath())
      fs.unlinkSync(legacyBackup)
    }
  } catch {
    // 迁移失败不影响启动
  }
}

// ── 音乐文件白名单（v2.8.0：协议播放仅放行已选目录内的音频） ──

const MUSIC_EXTS = ['.mp3', '.flac', '.wav', '.ogg', '.m4a', '.aac', '.wma', '.opus']
const MUSIC_MAX_FILES = 2000
const musicWhitelist = new Map<string, string>() // token -> 绝对路径
let musicRootDir = ''

// v2.9.0：资料文件夹（PDF/MP4 等）
const MATERIAL_EXTS = ['.pdf', '.mp4', '.mp3', '.txt', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.mkv', '.avi', '.mov', '.flv', '.wmv', '.epub', '.mobi']
const MATERIALS_MAX_FILES = 2000
const materialsWhitelist = new Map<string, string>() // token -> 绝对路径
let materialsRootDir = ''

function newToken(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

// v3.0.0：根据文件扩展名返回 MIME 类型（用于资料协议响应头）
function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.mp4': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mov': 'video/quicktime',
    '.flv': 'video/x-flv',
    '.wmv': 'video/x-ms-wmv',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.m4a': 'audio/mp4',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.json': 'application/json',
    '.epub': 'application/epub+zip',
    '.mobi': 'application/x-mobipocket-ebook',
    // v3.4.4：Office 文档预览（@open-file-viewer/core officePlugin）需要正确的 MIME 类型
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  }
  return map[ext] || 'application/octet-stream'
}

// v2.8.2：保存用户选择的音乐文件夹路径
function saveMusicFolder(folderPath: string): void {
  try {
    fs.writeFileSync(MUSIC_FOLDER_CONFIG, JSON.stringify({ folder: folderPath }, null, 2), 'utf-8')
  } catch (err) {
    console.error('Failed to save music folder:', err)
  }
}

// v2.8.2：加载上次选择的音乐文件夹路径
function loadMusicFolder(): string | null {
  try {
    if (fs.existsSync(MUSIC_FOLDER_CONFIG)) {
      const cfg = JSON.parse(fs.readFileSync(MUSIC_FOLDER_CONFIG, 'utf-8')) as { folder?: string }
      if (cfg.folder && typeof cfg.folder === 'string' && fs.existsSync(cfg.folder)) {
        return cfg.folder
      }
    }
  } catch {
    // 配置损坏：返回 null
  }
  return null
}

// v2.9.0：保存/加载资料文件夹路径
function saveMaterialsFolder(folderPath: string): void {
  try {
    fs.writeFileSync(MATERIALS_FOLDER_CONFIG, JSON.stringify({ folder: folderPath }, null, 2), 'utf-8')
  } catch (err) {
    console.error('Failed to save materials folder:', err)
  }
}

function loadMaterialsFolder(): string | null {
  try {
    if (fs.existsSync(MATERIALS_FOLDER_CONFIG)) {
      const cfg = JSON.parse(fs.readFileSync(MATERIALS_FOLDER_CONFIG, 'utf-8')) as { folder?: string }
      if (cfg.folder && typeof cfg.folder === 'string' && fs.existsSync(cfg.folder)) {
        return cfg.folder
      }
    }
  } catch {
    // 配置损坏：返回 null
  }
  return null
}

// 注册私有协议：
// - kaoyan-bg://    用户自定义背景图
// - kaoyan-music:// 音乐文件夹内音频（白名单校验，v2.8.0 流式播放不占内存）
// - kaoyan-data://  数据目录内备份文件（自动备份预览/读取）
// - kaoyan-material:// 资料文件夹内文件（PDF/MP4 等，v2.9.0）
// - kaoyan-assets://   应用内置静态资源（pdf.js 的 cmaps / standard_fonts，v3.5.2）
//   解决离线/国内网络下 open-file-viewer 默认从 jsDelivr CDN 加载 CMap 失败，
//   导致中文 CID 字体 PDF 页面渲染报错的问题。
protocol.registerSchemesAsPrivileged([
  { scheme: 'kaoyan-bg', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'kaoyan-music', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'kaoyan-data', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'kaoyan-material', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'kaoyan-assets', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
])

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false       // 是否真正退出（区分"关闭隐藏到托盘"与"托盘菜单退出"）
let trayHintShown = false    // 托盘提示气泡是否已展示过

// ── v3.6.8：桌面歌词状态 + 托盘音乐菜单状态 ──
// 播放器实例在渲染进程，主进程只缓存一份用于构建菜单的摘要（仅在变化时重建菜单）
const trayMusic = { hasTrack: false, playing: false, shuffle: false, title: '', desktopLyric: false }
let trayLyricText = ''
// 桌面歌词窗（v3.6.8）：透明置顶窗，按需创建，关闭后置空
let lyricsWindow: BrowserWindow | null = null

// v3.5.2：pdf.js 静态资源（cmaps / standard_fonts）回环 HTTP 服务基址。
// 背景：pdf.js fetchData 只对 http(s) URL 走 fetch 分支，其余协议（file:// / 自定义协议）一律走 XHR；
// 打包后 XHR 访问自定义协议（kaoyan-assets://）在部分环境仍不可靠（历经多轮修复未根治）。
// 回环 http://127.0.0.1 让 pdf.js 走最成熟稳定的 fetch 分支，dev/prod 行为一致，彻底消除该类故障。
// 仅监听 127.0.0.1（不触发防火墙提示），路径白名单限制为 pdfjs/ 下的 cmaps 与 standard_fonts。
let pdfAssetsBaseUrl = ''
let pdfAssetsServer: http.Server | null = null

/** v3.5.2：启动回环 HTTP 服务，提供 pdf.js cmaps / standard_fonts（与 kaoyan-assets 协议同源的目录解析逻辑） */
function startPdfAssetsServer(): void {
  try {
    pdfAssetsServer = http.createServer((req, res) => {
      try {
        // CORS：渲染进程（file:// 或 http://localhost）跨域读取回环服务，预检直接放行
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
        if (req.method === 'OPTIONS') {
          res.writeHead(204)
          res.end()
          return
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405)
          res.end('method not allowed')
          return
        }
        const u = new URL(req.url || '/', 'http://127.0.0.1')
        const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '')
        // 白名单：仅 pdfjs/cmaps 与 pdfjs/standard_fonts 下的安全文件名（防路径穿越）
        if (!/^pdfjs\/(cmaps|standard_fonts)\/[\w.%-]+$/.test(rel)) {
          res.writeHead(403)
          res.end('forbidden')
          return
        }
        const candidates = [
          path.join(__dirname, '../renderer', rel),
          path.join(app.getAppPath(), 'src/renderer/public', rel)
        ]
        for (const file of candidates) {
          const resolved = path.resolve(file)
          try {
            const buf = fs.readFileSync(resolved) // fs 对 app.asar 透明解包
            res.writeHead(200, {
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(buf.byteLength),
              'Cache-Control': 'public, max-age=86400'
            })
            res.end(req.method === 'HEAD' ? undefined : buf)
            return
          } catch {
            continue
          }
        }
        res.writeHead(404)
        res.end('not found')
      } catch {
        try { res.writeHead(400); res.end('bad request') } catch { /* ignore */ }
      }
    })
    pdfAssetsServer.on('error', () => {
      pdfAssetsBaseUrl = '' // 启动失败：渲染进程回退 kaoyan-assets:// 协议
    })
    // 端口 0 = 系统分配空闲端口，避免端口冲突；仅绑定回环地址
    pdfAssetsServer.listen(0, '127.0.0.1', () => {
      const addr = pdfAssetsServer?.address()
      if (addr && typeof addr === 'object') {
        pdfAssetsBaseUrl = `http://127.0.0.1:${addr.port}/pdfjs/`
      }
    })
  } catch {
    pdfAssetsBaseUrl = ''
  }
}

// 托盘图标路径：开发环境取项目 resources 目录，打包后取 extraResources 输出目录
function trayIconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'tray-icon.png')
    : path.join(__dirname, '../../resources/tray-icon.png')
}

// 窗口背景色跟随系统深浅主题（避免加载瞬间白屏闪烁与深色主题冲突）
function getWindowBgColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#0b1220' : '#e8f0ff'
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    title: '考研助手',
    backgroundColor: getWindowBgColor(),
    // v2.6.6：无边框窗口，顶栏与窗口控制按钮全部由渲染层自建
    // P1 跨平台：macOS 用原生红绿灯（hiddenInset），避免自建按钮与系统窗口按钮重叠
    frame: process.platform === 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 14, y: 14 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })
  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // 关闭按钮默认隐藏到托盘；仅托盘菜单"退出"才真正退出应用
  mainWindow.on('close', (e) => {
    if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
      e.preventDefault()
      mainWindow.hide()
      showTrayHint()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

// 首次隐藏到托盘时给出气泡提示（仅 Windows）
function showTrayHint() {
  if (trayHintShown || !tray || process.platform !== 'win32') return
  try {
    tray.displayBalloon({
      iconType: 'none',
      title: '11408考研助手',
      content: '应用已隐藏到托盘，双击图标可重新打开，右键菜单可完全退出'
    })
    trayHintShown = true
  } catch {
    // 气泡展示失败不影响主流程
  }
}

/** v3.6.8：向渲染进程下发托盘音乐指令（播放器实例在渲染进程，主进程只转发） */
function sendMusicCommand(command: string): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('tray:music-command', command)
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/** v3.6.8：重建托盘菜单（仅在状态变化时调用，避免频繁重建开销） */
function buildTrayMenu(): void {
  if (!tray || tray.isDestroyed()) return
  const raw = trayMusic.title || ''
  const label = raw ? (raw.length > 28 ? raw.slice(0, 28) + '…' : raw) : '暂无播放'
  const menu = Menu.buildFromTemplate([
    { label: '显示主窗口', click: showMainWindow },
    { type: 'separator' },
    { label: '♪ ' + label, enabled: false },
    {
      label: trayMusic.playing ? '暂停' : '播放',
      enabled: trayMusic.hasTrack,
      click: () => sendMusicCommand('toggle')
    },
    { label: '上一首', enabled: trayMusic.hasTrack, click: () => sendMusicCommand('prev') },
    { label: '下一首', enabled: trayMusic.hasTrack, click: () => sendMusicCommand('next') },
    {
      label: '随机播放',
      type: 'checkbox',
      checked: trayMusic.shuffle,
      enabled: trayMusic.hasTrack,
      click: (item) => sendMusicCommand(item.checked ? 'shuffle-on' : 'shuffle-off')
    },
    { type: 'separator' },
    {
      label: '桌面歌词',
      submenu: [
        {
          label: '显示桌面歌词',
          type: 'checkbox',
          checked: trayMusic.desktopLyric,
          click: (item) => sendMusicCommand(item.checked ? 'desktop-lyric-on' : 'desktop-lyric-off')
        },
        {
          label: '锁定（鼠标穿透）',
          type: 'checkbox',
          checked: lyricConfig.locked,
          click: (item) => updateLyricConfig({ locked: item.checked })
        },
        { type: 'separator' },
        {
          label: '显示翻译',
          type: 'checkbox',
          checked: lyricConfig.showTranslation,
          click: (item) => updateLyricConfig({ showTranslation: item.checked })
        },
        {
          label: '显示下一句',
          type: 'checkbox',
          checked: lyricConfig.showNext,
          click: (item) => updateLyricConfig({ showNext: item.checked })
        },
        { type: 'separator' },
        {
          label: '字号',
          submenu: [16, 20, 24, 26, 28, 32, 36, 40].map(size => ({
            label: String(size),
            type: 'radio' as const,
            checked: lyricConfig.fontSize === size,
            click: () => updateLyricConfig({ fontSize: size })
          }))
        },
        {
          label: '对齐',
          submenu: ([['left', '左对齐'], ['center', '居中'], ['right', '右对齐']] as const).map(([value, label]) => ({
            label,
            type: 'radio' as const,
            checked: lyricConfig.align === value,
            click: () => updateLyricConfig({ align: value })
          }))
        },
        {
          label: '颜色',
          submenu: ([
            ['#ffffff', '白色'],
            ['#7dd3fc', '天蓝'],
            ['#f9a8d4', '粉色'],
            ['#86efac', '薄荷'],
            ['#fde047', '暖黄'],
            ['#fca5a5', '珊瑚']
          ] as const).map(([value, label]) => ({
            label,
            type: 'radio' as const,
            checked: lyricConfig.color === value,
            click: () => updateLyricConfig({ color: value })
          }))
        },
        {
          label: '不透明度',
          submenu: ([['100%', 1], ['85%', 0.85], ['70%', 0.7], ['55%', 0.55]] as const).map(([label, value]) => ({
            label,
            type: 'radio' as const,
            checked: Math.abs(lyricConfig.opacity - value) < 0.01,
            click: () => updateLyricConfig({ opacity: value })
          }))
        }
      ]
    },
    { type: 'separator' },
    {
      label: '退出考研助手',
      click: () => {
        isQuitting = true
        app.quit()
      }
    }
  ])
  tray.setContextMenu(menu)
}

/**
 * v3.6.8：桌面歌词窗
 * 独立 BrowserWindow（透明、无边框、置顶、点击穿透），加载轻量 lyrics.html（纯 DOM，不打包 Vue 运行时），
 * 因此额外内存开销极小。位置/锁定/字号由渲染进程通过 IPC 控制。
 */
function createLyricsWindow(): BrowserWindow {
  const bounds = lyricsWindowBounds()
  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/lyrics-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  // 悬在普通窗口之上，但不抢占全屏应用
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // 注意：不设 setIgnoreMouseEvents(true)——歌词窗需可拖动定位；
  // 窗口本身 focusable:false + skipTaskbar，不会抢焦点或切走前台应用。
  win.loadFile(path.join(__dirname, '../renderer/lyrics.html'))
  win.on('closed', () => { lyricsWindow = null })
  return win
}

// ── v3.6.8：桌面歌词窗配置（持久化，托盘菜单与设置页共享同一份） ──
interface LyricWinConfig {
  fontSize: number                 // 字号 16–40
  color: string                    // 文字颜色
  opacity: number                  // 整体不透明度 0.35–1
  align: 'left' | 'center' | 'right' // 对齐方式
  showTranslation: boolean         // 显示翻译行
  showNext: boolean                // 显示下一句
  locked: boolean                  // true = 鼠标穿透（不挡桌面操作，不可拖动）
}

const LYRIC_WIN_CONFIG = path.join(app.getPath('userData'), 'lyrics-window.json')
const DEFAULT_LYRIC_CONFIG: LyricWinConfig = {
  fontSize: 26,
  color: '#ffffff',
  opacity: 1,
  align: 'center',
  showTranslation: true,
  showNext: true,
  locked: false
}

function loadLyricConfig(): LyricWinConfig {
  try {
    if (fs.existsSync(LYRIC_WIN_CONFIG)) {
      const raw = JSON.parse(fs.readFileSync(LYRIC_WIN_CONFIG, 'utf-8')) as Partial<LyricWinConfig>
      return { ...DEFAULT_LYRIC_CONFIG, ...raw }
    }
  } catch { /* 配置损坏回退默认值 */ }
  return { ...DEFAULT_LYRIC_CONFIG }
}

const lyricConfig: LyricWinConfig = loadLyricConfig()

function saveLyricConfig(): void {
  try {
    fs.writeFileSync(LYRIC_WIN_CONFIG, JSON.stringify(lyricConfig, null, 2), 'utf-8')
  } catch (err) {
    console.error('Failed to save lyric window config:', err)
  }
}

/** 把配置推给歌词窗并应用鼠标穿透 */
function applyLyricConfig(): void {
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    // locked=true 时整窗鼠标穿透：不拦截桌面点击，也无法拖动定位
    lyricsWindow.setIgnoreMouseEvents(lyricConfig.locked, { forward: true })
    lyricsWindow.webContents.send('lyrics:config', lyricConfig)
  }
}

/** 合并更新配置并持久化，随后广播给歌词窗与托盘菜单 */
function updateLyricConfig(patch: Partial<LyricWinConfig>): LyricWinConfig {
  if (typeof patch.fontSize === 'number') {
    lyricConfig.fontSize = Math.min(40, Math.max(16, Math.round(patch.fontSize)))
  }
  if (typeof patch.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.color)) {
    lyricConfig.color = patch.color
  }
  if (typeof patch.opacity === 'number') {
    lyricConfig.opacity = Math.min(1, Math.max(0.35, patch.opacity))
  }
  if (patch.align === 'left' || patch.align === 'center' || patch.align === 'right') {
    lyricConfig.align = patch.align
  }
  if (typeof patch.showTranslation === 'boolean') lyricConfig.showTranslation = patch.showTranslation
  if (typeof patch.showNext === 'boolean') lyricConfig.showNext = patch.showNext
  if (typeof patch.locked === 'boolean') lyricConfig.locked = patch.locked
  saveLyricConfig()
  applyLyricConfig()
  buildTrayMenu()
  return lyricConfig
}

/** 歌词窗几何：记住上次位置，否则屏幕底部居中 */
function lyricsWindowBounds(): { width: number; height: number; x: number; y: number } {
  const area = screen.getPrimaryDisplay().workAreaSize
  const width = Math.max(520, Math.round(area.width * 0.6))
  const height = 150
  // 位置记忆：上次关闭时的位置存到配置旁的 .pos 字段更简单——这里用内存变量即可
  if (lastLyricBounds) {
    return { width: lastLyricBounds.width, height: lastLyricBounds.height, x: lastLyricBounds.x, y: lastLyricBounds.y }
  }
  return {
    width,
    height,
    x: Math.round((area.width - width) / 2),
    y: area.height - height - 72
  }
}

// 记住用户拖动后的位置（会话内有效）
let lastLyricBounds: { width: number; height: number; x: number; y: number } | null = null

/** v3.6.8：显示/隐藏桌面歌词窗 */
function setDesktopLyricsVisible(on: boolean): void {
  if (on) {
    if (!lyricsWindow || lyricsWindow.isDestroyed()) {
      lyricsWindow = createLyricsWindow()
      // 新窗口创建后按其加载状态应用配置（ready 时再推一次）
      lyricsWindow.webContents.once('did-finish-load', () => applyLyricConfig())
    }
    lyricsWindow.once('ready-to-show', () => {
      if (lyricsWindow && !lyricsWindow.isDestroyed()) lyricsWindow.showInactive()
    })
    if (lyricsWindow.webContents && !lyricsWindow.webContents.isLoading()) {
      lyricsWindow.showInactive()
    }
  } else if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    const b = lyricsWindow.getBounds()
    lastLyricBounds = { width: b.width, height: b.height, x: b.x, y: b.y }
    lyricsWindow.hide()
  }
  trayMusic.desktopLyric = on
  buildTrayMenu()
}

ipcMain.handle('lyrics:set-visible', (_e, on: boolean) => {
  setDesktopLyricsVisible(!!on)
  return { success: true, visible: trayMusic.desktopLyric }
})

ipcMain.handle('lyrics:is-visible', () => trayMusic.desktopLyric)

ipcMain.handle('lyrics:get-config', () => lyricConfig)

ipcMain.handle('lyrics:set-config', (_e, patch: Partial<LyricWinConfig>) => updateLyricConfig(patch || {}))

// 渲染进程把当前歌词行、翻译、下一句、逐字时间轴推给歌词窗（仅在变化时调用）
let lastLyricPayload: {
  line: string
  trans?: string
  next?: string
  title?: string
  playing?: boolean
  words?: { time: number; duration: number; text: string }[]
  lineTime?: number
} | null = null

ipcMain.on('lyrics:update', (_e, payload: {
  line: string
  trans?: string
  next?: string
  title?: string
  playing?: boolean
  words?: { time: number; duration: number; text: string }[]
  lineTime?: number
}) => {
  trayLyricText = payload?.line || ''
  lastLyricPayload = payload
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    lyricsWindow.webContents.send('lyrics:render', payload)
  }
})

// 歌词窗自绘完成后告知可用：补发当前行与配置
ipcMain.on('lyrics:ready', () => {
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    lyricsWindow.webContents.send('lyrics:config', lyricConfig)
    // 窗口重建后补发最后一次完整 payload，避免丢失逐字时间轴
    lyricsWindow.webContents.send('lyrics:render', lastLyricPayload || { line: trayLyricText, playing: trayMusic.playing })
  }
})

// 渲染进程同步托盘菜单所需的播放摘要（仅在状态变化时调用）
ipcMain.on('tray:music-state', (_e, state: { hasTrack: boolean; playing: boolean; shuffle: boolean; title: string; desktopLyric?: boolean }) => {
  const prev = trayMusic.hasTrack + '|' + trayMusic.playing + '|' + trayMusic.shuffle + '|' + trayMusic.title + '|' + trayMusic.desktopLyric
  trayMusic.hasTrack = !!state.hasTrack
  trayMusic.playing = !!state.playing
  trayMusic.shuffle = !!state.shuffle
  trayMusic.title = state.title || ''
  if (typeof state.desktopLyric === 'boolean') trayMusic.desktopLyric = state.desktopLyric
  const next = trayMusic.hasTrack + '|' + trayMusic.playing + '|' + trayMusic.shuffle + '|' + trayMusic.title + '|' + trayMusic.desktopLyric
  if (prev !== next) buildTrayMenu()
})

// 渲染进程请求把桌面歌词窗拉到最前（例如用户刚开启该功能）
ipcMain.on('lyrics:bring-front', () => {
  if (lyricsWindow && !lyricsWindow.isDestroyed()) lyricsWindow.moveTop()
})

function createTray() {
  const icon = nativeImage.createFromPath(trayIconPath())
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon)
  tray.setToolTip('11408考研助手')
  buildTrayMenu()

  // 右键菜单由 setContextMenu 提供（含 v3.6.8 音乐控制项）
  // 单击不弹菜单：保留原有「双击恢复窗口」行为不受干扰
  tray.on('double-click', showMainWindow)
}

// 单实例锁：避免重复启动多个应用实例
const gotTheLock = app.requestSingleInstanceLock()

if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    // 系统媒体控制（SMTC）：统一 Windows 应用标识，媒体浮层显示为「考研助手」而非 Electron
    if (process.platform === 'win32') app.setAppUserModelId('com.kaoyan.helper')

    // 初始化数据目录并迁移旧版本文件（v2.8.0）
    migrateLegacyDataFiles()

    // 自定义背景协议：存在自定义背景文件时才提供内容
    protocol.handle('kaoyan-bg', (request) => {
      const file = customBgPath()
      if (!fs.existsSync(file)) {
        return new Response('not found', { status: 404 })
      }
      return net.fetch(pathToFileURL(file).toString())
    })

    // v3.1.2：音乐协议改用流式读取（原 net.fetch 可能导致 Array buffer allocation failed）
    protocol.handle('kaoyan-music', (request) => {
      try {
        const url = new URL(request.url)
        const token = decodeURIComponent(url.host + url.pathname).replace(/^\/+/, '').split('/')[0]
        const file = musicWhitelist.get(token)
        if (!file || !fs.existsSync(file)) {
          return new Response('not found', { status: 404 })
        }
        const resolved = path.resolve(file)
        if (!musicRootDir || !resolved.startsWith(path.resolve(musicRootDir) + path.sep)) {
          return new Response('forbidden', { status: 403 })
        }
        const stat = fs.statSync(resolved)
        const total = stat.size
        const rangeHeader = request.headers.get('range')
        const mime = getMimeType(resolved)

        if (rangeHeader) {
          const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader)
          if (match) {
            let start = match[1] ? parseInt(match[1], 10) : 0
            let end = match[2] ? parseInt(match[2], 10) : total - 1
            if (start >= total) start = total - 1
            if (end >= total) end = total - 1
            if (start > end) {
              return new Response('range not satisfiable', {
                status: 416,
                headers: { 'Content-Range': `bytes */${total}` }
              })
            }
            const stream = fs.createReadStream(resolved, { start, end })
            const body = new ReadableStream({
              start(controller) {
                stream.on('data', chunk => { try { controller.enqueue(chunk) } catch { /* ignore */ } })
                stream.on('end', () => { try { controller.close() } catch { /* ignore */ } })
                stream.on('error', () => { try { controller.close() } catch { /* ignore */ } })
              },
              cancel() { try { stream.destroy() } catch { /* ignore */ } }
            })
            return new Response(body, {
              status: 206,
              headers: {
                'Content-Type': mime,
                'Content-Length': String(end - start + 1),
                'Content-Range': `bytes ${start}-${end}/${total}`,
                'Accept-Ranges': 'bytes'
              }
            })
          }
        }
        const stream = fs.createReadStream(resolved)
        const body = new ReadableStream({
          start(controller) {
            stream.on('data', chunk => { try { controller.enqueue(chunk) } catch { /* ignore */ } })
            stream.on('end', () => { try { controller.close() } catch { /* ignore */ } })
            stream.on('error', () => { try { controller.close() } catch { /* ignore */ } })
          },
          cancel() { try { stream.destroy() } catch { /* ignore */ } }
        })
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': mime,
            'Content-Length': String(total),
            'Accept-Ranges': 'bytes'
          }
        })
      } catch {
        return new Response('bad request', { status: 400 })
      }
    })

    // 数据目录协议：仅暴露数据目录内的 json 备份文件
    protocol.handle('kaoyan-data', (request) => {
      try {
        const url = new URL(request.url)
        const name = decodeURIComponent(url.host + url.pathname).replace(/^\/+/, '')
        if (!/^[\w.-]+\.json$/.test(name)) {
          return new Response('forbidden', { status: 403 })
        }
        const file = path.join(getDataDir(), name)
        if (!fs.existsSync(file)) {
          return new Response('not found', { status: 404 })
        }
        return net.fetch(pathToFileURL(file).toString())
      } catch {
        return new Response('bad request', { status: 400 })
      }
    })

    // v3.5.2：内置静态资源协议（pdf.js CMap / 标准字体，离线可用）——PDF CMap 加载主通道。
    // prod：dist/renderer/pdfjs（Vite 从 public 拷入，打包进 app.asar）；dev：src/renderer/public/pdfjs。
    // 仅暴露 pdfjs 子目录，路径穿越防护。
    // 关键：用 fs.promises.readFile 直读字节（fs 对 app.asar 透明解包、无条件支持），
    // 而非 net.fetch(file://)——后者对 asar 内文件的 file:// 读取在部分 Electron 版本下不稳定，
    // 会导致打包后 CMap 加载失败、中文 PDF 报「无法渲染该页面」。协议已注册 corsEnabled:true，
    // 配合下方 Access-Control-Allow-Origin:* 让渲染进程主线程 XHR 能跨域读取 CMap。
    protocol.handle('kaoyan-assets', async (request) => {
      try {
        const url = new URL(request.url)
        const rel = decodeURIComponent(url.host + url.pathname).replace(/^\/+/, '')
        if (!/^pdfjs\//.test(rel)) {
          return new Response('forbidden', { status: 403 })
        }
        const candidates = [
          path.join(__dirname, '../renderer', rel),
          path.join(app.getAppPath(), 'src/renderer/public', rel)
        ]
        for (const file of candidates) {
          const resolved = path.resolve(file)
          try {
            const buf = await fs.promises.readFile(resolved)
            const headers = new Headers()
            headers.set('Access-Control-Allow-Origin', '*')
            headers.set('Content-Type', 'application/octet-stream')
            headers.set('Content-Length', String(buf.byteLength))
            return new Response(buf, { status: 200, headers })
          } catch {
            continue
          }
        }
        return new Response('not found', { status: 404 })
      } catch {
        return new Response('bad request', { status: 400 })
      }
    })

    // v3.5.2：回环 HTTP 资源服务（pdf.js CMap/字体主通道，fetch 分支；kaoyan-assets:// 保留为备用）
    startPdfAssetsServer()
    ipcMain.handle('assets:get-base-url', () => pdfAssetsBaseUrl)

    // v3.0.0：资料协议：显式支持 Range 请求（视频拖动进度/快速加载），
    // 此前用 net.fetch(file://) 在部分 Electron 版本下 Range 支持不稳定，
    // 改用 fs.createReadStream + 206 Partial Content 确保 seek 正常。
    // v3.2.9：异步 stat 避免阻塞主线程；highWaterMark 提升大文件读取吞吐量
    protocol.handle('kaoyan-material', async (request) => {
      try {
        const url = new URL(request.url)
        const token = decodeURIComponent(url.host + url.pathname).replace(/^\/+/, '').split('/')[0]
        const file = materialsWhitelist.get(token)
        if (!file) {
          return new Response('not found', { status: 404 })
        }
        const resolved = path.resolve(file)
        if (!materialsRootDir || !resolved.startsWith(path.resolve(materialsRootDir) + path.sep)) {
          return new Response('forbidden', { status: 403 })
        }
        const stat = await fs.promises.stat(resolved)
        const total = stat.size
        const rangeHeader = request.headers.get('range')
        const mime = getMimeType(resolved)
        // v3.2.9：512KB 缓冲区，减少大文件读取的系统调用次数
        const HWM = 512 * 1024

        if (rangeHeader) {
          const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader)
          if (match) {
            let start = match[1] ? parseInt(match[1], 10) : 0
            let end = match[2] ? parseInt(match[2], 10) : total - 1
            if (start >= total) start = total - 1
            if (end >= total) end = total - 1
            if (start > end) {
              return new Response('range not satisfiable', {
                status: 416,
                headers: { 'Content-Range': `bytes */${total}` }
              })
            }
            const stream = fs.createReadStream(resolved, { start, end, highWaterMark: HWM })
            const body = new ReadableStream({
              start(controller) {
                stream.on('data', chunk => { try { controller.enqueue(chunk) } catch { /* ignore */ } })
                stream.on('end', () => { try { controller.close() } catch { /* ignore */ } })
                stream.on('error', () => { try { controller.close() } catch { /* ignore */ } })
              },
              cancel() { try { stream.destroy() } catch { /* ignore */ } }
            })
            return new Response(body, {
              status: 206,
              headers: {
                'Content-Type': mime,
                'Content-Length': String(end - start + 1),
                'Content-Range': `bytes ${start}-${end}/${total}`,
                'Accept-Ranges': 'bytes'
              }
            })
          }
        }
        // 无 Range：返回完整文件
        const stream = fs.createReadStream(resolved, { highWaterMark: HWM })
        const body = new ReadableStream({
          start(controller) {
            stream.on('data', chunk => { try { controller.enqueue(chunk) } catch { /* ignore */ } })
            stream.on('end', () => { try { controller.close() } catch { /* ignore */ } })
            stream.on('error', () => { try { controller.close() } catch { /* ignore */ } })
          },
          cancel() { try { stream.destroy() } catch { /* ignore */ } }
        })
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': mime,
            'Content-Length': String(total),
            'Accept-Ranges': 'bytes'
          }
        })
      } catch {
        return new Response('bad request', { status: 400 })
      }
    })

    createWindow()
    createTray()

    // 系统主题变化时同步窗口背景色
    nativeTheme.on('updated', () => {
      mainWindow?.setBackgroundColor(getWindowBgColor())
    })

    // 应用内自动更新：不自动下载，由用户在设置页手动触发
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true

    autoUpdater.on('update-available', (info) => {
      mainWindow?.webContents.send('update:available', { version: info.version })
    })
    autoUpdater.on('update-not-available', () => {
      mainWindow?.webContents.send('update:not-available')
    })
    autoUpdater.on('download-progress', (p) => {
      mainWindow?.webContents.send('update:progress', { percent: Math.round(p.percent) })
    })
    autoUpdater.on('update-downloaded', () => {
      mainWindow?.webContents.send('update:downloaded')
    })
    autoUpdater.on('error', (err) => {
      mainWindow?.webContents.send('update:error', { message: String(err?.message || err) })
    })

    // 启动时自动检测新版本（v2.7.0：延迟静默执行，失败不打扰用户）
    setTimeout(() => {
      autoUpdater.checkForUpdates().catch(() => { /* 开发环境/网络失败静默 */ })
    }, 5000)

    app.on('activate', () => {
      if (mainWindow) {
        mainWindow.show()
      } else if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      }
    })
  })
}

// 托盘菜单"退出"触发 before-quit 时放行真正的退出
app.on('before-quit', () => {
  isQuitting = true
  try { pdfAssetsServer?.close() } catch { /* ignore */ }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// ── 窗口控制（v2.6.6：自建顶栏按钮通过 IPC 控制窗口） ──

ipcMain.on('window:minimize', () => {
  mainWindow?.minimize()
})

ipcMain.on('window:toggle-maximize', () => {
  if (!mainWindow) return
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize()
  } else {
    mainWindow.maximize()
  }
})

// 自建关闭按钮：与原生关闭同语义——隐藏到托盘而非退出
ipcMain.on('window:close-to-tray', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.hide()
    showTrayHint()
  }
})

// 强制全屏（v2.7.0 引入；v2.8.0 开启即生效，与番茄钟运行状态解耦）
ipcMain.on('window:set-fullscreen', (_e, on: boolean) => {
  if (!mainWindow) return
  mainWindow.setFullScreen(!!on)
})

// ── 音乐文件夹选择（v2.8.0：仅扫描文件名清单，播放走协议流式读取，大文件夹不占内存） ──

ipcMain.handle('music:pick-folder', async () => {
  const result = await dialog.showOpenDialog({
    title: '选择音乐文件夹',
    properties: ['openDirectory']
  })

  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, canceled: true, files: [] }
  }

  const root = result.filePaths[0]
  const names: string[] = []

  function walk(dir: string) {
    if (names.length >= MUSIC_MAX_FILES) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (names.length >= MUSIC_MAX_FILES) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && MUSIC_EXTS.includes(path.extname(entry.name).toLowerCase())) {
        try {
          // 只记录相对路径，不读文件内容
          names.push(path.relative(root, full))
        } catch {
          // 跳过异常文件
        }
      }
    }
  }

  walk(root)
  if (names.length === 0) {
    return { success: true, canceled: false, files: [] }
  }

  names.sort((a, b) => a.localeCompare(b, 'zh-CN'))

  // 重建白名单：token -> 绝对路径
  musicWhitelist.clear()
  musicRootDir = root
  const files = names.map(rel => {
    const token = newToken()
    musicWhitelist.set(token, path.join(root, rel))
    return { name: rel, url: `kaoyan-music://${token}` }
  })

  // v2.8.2：保存用户选择的音乐文件夹路径
  saveMusicFolder(root)

  return { success: true, canceled: false, files }
})

// v2.8.2：恢复上次选择的音乐文件夹
ipcMain.handle('music:restore-folder', async () => {
  const folderPath = loadMusicFolder()
  if (!folderPath) {
    return { success: false, canceled: false, files: [] }
  }
  const root = folderPath

  // 检查文件夹是否仍然存在
  if (!fs.existsSync(root)) {
    return { success: false, canceled: false, files: [] }
  }

  const names: string[] = []

  function walk(dir: string) {
    if (names.length >= MUSIC_MAX_FILES) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (names.length >= MUSIC_MAX_FILES) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && MUSIC_EXTS.includes(path.extname(entry.name).toLowerCase())) {
        try {
          names.push(path.relative(root, full))
        } catch {
          // 跳过异常文件
        }
      }
    }
  }

  walk(root)
  if (names.length === 0) {
    return { success: true, canceled: false, files: [] }
  }

  names.sort((a, b) => a.localeCompare(b, 'zh-CN'))

  // 重建白名单：token -> 绝对路径
  musicWhitelist.clear()
  musicRootDir = root
  const files = names.map(rel => {
    const token = newToken()
    musicWhitelist.set(token, path.join(root, rel))
    return { name: rel, url: `kaoyan-music://${token}` }
  })

  return { success: true, canceled: false, files }
})

// v2.8.2：读取本地歌词文件（.lrc）
ipcMain.handle('music:read-lyric', async (_e, trackName: string) => {
  if (!musicRootDir || !trackName) {
    return { success: false, content: '' }
  }

  // 尝试查找同名 .lrc 文件
  const audioPath = path.join(musicRootDir, trackName)
  const lrcPath = audioPath.replace(/\.[^.]+$/, '.lrc')

  try {
    if (fs.existsSync(lrcPath)) {
      const content = fs.readFileSync(lrcPath, 'utf-8')
      return { success: true, content }
    }
  } catch (err) {
    console.error('Failed to read lyric:', err)
  }

  return { success: false, content: '' }
})

// ── v2.9.0：资料文件夹（PDF/MP4 等阅读观看）──
// v2.9.2：返回树形结构，保留原文件夹层级

interface MaterialTreeNode {
  name: string
  type: 'folder' | 'file'
  path: string // 相对路径
  children?: MaterialTreeNode[]
  url?: string
  ext?: string
  size?: number
}

function scanMaterialsFolder(root: string): MaterialTreeNode[] {
  function walk(dir: string, relPath: string): MaterialTreeNode[] {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const nodes: MaterialTreeNode[] = []
    const folders: MaterialTreeNode[] = []
    const files: MaterialTreeNode[] = []
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      const childRel = relPath ? `${relPath}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        const children = walk(full, childRel)
        if (children.length > 0) {
          folders.push({ name: entry.name, type: 'folder', path: childRel, children })
        }
      } else if (entry.isFile() && MATERIAL_EXTS.includes(path.extname(entry.name).toLowerCase())) {
        try {
          const token = newToken()
          materialsWhitelist.set(token, full)
          const stat = fs.statSync(full)
          files.push({
            name: entry.name,
            type: 'file',
            path: childRel,
            url: `kaoyan-material://${token}`,
            ext: path.extname(entry.name).toLowerCase(),
            size: stat.size
          })
        } catch {
          // 跳过异常文件
        }
      }
    }
    // 文件夹在前，文件在后，各自按名称排序
    folders.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    nodes.push(...folders, ...files)
    return nodes
  }
  materialsWhitelist.clear()
  return walk(root, '')
}

ipcMain.handle('materials:pick-folder', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory'],
    title: '选择资料文件夹'
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, canceled: true, files: [] }
  }
  const root = result.filePaths[0]
  materialsWhitelist.clear()
  materialsRootDir = root
  saveMaterialsFolder(root)
  const files = scanMaterialsFolder(root)
  return { success: true, canceled: false, files, folder: root }
})

ipcMain.handle('materials:restore-folder', async () => {
  const folderPath = loadMaterialsFolder()
  if (!folderPath || !fs.existsSync(folderPath)) {
    return { success: false, canceled: false, files: [], folder: '' }
  }
  materialsWhitelist.clear()
  materialsRootDir = folderPath
  const files = scanMaterialsFolder(folderPath)
  return { success: true, canceled: false, files, folder: folderPath }
})

ipcMain.handle('materials:list-files', async () => {
  if (!materialsRootDir || !fs.existsSync(materialsRootDir)) {
    return { success: false, files: [], folder: '' }
  }
  materialsWhitelist.clear()
  const files = scanMaterialsFolder(materialsRootDir)
  return { success: true, files, folder: materialsRootDir }
})

// v3.2.9：使用系统默认应用打开资料文件（PDF/视频等）
ipcMain.handle('materials:open-external', async (_e, token: string) => {
  try {
    if (!token || typeof token !== 'string') {
      return { success: false, message: '无效的文件标识' }
    }
    const file = materialsWhitelist.get(token)
    if (!file || !fs.existsSync(file)) {
      return { success: false, message: '文件不存在或已被移除' }
    }
    const resolved = path.resolve(file)
    if (!materialsRootDir || !resolved.startsWith(path.resolve(materialsRootDir) + path.sep)) {
      return { success: false, message: '文件路径不在资料文件夹内' }
    }
    const errorMessage = await shell.openPath(resolved)
    if (errorMessage) {
      return { success: false, message: errorMessage }
    }
    return { success: true }
  } catch (err) {
    return { success: false, message: String(err) }
  }
})

// ── v2.9.0：默认浏览器打开外部链接 ──

ipcMain.handle('open-external-url', async (_e, url: string) => {
  try {
    if (!url || !/^https?:\/\//i.test(url)) {
      return { success: false, message: '无效的URL' }
    }
    await shell.openExternal(url)
    return { success: true }
  } catch (err) {
    return { success: false, message: String(err) }
  }
})


// ── v3.6.3：云盘本地上传（本地音频文件真实上传到网易云云盘） ──
// 流程参考 Cinvin/myuserscripts 油猴脚本：check → token → NOS 分片上传 → info → status → pub

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function md5File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5')
    const rs = fs.createReadStream(filePath)
    rs.on('error', reject)
    rs.on('data', (chunk) => hash.update(chunk))
    rs.on('end', () => resolve(hash.digest('hex')))
  })
}

/** 文件名清洗：去掉非法字符，避免写入失败 */
function sanitizeFileName(name: string): string {
  return (name || '').replace(/[\\/:*?"<>|]/g, '_').trim() || 'untitled'
}

const NOS_UPLOAD_BASE = 'http://45.127.129.8/jd-musicrep-privatecloud-audio-public/'
const CLOUD_UPLOAD_CHUNK = 1024 * 1024 // 1MB 分片，与油猴脚本一致

ipcMain.handle('netease:cloud-upload-files', async () => {
  const result = await dialog.showOpenDialog({
    title: '选择要上传到云盘的音频文件',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '音频文件', extensions: ['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg'] }]
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, canceled: true, message: '用户取消' }
  }
  const total = result.filePaths.length
  const failed: string[] = []
  let successCount = 0
  const notify = (current: number, fileName: string, status: string) => {
    mainWindow?.webContents.send('netease:cloud-upload-progress', { current, total, fileName, status })
  }
  const uploadOne = async (filePath: string): Promise<boolean> => {
    const fileName = path.basename(filePath)
    const ext = (fileName.slice(fileName.lastIndexOf('.') + 1) || 'mp3').toLowerCase()
    const title = sanitizeFileName(fileName.slice(0, fileName.lastIndexOf('.')) || fileName)
    try {
      // 1. 计算 MD5
      const md5 = await md5File(filePath)
      const size = fs.statSync(filePath).size
      // 2. 检查资源是否已在云盘
      const check = await neteaseSmartRequest('/cloud/upload/check', {
        songId: 0, md5, length: size, ext, version: 1, bitrate: 128
      }) as any
      if (check.code !== 200) throw new Error('检查资源失败: ' + (check.message || check.code))
      const cloudId = check.songId ?? 0
      // 3. 获取上传令牌
      const tokenRes = await neteaseSmartRequest('/nos/token/alloc', {
        filename: title, length: size, ext, type: 'audio',
        bucket: 'jd-musicrep-privatecloud-audio-public', local: false, nos_product: 3, md5
      }) as any
      if (tokenRes.code !== 200 || !tokenRes.result) throw new Error('获取上传令牌失败: ' + (tokenRes.code ?? ''))
      const { token, objectKey, resourceId } = tokenRes.result
      // 4. 需要上传时，分片上传到 NOS
      if (check.needUpload) {
        let offset = 0
        let context: string | null = null
        while (offset < size) {
          const complete = offset + CLOUD_UPLOAD_CHUNK >= size
          let url = `${NOS_UPLOAD_BASE}${encodeURIComponent(objectKey)}?offset=${offset}&complete=${String(complete)}&version=1.0`
          if (context) url += `&context=${context}`
          const fd = fs.openSync(filePath, 'r')
          const buf = Buffer.alloc(Math.min(CLOUD_UPLOAD_CHUNK, size - offset))
          fs.readSync(fd, buf, 0, buf.length, offset)
          fs.closeSync(fd)
          const resp = await net.fetch(url, {
            method: 'POST',
            headers: { 'x-nos-token': token, 'Content-MD5': md5, 'Content-Type': 'audio/mpeg' },
            body: buf
          })
          const text = await resp.text()
          if (!resp.ok) throw new Error('上传分片失败: HTTP ' + resp.status)
          let parsed: any
          try { parsed = JSON.parse(text) } catch { throw new Error('上传分片响应异常') }
          if (complete) break
          offset = parsed.offset != null ? Number(parsed.offset) : offset + CLOUD_UPLOAD_CHUNK
          context = parsed.context || context
        }
      }
      // 5. 提交上传信息（转码中重试，最多约 60s）
      let songId = 0
      const deadline = Date.now() + 60000
      while (true) {
        const info = await neteaseSmartRequest('/upload/cloud/info/v2', {
          md5, songid: cloudId, filename: fileName, song: title, album: '', artist: '',
          bitrate: '128', resourceId
        }) as any
        if (info.code === 200) { songId = info.songId ?? 0; break }
        if (Date.now() > deadline || (info.msg && String(info.msg).includes('rep create failed'))) {
          throw new Error('提交上传信息失败: ' + (info.msg || info.code))
        }
        await sleepMs(1000) // 正在转码，继续等待
      }
      // 6. 等待音乐就绪后发布
      const readyDeadline = Date.now() + 120000
      while (true) {
        const st = await neteaseSmartRequest('/v1/cloud/music/status', { songIds: [songId] }) as any
        if (st.code !== 200) throw new Error('查询上传状态失败')
        const stItem = st.statuses && st.statuses[songId]
        if (stItem && stItem.status === 9) break
        if (stItem && stItem.status === 1) {
          if (Date.now() > readyDeadline) throw new Error('等待转码超时')
          await sleepMs((stItem.waitTime || 1) * 1000)
        } else {
          throw new Error('上传状态异常: ' + (stItem && stItem.status))
        }
      }
      // 7. 发布到云盘
      const pub = await neteaseSmartRequest('/cloud/pub/v2', { songid: songId }) as any
      if (pub.code !== 200 && pub.code !== 201) throw new Error('发布失败: ' + (pub.code ?? ''))
      return true
    } catch (e) {
      console.error('[CloudUpload]', fileName, String(e))
      notify(0, fileName, '失败: ' + String(e))
      return false
    }
  }
  for (let i = 0; i < result.filePaths.length; i++) {
    notify(i + 1, path.basename(result.filePaths[i]), '上传中...')
    const ok = await uploadOne(result.filePaths[i])
    if (ok) successCount++
    else failed.push(path.basename(result.filePaths[i]))
  }
  return { success: true, total, successCount, failCount: failed.length, failed }
})

// ── v3.6.3：云盘/歌单歌曲批量下载（一次选目录，音频 + 同目录 .lrc） ──

ipcMain.handle('netease:batch-download', async (_e, songs: Array<{ id: number; name: string; artist: string }>) => {
  if (!Array.isArray(songs) || songs.length === 0) {
    return { success: false, message: '没有可下载的歌曲' }
  }
  const dirRes = await dialog.showOpenDialog({
    title: '选择保存目录',
    properties: ['openDirectory', 'createDirectory']
  })
  if (dirRes.canceled || dirRes.filePaths.length === 0) {
    return { success: false, canceled: true, message: '用户取消' }
  }
  const dir = dirRes.filePaths[0]
  const total = songs.length
  const failed: { id: number; name: string }[] = []
  let successCount = 0
  const notify = (current: number, fileName: string, status: string) => {
    mainWindow?.webContents.send('netease:cloud-download-progress', { current, total, fileName, status })
  }
  for (let i = 0; i < songs.length; i++) {
    const song = songs[i]
    const disp = `${song.artist || ''} - ${song.name || song.id}`.replace(/^\s*-\s*/, '') || String(song.id)
    notify(i + 1, disp, '下载中...')
    try {
      // 1. 获取下载链接
      let data: any
      try {
        data = await neteaseSmartRequest('/song/enhance/download/url/v1', { id: song.id, level: 'exhigh', encodeType: 'mp3' }) as any
      } catch {
        data = await neteaseSmartRequest('/song/enhance/player/url/v1', { ids: JSON.stringify([song.id]), level: 'exhigh', encodeType: 'mp3' }) as any
      }
      const songData = (data.data && data.data[0]) || data.data
      if (!songData || !songData.url) {
        failed.push({ id: song.id, name: song.name })
        continue
      }
      const ext = (songData.type || 'mp3').toLowerCase()
      const baseName = sanitizeFileName(disp)
      const audioPath = path.join(dir, `${baseName}.${ext}`)
      const resp = await net.fetch(songData.url)
      if (!resp.ok) throw new Error('HTTP ' + resp.status)
      fs.writeFileSync(audioPath, Buffer.from(await resp.arrayBuffer()))
      // 2. 下载歌词到同目录（.lrc）
      try {
        const lrc = await neteaseSmartRequest('/song/lyric', { id: song.id, lv: -1, kv: -1, tv: -1 }) as any
        if (lrc?.lrc?.lyric) {
          fs.writeFileSync(path.join(dir, `${baseName}.lrc`), lrc.lrc.lyric, 'utf-8')
        }
      } catch { /* 歌词失败不影响主流程 */ }
      successCount++
    } catch (e) {
      console.error('[BatchDownload]', song.name, String(e))
      failed.push({ id: song.id, name: song.name })
    }
  }
  return { success: true, total, successCount, failCount: failed.length, failed, dir }
})

// ── v3.5.3：获取歌曲详细信息（用于下载时获取音质信息） ──

ipcMain.handle('netease:song-detail', async (_e, songIds: number[]) => {
  try {
    const data = await neteaseSmartRequest('/v3/song/detail', {
      c: JSON.stringify(songIds.map(id => ({ id })))
    }) as any
    return { success: true, songs: data.songs || [] }
  } catch (err) {
    return { success: false, message: String(err), songs: [] }
  }
})
// ── 数据目录管理（v2.8.0） ──

/** 查询当前数据目录 */
ipcMain.handle('data:get-dir', async () => {
  return { dir: getDataDir() }
})

/** 自定义数据目录：校验可写后迁移背景图与自动备份 */
ipcMain.handle('data:set-dir', async () => {
  const result = await dialog.showOpenDialog({
    title: '选择数据存储目录',
    properties: ['openDirectory', 'createDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, canceled: true }
  }
  const dir = result.filePaths[0]
  try {
    ensureDir(dir)
    // 写入测试：确认目录可写
    const probe = path.join(dir, '.kaoyan-probe')
    fs.writeFileSync(probe, 'ok')
    fs.unlinkSync(probe)

    const oldBg = customBgPath()
    const oldBackup = autoBackupPath()
    cachedDataDir = dir
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(DATA_DIR_CONFIG, JSON.stringify({ dir }), 'utf-8')

    // 迁移已有背景图与自动备份（同盘移动，跨盘自动降级为复制）
    if (fs.existsSync(oldBg)) {
      try { fs.renameSync(oldBg, customBgPath()) } catch { fs.copyFileSync(oldBg, customBgPath()) }
    }
    if (fs.existsSync(oldBackup)) {
      try { fs.renameSync(oldBackup, autoBackupPath()) } catch { fs.copyFileSync(oldBackup, autoBackupPath()) }
    }
    return { success: true, dir }
  } catch (err) {
    return { success: false, message: String((err as Error)?.message || err) }
  }
})

/** 在资源管理器中打开数据目录 */
ipcMain.handle('data:open-dir', async () => {
  try {
    ensureDir(getDataDir())
    await shell.openPath(getDataDir())
    return { success: true }
  } catch {
    return { success: false }
  }
})

/** 同步数据到数据目录（渲染进程定期推送全量数据快照，覆盖写入） */
ipcMain.handle('data:sync', async (_e, json: string) => {
  try {
    ensureDir(getDataDir())
    fs.writeFileSync(autoBackupPath(), json, 'utf-8')
    return { success: true, path: autoBackupPath() }
  } catch (err) {
    return { success: false, message: String((err as Error)?.message || err) }
  }
})

// 学习报告 PDF 导出（v2.7.0：隐藏窗口渲染 HTML 后 printToPDF）
ipcMain.handle('report:export-pdf', async (_event, html: string) => {
  const result = await dialog.showSaveDialog({
    title: '导出学习报告',
    defaultPath: `学习报告_${new Date().toISOString().slice(0, 10)}.pdf`,
    filters: [{ name: 'PDF 文件', extensions: ['pdf'] }]
  })

  if (result.canceled || !result.filePath) {
    return { success: false }
  }

  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } })
  try {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    // 等待图表渲染完成
    await new Promise((resolve) => setTimeout(resolve, 800))
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4'
    })
    fs.writeFileSync(result.filePath, pdf)
    return { success: true, path: result.filePath }
  } catch (err) {
    return { success: false, message: String((err as Error)?.message || err) }
  } finally {
    win.destroy()
  }
})

// 导出数据（P1 跨平台：改用系统"文档"目录下的应用子目录，不再硬编码 D 盘）
ipcMain.handle('export-data', async (_event, data: string) => {
  try {
    const exportDir = path.join(app.getPath('documents'), EXPORT_DIR_NAME)
    fs.mkdirSync(exportDir, { recursive: true })
    const fileName = `考研助手备份_${new Date().toISOString().slice(0, 10)}_${Date.now()}.json`
    const filePath = path.join(exportDir, fileName)
    fs.writeFileSync(filePath, data, 'utf-8')
    return { success: true, path: filePath }
  } catch (err) {
    // 固定目录失败时，回退到用户目录（确保功能不失效）
    try {
      const fallbackDir = app.getPath('documents')
      const fileName = `考研助手备份_${new Date().toISOString().slice(0, 10)}.json`
      const filePath = path.join(fallbackDir, fileName)
      fs.writeFileSync(filePath, data, 'utf-8')
      return { success: true, path: filePath, fallback: true }
    } catch (e2) {
      return { success: false, message: String((e2 as Error)?.message || e2) }
    }
  }
})

// 导入数据
ipcMain.handle('import-data', async () => {
  const result = await dialog.showOpenDialog({
    title: '导入备份数据',
    filters: [{ name: 'JSON 文件', extensions: ['json'] }],
    properties: ['openFile']
  })

  if (!result.canceled && result.filePaths.length > 0) {
    const content = fs.readFileSync(result.filePaths[0], 'utf-8')
    return { success: true, data: content }
  }
  return { success: false }
})

// ── 开机自启动（P1 跨平台：Windows 注册表 / macOS LaunchAgent / Linux autostart）──
const AUTO_LAUNCH_REG_PATH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const AUTO_LAUNCH_REG_NAME = '11408考研助手'

/** macOS LaunchAgent plist 路径 */
function macLaunchAgentPath(): string {
  return path.join(app.getPath('home'), 'Library', 'LaunchAgents', 'com.kaoyan.helper.plist')
}

/** Linux XDG autostart 桌面项路径 */
function linuxAutostartPath(): string {
  return path.join(app.getPath('home'), '.config', 'autostart', 'com.kaoyan.helper.desktop')
}

/** 非 Windows 平台的后备实现：写入启动项文件后读回校验 */
function setAutoLaunchFallback(enabled: boolean): { success: boolean; enabled: boolean; message?: string } {
  try {
    if (process.platform === 'darwin') {
      const plist = macLaunchAgentPath()
      if (enabled) {
        fs.mkdirSync(path.dirname(plist), { recursive: true })
        fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.kaoyan.helper</string>
  <key>ProgramArguments</key>
  <array><string>${process.execPath}</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
`, 'utf-8')
      } else {
        fs.rmSync(plist, { force: true })
      }
      return { success: true, enabled }
    }
    if (process.platform === 'linux') {
      const desktop = linuxAutostartPath()
      if (enabled) {
        fs.mkdirSync(path.dirname(desktop), { recursive: true })
        fs.writeFileSync(desktop, `[Desktop Entry]
Type=Application
Name=11408考研助手
Exec="${process.execPath}"
X-GNOME-Autostart-enabled=true
`, 'utf-8')
      } else {
        fs.rmSync(desktop, { force: true })
      }
      return { success: true, enabled }
    }
    return { success: false, enabled, message: '当前平台不支持开机自启' }
  } catch (err) {
    return { success: false, enabled: !enabled, message: String(err) }
  }
}

ipcMain.handle('set-auto-launch', async (_event, enabled: boolean) => {
  try {
    // 方式1：优先使用 Electron API
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: process.execPath,
      args: []
    })
    // 验证是否设置成功
    const settings = app.getLoginItemSettings()
    if (settings.openAtLogin === enabled) {
      return { success: true, enabled }
    }
    // 方式2：Windows 走注册表；macOS/Linux 写启动项文件
    if (process.platform === 'win32') {
      const { execSync } = require('child_process')
      if (enabled) {
        const exePath = `"${process.execPath}"`
        execSync(`reg add "${AUTO_LAUNCH_REG_PATH}" /v "${AUTO_LAUNCH_REG_NAME}" /t REG_SZ /d ${exePath} /f`)
      } else {
        try {
          execSync(`reg delete "${AUTO_LAUNCH_REG_PATH}" /v "${AUTO_LAUNCH_REG_NAME}" /f`)
        } catch { /* 键不存在也视为成功 */ }
      }
      return { success: true, enabled }
    }
    return setAutoLaunchFallback(enabled)
  } catch (err) {
    return { success: false, enabled: !enabled, message: String(err) }
  }
})

// 开机自启动 - 查询状态
ipcMain.handle('get-auto-launch', async () => {
  try {
    const settings = app.getLoginItemSettings()
    if (settings.openAtLogin) {
      return { enabled: true }
    }
    // 备用：Windows 查注册表；macOS/Linux 查启动项文件
    if (process.platform === 'win32') {
      const { execSync } = require('child_process')
      try {
        const result = execSync(`reg query "${AUTO_LAUNCH_REG_PATH}" /v "${AUTO_LAUNCH_REG_NAME}"`, { encoding: 'utf-8' })
        if (result.includes(AUTO_LAUNCH_REG_NAME)) {
          return { enabled: true }
        }
      } catch { /* 键不存在 */ }
    } else if (process.platform === 'darwin') {
      return { enabled: fs.existsSync(macLaunchAgentPath()) }
    } else if (process.platform === 'linux') {
      return { enabled: fs.existsSync(linuxAutostartPath()) }
    }
    return { enabled: false }
  } catch {
    return { enabled: false }
  }
})

// 自定义背景 - 选择图片并应用（复制到数据目录固定文件）
ipcMain.handle('set-custom-bg', async () => {
  const result = await dialog.showOpenDialog({
    title: '选择浅色背景图片',
    filters: [{ name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    properties: ['openFile']
  })

  if (result.canceled || result.filePaths.length === 0) {
    return { success: false }
  }

  try {
    ensureDir(getDataDir())
    fs.copyFileSync(result.filePaths[0], customBgPath())
    return { success: true }
  } catch {
    return { success: false }
  }
})

// 自定义背景 - 恢复默认
ipcMain.handle('clear-custom-bg', async () => {
  try {
    if (fs.existsSync(customBgPath())) {
      fs.unlinkSync(customBgPath())
    }
    return { success: true }
  } catch {
    return { success: false }
  }
})

// 自定义背景 - 查询是否启用
ipcMain.handle('get-custom-bg', async () => {
  return { enabled: fs.existsSync(customBgPath()) }
})

// ── 应用更新（v2.6.7：设置页检测更新/更新应用） ──

ipcMain.handle('updater:check', async () => {
  try {
    // 开发环境无打包产物，electron-updater 会抛错，这里捕获并返回提示
    const result = await autoUpdater.checkForUpdates()
    return { success: true, version: result?.updateInfo?.version || null }
  } catch (err) {
    return { success: false, message: String((err as Error)?.message || err) }
  }
})

ipcMain.handle('updater:download', async () => {
  try {
    await autoUpdater.downloadUpdate()
    return { success: true }
  } catch (err) {
    return { success: false, message: String((err as Error)?.message || err) }
  }
})

ipcMain.handle('updater:install', async () => {
  // 退出并安装已下载的更新
  autoUpdater.quitAndInstall()
  return { success: true }
})

// 打开 GitHub 项目地址
ipcMain.handle('open-github', async () => {
  await shell.openExternal(GITHUB_REPO_URL)
  return { success: true }
})
