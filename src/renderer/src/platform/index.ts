/**
 * 平台适配层入口（P0 解耦）
 *
 * 设计目标：
 * - 渲染层只依赖 `platform`，不再直接读 `window.electronAPI`
 * - 桌面端（Electron）实现与 v3.6.8 行为完全一致，迁移零回归
 * - 移动端（Capacitor）后续提供同接口实现，差异收敛在本目录
 *
 * 用法：
 *   import { platform } from '@/platform'
 *   if (platform.capabilities.windowControls) platform.window.minimize()
 */

import type { PlatformBridge } from './types'
import { createElectronBridge } from './electron'
import { createCapacitorBridge } from './capacitor'
import { createWebBridge } from './web'

export type {
  PlatformBridge,
  PlatformCapabilities,
  DesktopPlatform,
  MusicPickResult,
  MaterialsPickResult,
  MaterialNode,
  LyricWinConfig
} from './types'

/** 运行时探测：当前是否运行在 Electron 壳内 */
export const isElectron =
  typeof window !== 'undefined' &&
  typeof (window as unknown as { electronAPI?: unknown }).electronAPI === 'object' &&
  (window as unknown as { electronAPI?: unknown }).electronAPI !== null

/** 当前平台标识，用于 UI 差异化（移动端隐藏托盘/窗口按钮等） */
export const platformKind: 'electron' | 'capacitor' | 'web' = isElectron
  ? 'electron'
  : typeof (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform === 'function' &&
      (window as unknown as { Capacitor: { isNativePlatform: () => boolean } }).Capacitor.isNativePlatform()
    ? 'capacitor'
    : 'web'

/** 按运行时选择实现：桌面走 IPC，移动壳走 Capacitor 插件，纯浏览器走降级实现 */
export const platform: PlatformBridge =
  platformKind === 'electron'
    ? createElectronBridge()
    : platformKind === 'capacitor'
      ? createCapacitorBridge()
      : createWebBridge()

export default platform
