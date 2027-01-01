import ReactDOM from 'react-dom/client'
import { Capacitor } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import './styles/app.css'
import './styles/phone.css'
import './styles/tablet-mode.css'
import './styles/features.css'
import { bootstrap } from '@native/bootstrap'
import { initLayout } from '@/lib/layout'
import { initTvIntro } from './tv/tvIntro'

async function detectTvEdition(): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform()) {
      const native = await CapApp.getInfo()
      if (native?.id === 'cn.sunmanxu.moviesmx.tv') return true
    }
  } catch {
    /* 浏览器调试没有原生信息 */
  }
  try {
    if (new URLSearchParams(window.location.search).get('tv') === '1') return true
    if (localStorage.getItem('smx.tv.force') === '1') return true
  } catch {
    /* ignore */
  }
  return false
}

async function start(): Promise<void> {
  const tv = await detectTvEdition()
  ;(window as unknown as { __SMX_TV?: boolean }).__SMX_TV = tv
  if (tv) {
    document.documentElement.classList.add('tv-mode')
    document.documentElement.dataset.tv = '1'
    // 先把品牌开场覆盖层亮起来（样式内联在 index.html，不用等后面的 CSS/React chunk）
    document.documentElement.classList.add('tv-intro-on')
    initTvIntro()
    await import('./styles/tv.css')
    const { installTvCompat } = await import('./tv/tvCompat')
    installTvCompat()
  }
  // 先确定手机/平板布局，再填好 window.api 与本地数据，最后渲染，避免首帧样式跳变
  initLayout()
  await bootstrap()
  const root = document.getElementById('root')
  if (!root) return
  if (tv) {
    const { TvApp } = await import('./tv/TvApp')
    ReactDOM.createRoot(root).render(<TvApp />)
  } else {
    // 非 TV 端按需加载完整 App，TV 启动包不再连带加载 PC/手机侧栏与页面
    const { App } = await import('./App')
    ReactDOM.createRoot(root).render(<App />)
  }
}

void start()