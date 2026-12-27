/**
 * TV 悬浮焦点框：一层小块 <canvas> 直接贴在当前焦点元素上（瞬移，不做滑动过渡）。
 *
 * 之前焦点环画在每个元素自己的 `:focus` 上（box-shadow + scale(1.03)）：每按一次方向键，
 * 旧卡片去环、新卡片带环并放大重绘（含海报图），旧电视 WebView 83 上一帧几十毫秒。
 * 改成单层小 canvas 之后只重画焦点环，不再改卡片样式；
 * - 尺寸相同的元素之间（卡片换卡片、按钮换按钮）：只改 CSS transform，不重画内容；
 * - 尺寸不同的元素之间（卡片↔按钮/芯片）：按当前元素尺寸重画一次小画布；
 * - 内容区（.tv-main）里的焦点环挂在滚动内容的固定层 `.tv-focus-ring-host` 上，用内容坐标定位：
 *   页面滚动时环跟着滚动内容一起走，不需要逐帧 JS 改 transform（旧 WebView 上逐帧改焦点环 transform
 *   会打断滚动合成，每几帧掉到 33ms；挂进滚动内容后整段上移稳定 60fps）。
 *   顶栏 / 弹窗等 `.tv-main` 外的焦点仍用 body 下的 fixed 画布。
 *
 * 只读取当前焦点元素的 rect / borderRadius（换元素时才读一次 computedStyle），
 * 不在滚动或按键里扫全页。
 */
const HALO = { pad: 3.5, width: 3, alpha: 0.2 }
const RING = { pad: 1, width: 2, alpha: 0.95 }
/** 小画布在焦点框四周留的绘制 / 抗锯齿余量（外晕最远到框外 5px） */
const PAD = 8

interface Box {
  x: number
  y: number
  w: number
  h: number
  r: number
}

let canvas: HTMLCanvasElement | null = null
let ctx: CanvasRenderingContext2D | null = null
let dpr = 1
let cssW = 0
let cssH = 0

let lastEl: HTMLElement | null = null
let lastRadius = 12
let drawn: Box | null = null
let target: Box | null = null
/** 主容器纵向滚动动画进行中：不逐帧同步，焦点环随滚动内容自然移动 */
let scrollLocked = false
/** 当前小画布尺寸（CSS 像素，含 PAD） */
let allocW = 0
let allocH = 0
/** 当前小画布上已画好的环尺寸 */
let paintedShape: { w: number; h: number; r: number } | null = null
/** 画布是否挂在 .tv-main 的滚动内容层里（内容坐标）；否则在 body 下（视口坐标） */
let inMainHost = false

function sameBox(a: Box, b: Box): boolean {
  return (
    Math.abs(a.x - b.x) < 0.3 &&
    Math.abs(a.y - b.y) < 0.3 &&
    Math.abs(a.w - b.w) < 0.3 &&
    Math.abs(a.h - b.h) < 0.3 &&
    Math.abs(a.r - b.r) < 0.3
  )
}

function sameShape(a: { w: number; h: number; r: number }, b: { w: number; h: number; r: number }): boolean {
  return Math.abs(a.w - b.w) < 0.3 && Math.abs(a.h - b.h) < 0.3 && Math.abs(a.r - b.r) < 0.3
}

/**
 * 确保画布存在并挂到正确的父层：.tv-main 里用滚动内容层 host（内容坐标），
 * 其他位置用 body（fixed 视口坐标）。注意画布移动父节点时不能重置尺寸/位图。
 */
function ensureCanvas(wantHost: boolean): HTMLCanvasElement {
  const host = wantHost ? document.querySelector<HTMLElement>('.tv-focus-ring-host') : null
  const useHost = Boolean(host)
  if (!canvas || !canvas.isConnected) {
    const el = document.createElement('canvas')
    el.className = 'tv-focus-ring'
    el.setAttribute('aria-hidden', 'true')
    el.style.display = 'none'
    el.style.width = '1px'
    el.style.height = '1px'
    ;(useHost ? host! : document.body).appendChild(el)
    canvas = el
    ctx = el.getContext('2d')
    dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    cssW = window.innerWidth
    cssH = window.innerHeight
    allocW = 0
    allocH = 0
    paintedShape = null
    drawn = null
    inMainHost = useHost
    return el
  }
  if (useHost !== inMainHost) {
    if (useHost) host!.appendChild(canvas)
    else document.body.appendChild(canvas)
    inMainHost = useHost
    // 坐标系变了：强制下一次同步重新定位（避免旧坐标刚好相同被 sameBox 跳过）
    target = null
    drawn = null
  }
  return canvas
}

