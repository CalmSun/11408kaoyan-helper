import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Capacitor 移动端配置（P2）
 *
 * webDir 直接复用桌面端渲染层产物 dist/renderer —— 桌面与移动共享同一份前端代码。
 * 平台实现差异收敛在 src/renderer/src/platform/ 下，视图代码零改动。
 */
const config: CapacitorConfig = {
  appId: 'com.kaoyan.helper',
  appName: '11408考研助手',
  webDir: 'dist/renderer',
  // 移动端不支持自定义协议，pdf.js 资源走内置资源服务
  server: {
    androidScheme: 'https'
  },
  android: {
    allowMixedContent: true,
    // 素材/音乐需读取用户选择的文件，开启文件访问
    webContentsDebuggingEnabled: false
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 800,
      backgroundColor: '#0f1115'
    }
  }
}

export default config
