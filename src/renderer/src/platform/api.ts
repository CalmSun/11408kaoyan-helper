/**
 * 旧版扁平 API 适配器（P0 过渡层）
 *
 * 背景：v3.6.8 的渲染层有 8 个文件、约 78 处直接调用 `window.electronAPI.xxx`。
 * 为把回归面压到最小，这里提供一个"方法名完全一致"的扁平对象，
 * 内部转发给平台契约 platform（分组实现），渲染层只改一行引用即可跨端。
 *
 * 后续可逐步把调用点改为 `platform.data.exportData(...)` 这类分组写法；
 * 在那之前，nativeApi 就是唯一的平台入口。
 */

import platform from './index'

export const nativeApi = {
  // ── 数据 ──
  exportData: (d: string) => platform.data.exportData(d),
  importData: () => platform.data.importData(),
  getDataDir: () => platform.data.getDataDir(),
  setDataDir: () => platform.data.setDataDir(),
  openDataDir: () => platform.data.openDataDir(),
  syncDataToDir: (j: string) => platform.data.syncDataToDir(j),
  setCustomBg: () => platform.data.setCustomBg(),
  clearCustomBg: () => platform.data.clearCustomBg(),
  getCustomBg: () => platform.data.getCustomBg(),

  // ── 窗口 ──
  windowMinimize: () => platform.window.minimize(),
  windowToggleMaximize: () => platform.window.toggleMaximize(),
  windowCloseToTray: () => platform.window.closeToTray(),
  setFullscreen: (on: boolean) => platform.window.setFullscreen(on),

  // ── 应用 ──
  checkUpdate: () => platform.app.checkUpdate(),
  downloadUpdate: () => platform.app.downloadUpdate(),
  installUpdate: () => platform.app.installUpdate(),
  onUpdateEvent: (cb: (c: string, p?: unknown) => void) => platform.app.onUpdateEvent(cb),
  openGithub: () => platform.app.openGithub(),
  openExternalUrl: (u: string) => platform.app.openExternalUrl(u),
  setAutoLaunch: (e: boolean) => platform.app.setAutoLaunch(e),
  getAutoLaunch: () => platform.app.getAutoLaunch(),
  exportReportPdf: (h: string) => platform.app.exportReportPdf(h),

  // ── 音乐 ──
  pickMusicFolder: () => platform.music.pickFolder(),
  restoreMusicFolder: () => platform.music.restoreFolder(),
  readLyric: (t: string) => platform.music.readLyric(t),
  setDesktopLyrics: (o: boolean) => platform.music.setDesktopLyrics(o),
  getDesktopLyrics: () => platform.music.getDesktopLyrics(),
  getLyricConfig: () => platform.music.getLyricConfig(),
  setLyricConfig: (p: Record<string, unknown>) => platform.music.setLyricConfig(p),
  sendLyricLine: (p: { line: string; next?: string; title?: string; playing?: boolean }) => platform.music.sendLyricLine(p),
  syncTrayMusic: (s: { hasTrack: boolean; playing: boolean; shuffle: boolean; title: string; desktopLyric?: boolean }) => platform.music.syncTrayMusic(s),
  onTrayMusicCommand: (cb: (c: string) => void) => platform.music.onTrayMusicCommand(cb),

  // ── 资料 ──
  pickMaterialsFolder: () => platform.materials.pickFolder(),
  restoreMaterialsFolder: () => platform.materials.restoreFolder(),
  listMaterialsFiles: () => platform.materials.listFiles(),
  openMaterialsExternal: (t: string) => platform.materials.openExternal(t),
  getAssetsBaseUrl: () => platform.materials.getAssetsBaseUrl(),

  // ── 天气 ──
  weatherCurrent: (id: string) => platform.weather.current(id),
  weatherSearch: (n: string) => platform.weather.search(n),

  // ── 网易云（动态透传，方法名与 IPC 通道一致） ──
  ...new Proxy({} as Record<string, (...a: any[]) => Promise<any>>, {
    get(_t, prop: string) {
      if (typeof prop !== 'string') return undefined
      const fixed = nativeApi as unknown as Record<string, unknown>
      if (prop in fixed) return fixed[prop]
      return (...args: unknown[]) => (platform.netease as any)[prop](...args)
    }
  })
} as unknown as ElectronAPI

export default nativeApi
