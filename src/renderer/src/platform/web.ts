/**
 * 非 Electron 环境的兜底实现（浏览器 / 尚未接入原生能力的移动壳）
 *
 * 原则：能降级的降级（如文件夹选择 → 文件多选），不能降级的显式拒绝，
 * 让 UI 走到既有的"当前环境不支持"提示分支，而不是静默失败。
 */

import type { PlatformBridge, PlatformCapabilities, LyricWinConfig, MusicPickResult, MaterialsPickResult } from './types'

const unsupported = (what: string) => async (): Promise<never> => {
  throw new Error(`当前环境不支持${what}`)
}

const noop = () => { /* no-op */ }

export const webCapabilities: PlatformCapabilities = {
  windowControls: false,
  tray: false,
  desktopLyrics: 'inline',
  autoLaunch: false,
  inAppUpdate: false,
  folderPicker: true,
  netease: false,
  reportPdf: false
}

function pickFilesViaInput(accept: string, multiple = true): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.onchange = () => resolve(Array.from(input.files || []))
    input.oncancel = () => resolve([])
    input.click()
  })
}

export function createWebBridge(): PlatformBridge {
  return {
    kind: 'web',
    capabilities: webCapabilities,

    data: {
      exportData: async (d: string) => {
        const blob = new Blob([d], { type: 'application/json' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = `考研助手备份_${new Date().toISOString().slice(0, 10)}.json`
        a.click()
        URL.revokeObjectURL(a.href)
        return { success: true, path: a.download }
      },
      importData: async () => {
        const files = await pickFilesViaInput('application/json', false)
        if (!files.length) return { success: false }
        return { success: true, data: await files[0].text() }
      },
      getDataDir: async () => ({ dir: '浏览器下载目录' }),
      setDataDir: unsupported('自定义数据目录'),
      openDataDir: unsupported('打开数据目录'),
      syncDataToDir: unsupported('同步到指定目录'),
      setCustomBg: unsupported('自定义背景'),
      clearCustomBg: async () => ({ success: false }),
      getCustomBg: async () => ({ enabled: false })
    },

    window: {
      minimize: noop,
      toggleMaximize: noop,
      closeToTray: noop,
      setFullscreen: (on: boolean) => {
        if (on) document.documentElement.requestFullscreen?.()
        else document.exitFullscreen?.()
      }
    },

    app: {
      checkUpdate: async () => ({ success: false, message: '当前环境不支持在线更新' }),
      downloadUpdate: async () => ({ success: false, message: '当前环境不支持在线更新' }),
      installUpdate: async () => ({ success: false }),
      onUpdateEvent: noop,
      openGithub: async () => {
        window.open('https://github.com/CalmSun/11408kaoyan-helper', '_blank')
        return { success: true }
      },
      openExternalUrl: async (url: string) => {
        if (!/^https?:\/\//i.test(url)) return { success: false, message: '无效的URL' }
        window.open(url, '_blank')
        return { success: true }
      },
      setAutoLaunch: async () => ({ success: false, enabled: false }),
      getAutoLaunch: async () => ({ enabled: false }),
      exportReportPdf: unsupported('导出 PDF 报告')
    },

    music: {
      pickFolder: async (): Promise<MusicPickResult> => {
        const files = await pickFilesViaInput('audio/*')
        if (!files.length) return { success: false, canceled: true }
        return {
          success: true,
          files: files.map(f => ({ name: f.name, url: URL.createObjectURL(f) }))
        }
      },
      restoreFolder: async () => ({ success: false }),
      pickFiles: async (): Promise<MusicPickResult> => {
        const files = await pickFilesViaInput('audio/*')
        if (!files.length) return { success: false, canceled: true }
        return { success: true, files: files.map(f => ({ name: f.name, url: URL.createObjectURL(f) })) }
      },
      readLyric: async () => ({ success: false, content: '' }),
      setDesktopLyrics: async () => ({ success: false, visible: false }),
      getDesktopLyrics: async () => false,
      getLyricConfig: async (): Promise<LyricWinConfig> => ({
        fontSize: 24, color: '#ffffff', opacity: 1, align: 'center',
        showTranslation: true, showNext: false, locked: false
      }),
      setLyricConfig: async (p) => ({ fontSize: 24, color: '#ffffff', opacity: 1, align: 'center', showTranslation: true, showNext: false, locked: false, ...p }) as LyricWinConfig,
      sendLyricLine: noop,
      syncTrayMusic: noop,
      onTrayMusicCommand: noop
    },

    materials: {
      pickFolder: async (): Promise<MaterialsPickResult> => {
        const files = await pickFilesViaInput('.pdf,.mp4,.mp3,.txt,.doc,.docx,.ppt,.pptx,.xls,.xlsx,image/*')
        if (!files.length) return { success: false, canceled: true }
        return {
          success: true,
          folder: '（浏览器选择）',
          files: files.map(f => ({
            name: f.name,
            type: 'file' as const,
            path: f.name,
            url: URL.createObjectURL(f),
            ext: '.' + (f.name.split('.').pop() || '').toLowerCase(),
            size: f.size
          }))
        }
      },
      restoreFolder: async () => ({ success: false }),
      listFiles: async () => ({ success: false }),
      openExternal: unsupported('用系统默认应用打开'),
      getAssetsBaseUrl: async () => ''
    },

    weather: {
      current: unsupported('天气（需主进程代理绕过 CORS）'),
      search: unsupported('天气城市搜索')
    },

    netease: new Proxy({} as Record<string, (...a: any[]) => any>, {
      get() {
        return async () => ({ success: false, message: '当前环境不支持网易云音乐接口' })
      }
    })
  }
}
