import { useEffect } from 'react'
import { syncTvFocusRing } from './tvFocusRing'

const FOCUS_SELECTOR = '[data-tv-focus]'
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
export type Direction = 'left' | 'right' | 'up' | 'down'

interface FocusItem {
  el: HTMLElement
  x: number
  y: number
  w: number
  h: number
}

function collect(scope: ParentNode, selector = FOCUS_SELECTOR, exclude?: string): FocusItem[] {
  const raw = scope.querySelectorAll<HTMLElement>(selector)
  const out: FocusItem[] = []
  for (let i = 0; i < raw.length; i++) {
    const el = raw[i]
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') continue
    if (exclude && el.closest(exclude)) continue
    const r = el.getBoundingClientRect()
    // display:none / 未挂载的元素宽高为 0；这里不读取 getComputedStyle，旧电视上每按一次键能省掉上百次样式查询
    if (r.width < 2 || r.height < 2) continue
    out.push({
      el,
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      w: r.width,
      h: r.height
    })
  }
  return out
}

function firstVisible(scope: ParentNode, selector: string): HTMLElement | null {
  const list = scope.querySelectorAll<HTMLElement>(selector)
  for (let i = 0; i < list.length; i++) {
    const el = list[i]
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') continue
    const r = el.getBoundingClientRect()
    if (r.width >= 2 && r.height >= 2) return el
  }
  return null
}

function findActive(list: FocusItem[], active: HTMLElement | null): FocusItem | null {
  if (!active) return null
  for (let i = 0; i < list.length; i++) {
    if (list[i].el === active) return list[i]
  }
  return null
}

function pick(from: FocusItem, list: FocusItem[], dir: Direction): FocusItem | null {
  const a = from
  const horizontal = dir === 'left' || dir === 'right'
  let best: FocusItem | null = null
  let bestScore = Number.POSITIVE_INFINITY
  for (let i = 0; i < list.length; i++) {
    const b = list[i]
    if (b.el === a.el) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    if (dir === 'left' && dx > -4) continue
    if (dir === 'right' && dx < 4) continue
    if (dir === 'up' && dy > -4) continue
    if (dir === 'down' && dy < 4) continue
    const primary = horizontal ? Math.abs(dx) : Math.abs(dy)
    const secondary = horizontal ? Math.abs(dy) : Math.abs(dx)
    // 同一行/同一列优先；跨行时按偏斜距离罚分，避免跳到很远的对角卡片
    const aligned = horizontal
      ? Math.abs(dy) < Math.max(a.h, b.h) * 0.55
      : Math.abs(dx) < Math.max(a.w, b.w) * 0.55
    // 左右移动只认同一行的目标：到行尾继续按右键不跨到下一行/远处区域，避免快速连按时跳格
    if (horizontal && !aligned) continue
    // 同一行/同一列优先；竖向跨列时按偏斜距离罚分，避免跳到很远的对角卡片
    const score = primary + secondary * (aligned ? 0.12 : 2.6)
    if (score < bestScore) {
      bestScore = score
      best = b
    }
  }
  return best
}

/** 缓存祖先滚动属性：同一 DOM 节点在一次会话里 overflow 很少变化，避免每次方向键都 getComputedStyle */
const SCROLL_INFO = new WeakMap<Element, { oy: string; ox: string }>()
function getScrollInfo(p: Element): { oy: string; ox: string } {
  let info = SCROLL_INFO.get(p)
  if (!info) {
    const cs = getComputedStyle(p)
    info = { oy: cs.overflowY, ox: cs.overflowX }
    SCROLL_INFO.set(p, info)
  }
  return info
}

let cachedHeaderH = 0
function headerHeight(): number {
  if (cachedHeaderH > 0) return cachedHeaderH
  cachedHeaderH = document.querySelector<HTMLElement>('.tv-header')?.getBoundingClientRect().height ?? 58
  return cachedHeaderH
}

interface ScrollJob {
  el: HTMLElement
  top: number
  left: number | null
}