function strokeRoundRect(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const q = Math.max(0, Math.min(r, w / 2, h / 2))
  c.beginPath()
  c.moveTo(x + q, y)
  c.arcTo(x + w, y, x + w, y + h, q)
  c.arcTo(x + w, y + h, x, y + h, q)
  c.arcTo(x, y + h, x, y, q)
  c.arcTo(x, y, x + w, y, q)
  c.closePath()
}

/** 在已设定 dpr 变换的画布上画焦点环（坐标沿用 CSS px） */
function drawBox(c: CanvasRenderingContext2D, b: Box): void {
  c.save()
  c.setTransform(dpr, 0, 0, dpr, 0, 0)
  // 外圈淡光晕
  strokeRoundRect(
    c,
    b.x - HALO.pad,
    b.y - HALO.pad,
    b.w + HALO.pad * 2,
    b.h + HALO.pad * 2,
    b.r + HALO.pad
  )
  c.lineWidth = HALO.width
  c.strokeStyle = `rgba(255,255,255,${HALO.alpha})`
  c.stroke()
  // 2px 白色主环
  strokeRoundRect(c, b.x - RING.pad, b.y - RING.pad, b.w + RING.pad * 2, b.h + RING.pad * 2, b.r + RING.pad)
  c.lineWidth = RING.width
  c.strokeStyle = `rgba(255,255,255,${RING.alpha})`
  c.stroke()
  c.restore()
}

/** 按需要把 canvas 尺寸改成刚好包住 w×h 的焦点框；尺寸没变返回 false */
function allocCanvas(w: number, h: number): boolean {
  const el = canvas
  if (!el) return true
  const needW = Math.ceil(w + 0.5) + PAD * 2
  const needH = Math.ceil(h + 0.5) + PAD * 2
  if (allocW === needW && allocH === needH && el.width > 1 && el.height > 1) return false
  allocW = needW
  allocH = needH
  el.style.width = needW + 'px'
  el.style.height = needH + 'px'
  el.width = Math.round(needW * dpr)
  el.height = Math.round(needH * dpr)
  paintedShape = null
  return true
}

/** 把画布整体移到焦点框左上角（transform 只走合成层，不动布局） */
function moveCanvas(x: number, y: number): void {
  if (!canvas) return
  // dpr=2 下 0.5 CSS px 刚好是一个物理像素，半像素步进让移动更顺
  const px = Math.round((x - PAD) * 2) / 2
  const py = Math.round((y - PAD) * 2) / 2
  canvas.style.transform = `translate3d(${px}px, ${py}px, 0)`
}

function drawLocal(w: number, h: number, r: number): void {
  const el = canvas
  if (!el || !ctx) return
  el.style.display = 'block'
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, el.width, el.height)
  drawBox(ctx, { x: PAD, y: PAD, w, h, r })
  paintedShape = { w, h, r }
}

/** 直接把焦点框画到 b；形状尺寸没变时只挪位置不重画内容 */
function paintBox(b: Box): void {
  const el = canvas
  if (!el || !ctx) return
  const realloc = allocCanvas(b.w, b.h)
  el.style.display = 'block'
  if (realloc || !paintedShape || !sameShape(paintedShape, b)) {
    drawLocal(b.w, b.h, b.r)
  }
  moveCanvas(b.x, b.y)
  drawn = { ...b }
}

function clearDrawn(): void {
  target = null
  drawn = null
  paintedShape = null
  if (!canvas || !ctx) return
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  canvas.style.display = 'none'
}

/** 文字输入框有自己的容器焦点样式（搜索栏 :focus-within），浮层不重复画 */
function skipRing(el: HTMLElement): boolean {
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return false
  if (tag === 'INPUT' && el.closest('.tv-dock-searchbar')) return true
  return false
}

/** 把悬浮焦点框同步到当前 document.activeElement；可直接调用（焦点移动/滚动后），不依赖事件时机 */
export function syncTvFocusRing(): void {
  syncInternal(scrollLocked)
}

