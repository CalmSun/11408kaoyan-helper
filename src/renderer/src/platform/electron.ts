/**
 * Electron 桌面端实现（P0）
 *
 * 直接把既有的 window.electronAPI 包成平台契约。
 * 方法名、参数、返回结构与 v3.6.8 一一对应，行为零改动。
 */

import type {
  PlatformBridge,
  PlatformCapabilities,
  LyricWinConfig,
  MusicPickResult,
  MaterialsPickResult
} from './types'

type RawApi = Record<string, any>

function raw(): RawApi {
  return ((typeof window !== 'undefined' && (window as any).electronAPI) || {}) as RawApi
}

/** 桌面端能力全开；未实现的方法同样以 no-op 兜底，避免 UI 崩溃 */
export const desktopCapabilities: PlatformCapabilities = {
  windowControls: true,
  tray: true,
  desktopLyrics: 'window',
  autoLaunch: true,
  inAppUpdate: true,
  folderPicker: true,
  netease: true,
  reportPdf: true
}

export function createElectronBridge(): PlatformBridge {
  const call = <T>(name: string, ...args: unknown[]): Promise<T> => {
    const fn = raw()[name]
    if (typeof fn !== 'function') return Promise.reject(new Error(`electronAPI.${name} is not available`))
    return fn(...args) as Promise<T>
  }
  const send = (name: string, ...args: unknown[]): void => {
    const fn = raw()[name]
    if (typeof fn === 'function') fn(...args)
  }
  const on = (name: string, cb: (...a: any[]) => void): void => {
    const fn = raw()[name]
    if (typeof fn === 'function') fn(cb)
  }

  return {
    kind: 'electron',
    capabilities: desktopCapabilities,

    data: {
      exportData: (d) => call('exportData', d),
      importData: () => call('importData'),
      getDataDir: () => call('getDataDir'),
      setDataDir: () => call('setDataDir'),
      openDataDir: () => call('openDataDir'),
      syncDataToDir: (j) => call('syncDataToDir', j),
      setCustomBg: () => call('setCustomBg'),
      clearCustomBg: () => call('clearCustomBg'),
      getCustomBg: () => call('getCustomBg')
    },

    window: {
      minimize: () => send('windowMinimize'),
      toggleMaximize: () => send('windowToggleMaximize'),
      closeToTray: () => send('windowCloseToTray'),
      setFullscreen: (on2) => send('setFullscreen', on2)
    },

    app: {
      checkUpdate: () => call('checkUpdate'),
      downloadUpdate: () => call('downloadUpdate'),
      installUpdate: () => call('installUpdate'),
      onUpdateEvent: (cb) => on('onUpdateEvent', cb),
      openGithub: () => call('openGithub'),
      openExternalUrl: (u) => call('openExternalUrl', u),
      setAutoLaunch: (e) => call('setAutoLaunch', e),
      getAutoLaunch: () => call('getAutoLaunch'),
      exportReportPdf: (h) => call('exportReportPdf', h)
    },

    music: {
      pickFolder: () => call<MusicPickResult>('pickMusicFolder'),
      restoreFolder: () => call<MusicPickResult>('restoreMusicFolder'),
      // 桌面端"选择文件"复用文件夹选择（v3.6.8 无独立文件选择 IPC）
      pickFiles: () => call<MusicPickResult>('pickMusicFolder'),
      readLyric: (t) => call('readLyric', t),
      setDesktopLyrics: (o) => call('setDesktopLyrics', o),
      getDesktopLyrics: () => call('getDesktopLyrics'),
      getLyricConfig: () => call<LyricWinConfig>('getLyricConfig'),
      setLyricConfig: (p) => call<LyricWinConfig>('setLyricConfig', p),
      sendLyricLine: (p) => send('sendLyricLine', p),
      syncTrayMusic: (s) => send('syncTrayMusic', s),
      onTrayMusicCommand: (cb) => on('onTrayMusicCommand', cb)
    },

    materials: {
      pickFolder: () => call<MaterialsPickResult>('pickMaterialsFolder'),
      restoreFolder: () => call<MaterialsPickResult>('restoreMaterialsFolder'),
      listFiles: () => call<MaterialsPickResult>('listMaterialsFiles'),
      openExternal: (t) => call('openMaterialsExternal', t),
      getAssetsBaseUrl: () => call('getAssetsBaseUrl')
    },

    weather: {
      current: (id) => call('weatherCurrent', id),
      search: (n) => call('weatherSearch', n)
    },

    // 网易云 30+ 方法保持动态透传：移动端可整体替换为另一套实现
    netease: new Proxy({} as Record<string, (...a: any[]) => any>, {
      get(_t, prop: string) {
        return (...args: unknown[]) => call(prop, ...args)
      }
    })
  }
}
