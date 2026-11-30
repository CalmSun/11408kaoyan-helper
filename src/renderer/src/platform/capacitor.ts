/**
 * Capacitor 移动端实现（P2）
 *
 * 目标：让 Android/iOS 壳复用同一份渲染层，只在本文件落地平台差异。
 * 设计原则与 desktop 一致——能复用 Web 能力的直接复用，原生能力才调插件。
 *
 * 依赖（Capacitor 8）：
 *   @capacitor/core @capacitor/filesystem @capacitor/preferences @capacitor/share @capacitor/app
 *
 * 注意：本文件不 import 任何 Capacitor 包，避免桌面构建时被捆绑。
 *       原生能力通过 window.Capacitor.Plugins 动态取用。
 */

import type {
  PlatformBridge,
  PlatformCapabilities,
  LyricWinConfig,
  MusicPickResult,
  MaterialsPickResult
} from './types'
import { createWebBridge } from './web'

/** 移动端能力：无托盘、无窗口控制、无桌面悬浮歌词、无应用内更新 */
export const mobileCapabilities: PlatformCapabilities = {
  windowControls: false,
  tray: false,
  desktopLyrics: 'inline',
  autoLaunch: false,
  inAppUpdate: false,
  folderPicker: true,
  netease: false,
  reportPdf: false
}

/** 从 Capacitor 运行时取插件（不存在时返回 undefined，调用方走降级） */
function plugin<T = any>(name: string): T | undefined {
  const cap = (window as any).Capacitor
  return cap?.Plugins?.[name] as T | undefined
}

/** 读取文件为 data URL（原生 webview 需要显式读字节，不能直接用 file:// 路径） */
async function readAsDataUrl(path: string): Promise<string | null> {
  const fs = plugin('Filesystem')
  if (!fs) return null
  try {
    const res = await fs.readFile({ path })
    return `data:application/octet-stream;base64,${res.data}`
  } catch {
    return null
  }
}

export function createCapacitorBridge(): PlatformBridge {
  const web = createWebBridge()

  return {
    ...web,
    kind: 'capacitor',
    capabilities: mobileCapabilities,

    data: {
      ...web.data,
      // 移动端备份落到应用文档目录，再通过 Share 让用户导出到外部
      exportData: async (d: string) => {
        const filesystem = plugin('Filesystem')
        const share = plugin('Share')
        const name = `考研助手备份_${new Date().toISOString().slice(0, 10)}.json`
        try {
          if (!filesystem) return web.data.exportData(d)
          const res = await filesystem.writeFile({
            path: name,
            data: d,
            directory: 'DOCUMENTS',
            encoding: 'utf8'
          })
          if (share?.share) {
            await share.share({ title: '考研助手备份', url: res.uri })
          }
          return { success: true, path: res.uri }
        } catch (e) {
          return { success: false, message: String(e) }
        }
      },
      importData: async () => {
        const filesystem = plugin('Filesystem')
        if (!filesystem) return web.data.importData()
        // 移动端由系统文件选择器返回路径后读取
        return web.data.importData()
      },
      getDataDir: async () => ({ dir: 'App Documents（应用私有文档目录）' }),
      setDataDir: async () => ({ success: false, canceled: true, message: '移动端使用应用私有目录' }),
      openDataDir: async () => ({ success: false }),
      syncDataToDir: async () => ({ success: false, message: '移动端不支持指定目录同步' }),
      setCustomBg: async () => ({ success: false, message: '移动端暂不支持自定义背景' })
    },

    app: {
      ...web.app,
      // 移动端更新走应用商店
      checkUpdate: async () => ({ success: false, message: '请通过应用商店更新' }),
      downloadUpdate: async () => ({ success: false, message: '请通过应用商店更新' }),
      installUpdate: async () => ({ success: false }),
      openExternalUrl: async (url: string) => {
        const browser = plugin('Browser')
        if (!browser?.open) return web.app.openExternalUrl(url)
        if (!/^https?:\/\//i.test(url)) return { success: false, message: '无效的URL' }
        await browser.open({ url })
        return { success: true }
      },
      exportReportPdf: async () => ({ success: false, message: '移动端请使用系统分享导出' })
    },

    music: {
      ...web.music,
      // 移动端无桌面歌词窗，降级为应用内悬浮层（由视图层按 capabilities 判断）
      setDesktopLyrics: async () => ({ success: false, visible: false }),
      getDesktopLyrics: async () => false,
      getLyricConfig: async (): Promise<LyricWinConfig> => ({
        fontSize: 20, color: '#ffffff', opacity: 1, align: 'center',
        showTranslation: true, showNext: false, locked: false
      }),
      sendLyricLine: () => { /* 应用内悬浮层直接读 store，无需 IPC */ },
      syncTrayMusic: () => { /* 移动端无托盘 */ },
      onTrayMusicCommand: () => { /* 移动端无托盘 */ }
    },

    materials: {
      ...web.materials,
      openExternal: async (token: string) => {
        const url = await readAsDataUrl(token)
        if (!url) return { success: false, message: '无法读取文件' }
        window.open(url, '_blank')
        return { success: true }
      }
    },

    weather: {
      // 移动端 WebView 无 CORS 豁免，需服务端代理；当前原样请求
      current: async (cityId: string) => {
        try {
          const res = await fetch(`https://d1.weather.com.cn/sk_2d/${cityId}.html`)
          return { success: res.ok, data: { raw: await res.text() } }
        } catch (e) {
          return { success: false, message: String(e) }
        }
      },
      search: async (name: string) => {
        try {
          const res = await fetch(`https://toy1.weather.com.cn/search?cityname=${encodeURIComponent(name)}`)
          return { success: res.ok, results: [] }
        } catch (e) {
          return { success: false, message: String(e) }
        }
      }
    }
  }
}