function syncInternal(allowOffscreen: boolean): void {
  if (cssW !== window.innerWidth || cssH !== window.innerHeight) {
    dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    cssW = window.innerWidth
    cssH = window.innerHeight
    drawn = null
    target = null
    paintedShape = null
    allocW = 0
    allocH = 0
    if (canvas) {
      canvas.width = 1
      canvas.height = 1
      ctx = canvas.getContext('2d')
    }
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  if (!active || active === document.body || active === document.documentElement || skipRing(active)) {
    clearDrawn()
    return
  }
  const rect = active.getBoundingClientRect()
  if (rect.width < 2 || rect.height < 2) {
    clearDrawn()
    return
  }
  if (
    !allowOffscreen &&
    (rect.right <= -2 ||
      rect.left >= cssW + 2 ||
      rect.bottom <= -2 ||
      rect.top >= cssH + 2)
  ) {
    // 焦点元素当前在视口外：旧环直接藏掉，等它随滚动进入视口后再贴上去。
    if (drawn || (canvas && canvas.style.display !== 'none')) clearDrawn()
    return
  }
  const main = active.closest<HTMLElement>('.tv-main')
  ensureCanvas(Boolean(main && document.querySelector('.tv-focus-ring-host')))
  if (!canvas || !ctx) return
  if (active !== lastEl) {
    lastEl = active
    const raw = parseFloat(getComputedStyle(active).borderTopLeftRadius)
    lastRadius = Number.isFinite(raw) && raw > 0 ? Math.min(raw, Math.round(Math.min(rect.width, rect.height) / 2)) : 0
  }
  let x = rect.left
  let y = rect.top
  if (inMainHost && canvas.parentElement) {
    // 内容坐标：相对挂在 .tv-main 滚动内容里的 host（随页面滚动一起移动）
    const hr = canvas.parentElement.getBoundingClientRect()
    x = rect.left - hr.left
    y = rect.top - hr.top
  }
  const next: Box = {
    x,
    y,
    w: rect.width,
    h: rect.height,
    r: lastRadius
  }
  if (target && sameBox(target, next)) return
  target = next
  // 去掉滑动过渡：卡片/按钮之间直接瞬移到位
  paintBox(next)
}

/** 隐藏浮层（播放页隐藏控制栏等场景，焦点落空时自然调用 sync 也会隐藏） */
export function hideTvFocusRing(): void {
  scrollLocked = false
  clearDrawn()
}

/**
 * 开始主容器纵向滚动：锁住滚动事件的逐帧同步，先按当前布局画一次（允许目标在视口外）。
 * 焦点环挂在 .tv-main 滚动内容层里，之后页面滚动由浏览器带着它走，不需要逐帧改 transform。
 */
export function beginTvFocusRingScrollTrack(): void {
  scrollLocked = true
  syncInternal(true)
}

/** 结束滚动并做一次最终对齐（修正半像素/布局误差） */
export function endTvFocusRingScrollTrack(): void {
  if (!scrollLocked) return
  scrollLocked = false
  syncInternal(false)
}

/**
 * 装上全局监听：焦点变化立即跟，滚动 / 窗口尺寸 / 过渡动画结束后用 rAF 合并再同步一次。
 * 返回卸载函数（TV 整个生命周期常驻）。
 */
export function installTvFocusRing(): () => void {
  let raf = 0
  const settleTimers: number[] = []
  const schedule = (): void => {
    if (raf) return
    raf = window.requestAnimationFrame(() => {
      raf = 0
      if (!scrollLocked) syncTvFocusRing()
    })
  }
  // 焦点刚落下的瞬间页面可能还在排版（详情异步数据 / 封面图加载、布局位移），
  // 焦点元素位置变了但没有触发 focus/scroll，这里补几次延时同步把环对回去。
  const settle = (): void => {
    for (const t of settleTimers) window.clearTimeout(t)
    settleTimers.length = 0
    for (const ms of [120, 320, 700, 1400]) {
      settleTimers.push(
        window.setTimeout(() => {
          if (!scrollLocked) syncTvFocusRing()
        }, ms)
      )
    }
  }
  const onFocus = (): void => {
    syncTvFocusRing()
    settle()
  }
  // 主容器纵向滚动动画期间不让滚动事件逐帧读布局
  const onScroll = (): void => {
    if (!scrollLocked) schedule()
  }
  document.addEventListener('focusin', onFocus, true)
  document.addEventListener('focusout', schedule, true)
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', schedule)
  document.addEventListener('transitionend', schedule, true)
  // 图片加载完成会顶动布局（capture 捕获不冒泡的 load）
  document.addEventListener('load', schedule, true)
  syncTvFocusRing()
  return () => {
    if (raf) window.cancelAnimationFrame(raf)
    for (const t of settleTimers) window.clearTimeout(t)
    document.removeEventListener('focusin', onFocus, true)
    document.removeEventListener('focusout', schedule, true)
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', schedule)
    document.removeEventListener('transitionend', schedule, true)
    document.removeEventListener('load', schedule, true)
    hideTvFocusRing()
  }
}