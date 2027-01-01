import { Capacitor, registerPlugin } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'
import { App as CapApp } from '@capacitor/app'
import { bootStores, getSettings } from './stores'
import { ensureInternalCatPaw, seedPreset } from './service'
import { buildApi } from './api'
import { setImmersive } from './shell'
import { bootSync } from './cloudSync'
import { bootPrivacy } from './privacy'
import { bootLocal } from './localMedia'
import { bootDownloads } from './downloads'
import { bootNas } from './nas'
import { setDanmakuBases, setDanmakuOnlyDandan } from './danmaku'
import { installCrashLogging } from './diagnostics'
import { localNativePort } from './localPorts'

let booted = false

/**
 * 内置弹幕服务预热。
 *
 * App 里打包了 Node 运行时（danmu-api），启动时由插件在后台线程拉起，监听 127.0.0.1:9421。
 * Node 解压 + 加载依赖要一两秒，这期间进播放页会取不到弹幕。这里先探一遍端口，
 * 只写日志、不阻塞渲染；真正请求时 danmaku.ts 自己还会重试。
 */
let nodeRuntimeDisabled = false

const NodejsRuntime = registerPlugin<{ start: (options?: Record<string, unknown>) => Promise<void> }>('Nodejs')

/**
 * 启动内置 Node 运行时（弹幕服务）。
 * 32 位老电视兼容包带有 nodejs-disabled.marker：其 libnode 在 V8 GC 时会闪退，
 * 这里直接跳过启动，播放和其它功能正常，弹幕自动退回自定义/局域网地址。
 */
async function startEmbeddedNodeRuntime(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    const marker = await fetch('nodejs-disabled.marker', { cache: 'no-store' })
    if (marker.ok) {
      nodeRuntimeDisabled = true
      console.log('[danmu] 32 位兼容包已跳过内置 Node 服务')
      return
    }
  } catch {
    /* 没有标记文件就按正常设备启动 */
  }
  try {
    await NodejsRuntime.start()
    console.log('[danmu] 已启动内置 Node 服务')
  } catch (err) {
    console.warn('[danmu] 启动内置 Node 服务失败', err)
  }
}

function warmDanmakuNode(): void {
  if (!Capacitor.isNativePlatform()) return
  if (nodeRuntimeDisabled) return
  let n = 0
  const probe = async (): Promise<void> => {
    n++
    try {
      // 拿不到数据没关系，只要有 HTTP 响应就说明服务已经在监听
      const res = await fetch(`http://127.0.0.1:${localNativePort(9421)}/api/cache/animes`, { method: 'GET' })
      console.log(`[danmu] 内置服务就绪（第 ${n} 次探测，HTTP ${res.status}）`)
      return
    } catch {
      if (n < 25) window.setTimeout(() => void probe(), 800)
      else console.warn('[danmu] 内置服务 20 秒未就绪，弹幕会退回局域网地址')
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
  await Promise.all([
    bootStores(),
    bootSync(),
    bootPrivacy(),
    bootLocal(),
    bootDownloads(),
    bootNas(),
    installCrashLogging()
  ])
  seedPreset()
  void ensureInternalCatPaw()
  setDanmakuBases(getSettings().danmakuBases || [])
  setDanmakuOnlyDandan(getSettings().danmakuOnlyDandan === true)
  ;(window as unknown as { api: Window['api'] }).api = buildApi()
  if (Capacitor.isNativePlatform()) {
    await setupNative()
    void startEmbeddedNodeRuntime().then(() => warmDanmakuNode())
  }
}