/**
 * 应用滚动位置：
 * - 屏幕级页面滚动（.tv-main）、泳道/竖版轨道等大面积滚动走浏览器原生 smooth 滚动，焦点跨行时画面平滑滑过去而不是瞬移；
 *   浏览器原生 smooth 滚动由合成线程驱动，比早先 JS rAF 逐帧写 scrollTop 流畅得多。
 * - 弹窗/小面板等小范围滚动保持即时定位，避免发虚。
 */
function scrollToSmooth(
  el: HTMLElement,
  top: number,
  left: number | null
): boolean {
  const currentTop = el.scrollTop
  const currentLeft = el.scrollLeft
  const dTop = Math.abs(top - currentTop)
  const dLeft = left == null ? 0 : Math.abs(left - currentLeft)
  if (dTop < 2 && dLeft < 2) return true
  const bigArea =
    el.classList.contains('tv-main') ||
    el.classList.contains('tv-lane-row') ||
    el.classList.contains('ipc-track')
  if (!bigArea || typeof el.scrollTo !== 'function') return false
  try {
    el.scrollTo({
      top,
      left: left == null ? currentLeft : left,
      behavior: 'smooth'
    })
    return true
  } catch {
    return false
  }
}

function applyScrollJobs(jobs: ScrollJob[]): void {
  for (const job of jobs) {
    const maxLeft = Math.max(0, job.el.scrollWidth - job.el.clientWidth)
    const maxTop = Math.max(0, job.el.scrollHeight - job.el.clientHeight)
    const nextTop = Math.max(0, Math.min(maxTop, job.top))
    const nextLeft = job.left == null ? null : Math.max(0, Math.min(maxLeft, job.left))
    if (scrollToSmooth(job.el, nextTop, nextLeft)) continue
    job.el.scrollTop = nextTop
    if (nextLeft != null) job.el.scrollLeft = nextLeft
  }
}

function focusEl(el: HTMLElement): void {
  const main = el.closest<HTMLElement>('.tv-main')
  // 首页顶部 Hero 区的按钮（立即播放/换一换/播放等）：只要焦点回到这里，整页平滑回到顶置
  if (main && el.closest('.tv-hero')) {
    if (Math.abs(main.scrollTop) > 1) {
      if (!scrollToSmooth(main, 0, null)) main.scrollTop = 0
    }
    el.focus({ preventScroll: true })
    syncTvFocusRing()
    return
  }
  const headerH = headerHeight()
  const er = el.getBoundingClientRect()
  const jobs: ScrollJob[] = []
  let p = el.parentElement
  while (p && p !== document.body) {
    const isMain = p === main
    const info = getScrollInfo(p)
    const canY = (info.oy === 'auto' || info.oy === 'scroll') && p.scrollHeight > p.clientHeight + 1
    const canX = (info.ox === 'auto' || info.ox === 'scroll') && p.scrollWidth > p.clientWidth + 1
    // 绝大多数祖先不是滚动容器，直接跳过，不再为每个祖先读取 boundingClientRect
    if (!canY && !canX) {
      if (isMain) break
      p = p.parentElement
      continue
    }
    const pr = p.getBoundingClientRect()
    let nextTop = p.scrollTop
    let nextLeft: number | null = null
    let changed = false
    // 纵向：支持页面主滚动容器与搜索右侧、设置列表、抽屉/弹窗等嵌套滚动容器
    if (canY) {
      const topPad = isMain ? headerH + 12 : 8
      const bottomPad = isMain ? 16 : 8
      const contentTop = er.top - pr.top + p.scrollTop
      const contentBottom = contentTop + er.height
      const viewTop = p.scrollTop + topPad
      const viewBottom = p.scrollTop + p.clientHeight - bottomPad
      if (contentTop < viewTop) {
        nextTop = contentTop - topPad
        changed = true
      } else if (contentBottom > viewBottom) {
        nextTop = contentBottom - (p.clientHeight - bottomPad)
        changed = true
      }
    }
    // 横向：泳道/选集轨道内部滚动即时定位
    if (canX) {
      const pad = 10
      const contentLeft = er.left - pr.left + p.scrollLeft
      const contentRight = contentLeft + er.width
      const viewLeft = p.scrollLeft + pad
      const viewRight = p.scrollLeft + p.clientWidth - pad
      if (contentLeft < viewLeft) {
        nextLeft = contentLeft - pad
        changed = true
      } else if (contentRight > viewRight) {
        nextLeft = contentRight - (p.clientWidth - pad)
        changed = true
      }
    }
    if (changed) jobs.push({ el: p, top: nextTop, left: nextLeft })
    if (isMain) break
    p = p.parentElement
  }
  if (jobs.length) applyScrollJobs(jobs)
  // 先滚动再聚焦：focusin 触发的焦点环同步直接读取滚动后的最终坐标，省掉一次画布重定位
  el.focus({ preventScroll: true })
  syncTvFocusRing()
}

