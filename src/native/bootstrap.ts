import { Capacitor } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'
import { App as CapApp } from '@capacitor/app'
import { bootStores } from './stores'
import { seedPreset } from './service'
import { buildApi } from './api'
import { setImmersive } from './shell'
import { danmakuBase } from './danmaku'

let booted = false

/**
 * 弹幕服务预热。
 *
 * 电视版不打包 Node，弹幕走家里 PC 的 danmu-api（局域网 9322，PC 上 9322→9321 转发）。
 * 这里开机先探一遍，只写日志、不阻塞渲染；真正请求时 danmaku.ts 自己还会重试。
 */
function warmDanmaku(): void {
  if (!Capacitor.isNativePlatform()) return
  const base = danmakuBase()
  let n = 0
  const probe = async (): Promise<void> => {
    n++
    try {
      // 拿不到数据没关系，只要有 HTTP 响应就说明服务在
      const res = await fetch(`${base}/api/cache/animes`, { method: 'GET' })
      console.log(`[danmu] ${base} 就绪（第 ${n} 次探测，HTTP ${res.status}）`)
      return
    } catch {
      if (n < 6) window.setTimeout(() => void probe(), 1500)
      else console.warn(`[danmu] ${base} 连不上，弹幕会退到备用地址或等下次进播放页再试`)
    }
  }
  window.setTimeout(() => void probe(), 600)
}

async function setupNative(): Promise<void> {
  // 深色底 → 状态栏用浅色图标（Style.Light 才是"深底配白图标"）
  try {
    await StatusBar.setOverlaysWebView({ overlay: true })
    await StatusBar.setStyle({ style: Style.Light })
  } catch (err) {
    console.warn('[native] 状态栏设置失败', err)
  }
  // 系统返回键：交给页面自己处理（P3 接路由后退），这里先只兜住「首页不退出」
  try {
    CapApp.addListener('backButton', ({ canGoBack }) => {
      if (canGoBack) window.history.back()
      else CapApp.exitApp()
    })
  } catch {
    /* 插件缺失不影响主流程 */
  }
  // 渲染层（Player 页）通过这个桥切换系统栏显隐：播放时收起，退出播放恢复
  ;(window as unknown as { __setImmersive: (on: boolean) => void }).__setImmersive = (on) => {
    void setImmersive(on)
  }
  // 安全区自检：看原生有没有把系统栏高度传进来（排查任务栏遮挡时用）
  window.setTimeout(() => {
    const css = getComputedStyle(document.documentElement)
    console.log(
      `[inset] top=${css.getPropertyValue('--inset-top').trim()} bottom=${css.getPropertyValue('--inset-bottom').trim()} left=${css.getPropertyValue('--inset-left').trim()} right=${css.getPropertyValue('--inset-right').trim()}`
    )
  }, 3000)
}

/** 必须先 await 它，再渲染 React */
export async function bootstrap(): Promise<void> {
  if (booted) return
  booted = true
  await bootStores()
  seedPreset()
  ;(window as unknown as { api: Window['api'] }).api = buildApi()
  if (Capacitor.isNativePlatform()) {
    await setupNative()
    warmDanmaku()
  }
}
