/**
 * TV 端品牌开场：
 * - index.html 里预置了 #tv-intro 覆盖层（样式内联在 head，tv-mode 一加上就能先画出来，不等 React/CSS chunk）；
 * - 冷启动：首页数据到达（TvHome 派发 mx:tv-home-ready）且至少展示 MIN_MS 后，覆盖层淡出；
 * - 每次从桌面/后台重新打开：MainActivity.onResume 调 window.__restartTvIntro() 重新播放同一段开场；
 * - 任意遥控器按键或点击直接跳过，并吞掉这次按键，避免把「跳过」误触成「立即播放」；
 * - 原生启动遮罩（深色）在开场第一帧准备好后由 MovieSMXHost.introShown() 撤掉，彻底挡住白屏。
 */
const MIN_MS = 1100
const RESUME_MIN_MS = 1000
const MAX_MS = 2200
// 旧电视上整屏透明度/缩放过渡会掉帧，退场只让中间的舞台层快速淡出（约 220ms），随后直接揭幕首页
const EXIT_MS = 250
const SKIP_MS = 40

type Phase = 'idle' | 'playing' | 'exiting' | 'done'

type TvWindow = Window & {
  __mxBack?: () => string
  __restartTvIntro?: () => void
  MovieSMXHost?: { introShown?: () => void }
}

let phase: Phase = 'idle'
let startedAt = 0
let homeReady = false
let minTimer = 0
let maxTimer = 0
let exitTimer = 0
let fallbackBack: (() => string) | null = null

function hostIntroShown(): void {
  try {
    ;(window as TvWindow).MovieSMXHost?.introShown?.()
  } catch {
    /* ignore */
  }
}

/** 等覆盖层真正排好版、出了第一帧再让原生撤掉深色启动遮罩，避免遮罩撤太早露出空页面 */
function scheduleHostIntroShown(): void {
  let fired = false
  const notify = (): void => {
    if (fired) return
    fired = true
    hostIntroShown()
  }
  try {
    requestAnimationFrame(() => requestAnimationFrame(notify))
  } catch {
    /* ignore */
  }
  window.setTimeout(notify, 140)
}

function clearTimers(): void {
  window.clearTimeout(minTimer)
  window.clearTimeout(maxTimer)
  window.clearTimeout(exitTimer)
}

function attachHandlers(): void {
  window.removeEventListener('keydown', onKeyDown, true)
  window.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('mx:tv-home-ready', onHomeReady)
  window.removeEventListener('mx:tv-intro-skip', onSkipRequest)
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('mx:tv-home-ready', onHomeReady)
  window.addEventListener('mx:tv-intro-skip', onSkipRequest)
  // React 还没挂载/__mxBack 还没注册时，返回键也不要把 App 直接关掉：先用来跳过开场
  const w = window as TvWindow
  if (!w.__mxBack) {
    fallbackBack = (): string => {
      if (phase === 'playing') {
        reveal(true)
        return '1'
      }
      return '0'
    }
    w.__mxBack = fallbackBack
  }
}

function onKeyDown(e: KeyboardEvent): void {
  if (phase !== 'playing') return
  // 遥控器只有方向/OK/返回/主页等按键，这里统一吃掉第一下用来跳过开场
  e.preventDefault()
  e.stopImmediatePropagation()
  reveal(true)
}

function onPointerDown(e: Event): void {
  if (phase !== 'playing') return
  e.preventDefault()
  e.stopImmediatePropagation()
  reveal(true)
}

function onSkipRequest(): void {
  if (phase === 'playing') reveal(true)
}

function onHomeReady(): void {
  homeReady = true
  maybeReveal()
}

function maybeReveal(): void {
  if (phase !== 'playing' || !homeReady) return
  if (performance.now() - startedAt < MIN_MS) return
  reveal(false)
}

function reveal(skip: boolean): void {
  if (phase !== 'playing') return
  phase = 'exiting'
  const root = document.documentElement
  root.classList.add(skip ? 'tv-intro-skip' : 'tv-intro-exit')
  window.clearTimeout(minTimer)
  window.clearTimeout(maxTimer)
  window.clearTimeout(exitTimer)
  exitTimer = window.setTimeout(cleanup, skip ? SKIP_MS : EXIT_MS)
}

function cleanup(): void {
  if (phase === 'done') return
  phase = 'done'
  clearTimers()
  const root = document.documentElement
  root.classList.remove('tv-intro-on', 'tv-intro-exit', 'tv-intro-skip')
  window.removeEventListener('keydown', onKeyDown, true)
  window.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('mx:tv-home-ready', onHomeReady)
  window.removeEventListener('mx:tv-intro-skip', onSkipRequest)
  const w = window as TvWindow
  if (fallbackBack && w.__mxBack === fallbackBack) delete w.__mxBack
  fallbackBack = null
  // 兜底：无论如何撤掉原生深色遮罩，别让用户卡在黑屏
  hostIntroShown()
  // 通知首页：开场结束，可以空闲挂载其余泳道了（播放开场期间先别抢主线程）
  window.dispatchEvent(new Event('mx:tv-intro-done'))
  // 焦点环在开场期间可能已经定位过；开场结束后再对齐一次
  void import('./tvFocusRing')
    .then((m) => m.syncTvFocusRing())
    .catch(() => undefined)
}

function startPlaying(opts: { homeAlreadyReady: boolean; minMs: number; restartClass: boolean }): void {
  clearTimers()
  const root = document.documentElement
  root.classList.remove('tv-intro-exit', 'tv-intro-skip')
  if (opts.restartClass) {
    // 先隐藏再强制回流，CSS 动画才会从 0 毫秒重新开始
    root.classList.remove('tv-intro-on')
    void root.offsetWidth
    root.classList.add('tv-intro-on')
  }
  phase = 'playing'
  startedAt = performance.now()
  homeReady = opts.homeAlreadyReady
  attachHandlers()
  minTimer = window.setTimeout(maybeReveal, opts.minMs + 20)
  // 首页数据迟迟不来（断网/片源慢）也不能把用户卡在开场里；重播时首页已就绪，最多再留 700ms
  maxTimer = window.setTimeout(
    () => reveal(false),
    opts.homeAlreadyReady ? Math.min(MAX_MS, opts.minMs + 700) : MAX_MS
  )
  scheduleHostIntroShown()
}

export function initTvIntro(): void {
  if (phase !== 'idle') return
  if (!document.documentElement.classList.contains('tv-intro-on')) return
  startPlaying({ homeAlreadyReady: false, minMs: MIN_MS, restartClass: false })
}

/** 从桌面/后台回来时重播开场；正在看视频（播放页）时直接揭幕，不打断画面 */
export function restartTvIntro(): void {
  if (!document.documentElement.classList.contains('tv-mode')) return
  const h = window.location.hash || ''
  if (/^#\/(play\/|live\/play|local-play\/|direct)/.test(h)) {
    hostIntroShown()
    return
  }
  startPlaying({ homeAlreadyReady: true, minMs: RESUME_MIN_MS, restartClass: true })
}

;(window as TvWindow).__restartTvIntro = restartTvIntro