/** 供播放页等自定义页面复用的页内焦点移动：按几何方向在当前作用域内找下一项 */
export function moveFocusInScope(
  scope: ParentNode,
  dir: Direction,
  selector = FOCUS_SELECTOR,
  exclude?: string
): boolean {
  const list = collect(scope, selector, exclude)
  if (!list.length) return false
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const activeItem = findActive(list, active)
  if (!activeItem) {
    const preferred = list.find((it) => it.el.hasAttribute('data-tv-default')) ?? list[0]
    focusEl(preferred.el)
    return true
  }
  const best = pick(activeItem, list, dir)
  if (!best) return false
  focusEl(best.el)
  return true
}

/** 把焦点送进指定作用域：优先 data-tv-default / 自定义优先选择器，其次第一项可聚焦项 */
export function focusInScope(
  scope: ParentNode,
  selector = FOCUS_SELECTOR,
  preferredSelector?: string,
  exclude?: string
): boolean {
  if (preferredSelector) {
    const preferred = scope.querySelector<HTMLElement>(preferredSelector)
    if (preferred && !(exclude && preferred.closest(exclude))) {
      const r = preferred.getBoundingClientRect()
      if (r.width >= 2 && r.height >= 2) {
        focusEl(preferred)
        return true
      }
    }
  }
  const list = collect(scope, selector, exclude)
  if (!list.length) return false
  const preferred = list.find((it) => it.el.hasAttribute('data-tv-default')) ?? list[0]
  focusEl(preferred.el)
  return true
}

function focusFirstInMain(mainRoot: ParentNode): boolean {
  // 优先选当前视口内真正可见的焦点项：页面滚动后焦点意外丢失时，不能又跳回屏幕外的 Hero 立即播放
  const vw = window.innerWidth
  const vh = window.innerHeight
  const preferred = mainRoot.querySelectorAll<HTMLElement>('[data-tv-default]')
  for (let i = 0; i < preferred.length; i++) {
    const el = preferred[i]
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') continue
    const r = el.getBoundingClientRect()
    if (r.width >= 2 && r.height >= 2 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw) {
      focusEl(el)
      return true
    }
  }
  const list = mainRoot.querySelectorAll<HTMLElement>(FOCUS_SELECTOR)
  let fallback: HTMLElement | null = null
  for (let i = 0; i < list.length; i++) {
    const el = list[i]
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') continue
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) continue
    if (r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw) {
      focusEl(el)
      return true
    }
    if (!fallback) fallback = el
  }
  const el = fallback ?? firstVisible(mainRoot, '[data-tv-default]') ?? firstVisible(mainRoot, FOCUS_SELECTOR)
  if (!el) return false
  focusEl(el)
  return true
}

