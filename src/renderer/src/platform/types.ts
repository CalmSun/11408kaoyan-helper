/**
 * 平台能力契约。
 *
 * 命名原则：与既有 electronAPI 的方法名/返回结构保持一致，
 * 以降低 P0 迁移的回归面；仅按能力域做了分组。
 */

export interface MaterialNode {
  name: string
  type: 'folder' | 'file'
  path: string
  children?: MaterialNode[]
  url?: string
  ext?: string
  size?: number
}

export interface LyricWinConfig {
  fontSize: number
  color: string
  opacity: number
  align: 'left' | 'center' | 'right'
  showTranslation: boolean
  showNext: boolean
  locked: boolean
}

export interface MusicPickResult {
  success: boolean
  canceled?: boolean
  files?: { name: string; url: string }[]
  message?: string
}

export interface MaterialsPickResult {
  success: boolean
  canceled?: boolean
  files?: MaterialNode[]
  folder?: string
  message?: string
}

/**
 * 能力开关：UI 据此决定是否渲染托盘/窗口按钮/桌面歌词/自启等入口。
 * 未列出的能力默认为 true（桌面端全量）。
 */
export interface PlatformCapabilities {
  /** 最小化/最大化/关闭到托盘（移动端为 false） */
  windowControls: boolean
  /** 系统托盘（移动端为 false） */
  tray: boolean
  /** 桌面歌词悬浮窗（移动端降级为应用内悬浮层，标记为 'inline'） */
  desktopLyrics: 'window' | 'inline' | false
  /** 开机自启（iOS 恒为 false） */
  autoLaunch: boolean
  /** 应用内更新（移动端走应用商店，为 false） */
  inAppUpdate: boolean
  /** 本地文件夹选择（移动端为 SAF/文件选择器） */
  folderPicker: boolean
  /** 网易云音乐代理（移动端默认关闭，需用户显式开启） */
  netease: boolean
  /** 学习报告导出 PDF */
  reportPdf: boolean
}

export type DesktopPlatform = 'win32' | 'darwin' | 'linux' | 'android' | 'ios' | 'web'

export interface PlatformBridge {
  kind: 'electron' | 'capacitor' | 'web'
  capabilities: PlatformCapabilities

  data: {
    exportData(data: string): Promise<{ success: boolean; path?: string; message?: string }>
    importData(): Promise<{ success: boolean; data?: string }>
    getDataDir(): Promise<{ dir: string }>
    setDataDir(): Promise<{ success: boolean; canceled?: boolean; dir?: string; message?: string }>
    openDataDir(): Promise<{ success: boolean }>
    syncDataToDir(json: string): Promise<{ success: boolean; path?: string; message?: string }>
    setCustomBg(): Promise<{ success: boolean }>
    clearCustomBg(): Promise<{ success: boolean }>
    getCustomBg(): Promise<{ enabled: boolean }>
  }

  window: {
    minimize(): void
    toggleMaximize(): void
    closeToTray(): void
    setFullscreen(on: boolean): void
  }

  app: {
    checkUpdate(): Promise<{ success: boolean; version?: string | null; message?: string }>
    downloadUpdate(): Promise<{ success: boolean; message?: string }>
    installUpdate(): Promise<{ success: boolean }>
    onUpdateEvent(cb: (channel: string, payload?: unknown) => void): void
    openGithub(): Promise<{ success: boolean }>
    openExternalUrl(url: string): Promise<{ success: boolean; message?: string }>
    setAutoLaunch(enabled: boolean): Promise<{ success: boolean; enabled: boolean }>
    getAutoLaunch(): Promise<{ enabled: boolean }>
    exportReportPdf(html: string): Promise<{ success: boolean; path?: string; message?: string }>
  }

  music: {
    pickFolder(): Promise<MusicPickResult>
    restoreFolder(): Promise<MusicPickResult>
    pickFiles(): Promise<MusicPickResult>
    readLyric(trackName: string): Promise<{ success: boolean; content: string }>
    setDesktopLyrics(on: boolean): Promise<{ success: boolean; visible: boolean }>
    getDesktopLyrics(): Promise<boolean>
    getLyricConfig(): Promise<LyricWinConfig>
    setLyricConfig(patch: Partial<LyricWinConfig>): Promise<LyricWinConfig>
    sendLyricLine(payload: { line: string; next?: string; title?: string; playing?: boolean }): void
    syncTrayMusic(state: { hasTrack: boolean; playing: boolean; shuffle: boolean; title: string; desktopLyric?: boolean }): void
    onTrayMusicCommand(cb: (command: string) => void): void
  }

  materials: {
    pickFolder(): Promise<MaterialsPickResult>
    restoreFolder(): Promise<MaterialsPickResult>
    listFiles(): Promise<MaterialsPickResult>
    openExternal(token: string): Promise<{ success: boolean; message?: string }>
    getAssetsBaseUrl(): Promise<string>
  }

  weather: {
    current(cityId: string): Promise<{ success: boolean; data?: Record<string, string>; message?: string }>
    search(name: string): Promise<{ success: boolean; results?: { id: string; name: string; province: string }[]; message?: string }>
  }

  netease: Record<string, (...args: any[]) => any>
}