function moveFocus(dir: Direction): boolean {
  const modal = document.querySelector<HTMLElement>('.tv-modal')
  if (modal) {
    const modalList = collect(modal)
    if (!modalList.length) return false
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const activeItem = findActive(modalList, active)
    if (!activeItem) {
      const preferred = modalList.find((it) => it.el.hasAttribute('data-tv-default')) ?? modalList[0]
      focusEl(preferred.el)
      return true
    }
    const best = pick(activeItem, modalList, dir)
    if (!best) return true
    focusEl(best.el)
    return true
  }

  const headerRoot = document.querySelector<HTMLElement>('.tv-header')
  const mainRoot = document.querySelector<HTMLElement>('.tv-main')
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const inHeader = Boolean(active && headerRoot && headerRoot.contains(active))
  const inMain = Boolean(active && mainRoot && mainRoot.contains(active))

  if (inMain && mainRoot && active) {
    // 内容区只扫描内容区，不再每次按键都全页 collect + 每个焦点读 boundingClientRect
    const mainList = collect(mainRoot)
    const activeItem = findActive(mainList, active)
    if (!activeItem) return focusFirstInMain(mainRoot)
    const best = pick(activeItem, mainList, dir)
    if (best) {
      focusEl(best.el)
      return true
    }
    // 内容区向下/横向找不到时不再跨列跳回上方；只有向上到顶才交给顶栏
    if (dir === 'up' && headerRoot) {
      const headerList = collect(headerRoot)
      const headerBest = pick(activeItem, headerList, dir)
      if (headerBest) {
        focusEl(headerBest.el)
        return true
      }
    }
    return false
  }

  if (inHeader && headerRoot && active) {
    if (dir === 'down') {
      if (mainRoot) {
        const target =
          firstVisible(mainRoot, '[data-tv-default]') ??
          firstVisible(mainRoot, FOCUS_SELECTOR)
        if (target) {
          focusEl(target)
          return true
        }
      }
      return false
    }
    const headerList = collect(headerRoot)
    const activeItem = findActive(headerList, active)
    if (!activeItem) return false
    const best = pick(activeItem, headerList, dir)
    if (!best) return false
    focusEl(best.el)
    return true
  }

  // 焦点不在顶栏也不在内容区（例如初始状态）：优先落到内容区默认项
  if (mainRoot && focusFirstInMain(mainRoot)) return true
  if (headerRoot) {
    const target = firstVisible(headerRoot, FOCUS_SELECTOR)
    if (target) {
      focusEl(target)
      return true
    }
  }
  return false
}

export function focusFirstTv(preferDefault = true): void {
  const run = (): void => {
    const mainRoot = document.querySelector<HTMLElement>('.tv-main')
    if (!mainRoot) return
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // 只有焦点已经在内容区里且可见才保留；焦点还在顶栏或页面刚挂载时把焦点带进新页面
    if (active && mainRoot.contains(active) && active.hasAttribute('data-tv-focus')) {
      const r = active.getBoundingClientRect()
      if (r.width >= 2 && r.height >= 2) return
    }
    const el = preferDefault
      ? firstVisible(mainRoot, '[data-tv-default]') ?? firstVisible(mainRoot, FOCUS_SELECTOR)
      : firstVisible(mainRoot, FOCUS_SELECTOR)
    if (el) focusEl(el)
  }
  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(run)
  } else {
    window.setTimeout(run, 0)
  }
}

/**
 * TV 遥控焦点：全局拦截方向键，按屏幕几何位置找下一个可聚焦元素。
 * 播放页自己处理方向键（快进/音量），这里跳过。
 */
export function useTvRemote(): void {
  useEffect(() => {
    const onResize = (): void => {
      cachedHeaderH = 0
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
      if (document.querySelector('.player-page, .tv-live-player')) return
      // 语音悬浮层打开时方向键不穿透到底下页面，返回键由搜索页自己处理取消
      if (document.querySelector('.tv-voice-layer')) return
      const target = e.target as HTMLElement | null
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) {
        if (target.tagName === 'INPUT' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          // 光标还能在输入框里移动时先移光标；到行首/行尾再按左右键才把焦点移到旁边的按钮
          const input = target as HTMLInputElement
          const pos = input.selectionStart ?? 0
          const end = input.selectionEnd ?? pos
          if (e.key === 'ArrowLeft' && pos > 0) return
          if (e.key === 'ArrowRight' && end < input.value.length) return
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          return
        }
      }
      if (e.key === 'Escape') {
        const fn = (window as unknown as { __mxBack?: () => string }).__mxBack
        if (fn) {
          e.preventDefault()
          fn()
        }
        return
      }
      if (!ARROWS.has(e.key)) return
      const dir = e.key.replace('Arrow', '').toLowerCase() as Direction
      moveFocus(dir)
      // TV 方向键始终由自定义焦点系统消费：即使当前方向没有下一个目标，也不能把事件交给 WebView，
      // 否则原生焦点会落到可滚动的 .tv-lane-row 上，整行大卡片被焦点框圈住
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
    }
  }, [])
}