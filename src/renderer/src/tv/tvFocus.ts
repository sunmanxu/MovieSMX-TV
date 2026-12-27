import { useEffect } from 'react'
import {
  beginTvFocusRingScrollTrack,
  endTvFocusRingScrollTrack,
  syncTvFocusRing
} from './tvFocusRing'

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
    // 同一行/同一列优先；横向跨行时罚分更重，避免输入框右边跳到顶部导航
    const score = primary + secondary * (aligned ? 0.12 : horizontal ? 4.5 : 2.6)
    if (score < bestScore) {
      bestScore = score
      best = b
    }
  }
  return best
}

interface ScrollJob {
  el: HTMLElement
  top: number
  left: number | null
}

let mainScrollRaf = 0
let mainScrollToken = 0
let mainScrollActive = false

/** 取消进行中的主容器纵向平滑滚动（切页/卸载时调用，避免旧动画拖走新页面） */
export function cancelMainScrollAnim(): void {
  if (!mainScrollActive) return
  mainScrollActive = false
  mainScrollToken++
  if (mainScrollRaf) {
    window.cancelAnimationFrame(mainScrollRaf)
    mainScrollRaf = 0
  }
  endTvFocusRingScrollTrack()
}

/**
 * 主滚动容器（.tv-main）的纵向滚动：短缓动动画。
 * 之前卡片/泳道多、整页每次滚动重绘约 40ms，逐帧 rAF 写 scrollTop 会卡；
 * 现在泳道虚拟化 + 卡片放大后内容少了很多，真机实测 rAF 滚动约 26 帧/300ms、仅 2 帧掉到 33ms，
 * 所以恢复短缓动上移，让切行时卡片上移更丝滑；横向泳道与弹窗等嵌套滚动仍即时定位。
 * 动画期间焦点框挂在滚动内容层里随内容滚动，不逐帧读布局/改 transform，避免旧 WebView 掉帧。
 */
function animateMainScroll(el: HTMLElement, wantTop: number): boolean {
  const maxTop = Math.max(0, el.scrollHeight - el.clientHeight)
  const targetTop = Math.max(0, Math.min(maxTop, wantTop))
  const startTop = el.scrollTop
  const delta = targetTop - startTop
  cancelMainScrollAnim()
  if (Math.abs(delta) < 1) return false
  const token = ++mainScrollToken
  mainScrollActive = true
  const dur = Math.min(420, Math.max(190, 110 + Math.abs(delta) * 0.4))
  const start = performance.now()
  beginTvFocusRingScrollTrack()
  const step = (now: number): void => {
    if (token !== mainScrollToken) return
    const t = Math.min(1, Math.max(0, (now - start) / dur))
    // 缓出二次曲线：起步轻快、收尾缓，切行不会一帧弹到位
    const e = 1 - (1 - t) * (1 - t)
    el.scrollTop = t >= 1 ? targetTop : startTop + delta * e
    if (t < 1) {
      mainScrollRaf = window.requestAnimationFrame(step)
    } else {
      mainScrollRaf = 0
      mainScrollActive = false
      endTvFocusRingScrollTrack()
    }
  }
  mainScrollRaf = window.requestAnimationFrame(step)
  return true
}

function applyScrollJobs(jobs: ScrollJob[]): boolean {
  let mainAnimated = false
  for (const job of jobs) {
    const maxLeft = Math.max(0, job.el.scrollWidth - job.el.clientWidth)
    const maxTop = Math.max(0, job.el.scrollHeight - job.el.clientHeight)
    if (job.el.classList.contains('tv-main')) {
      if (animateMainScroll(job.el, job.top)) mainAnimated = true
      if (job.left != null) job.el.scrollLeft = Math.max(0, Math.min(maxLeft, job.left))
      continue
    }
    job.el.scrollTop = Math.max(0, Math.min(maxTop, job.top))
    if (job.left != null) job.el.scrollLeft = Math.max(0, Math.min(maxLeft, job.left))
  }
  return mainAnimated
}

function focusEl(el: HTMLElement): void {
  el.focus({ preventScroll: true })
  const main = el.closest<HTMLElement>('.tv-main')
  // 焦点回到顶栏等主内容区外的元素时，停掉还在进行的切行滚动
  if (!main) cancelMainScrollAnim()
  // 首页顶部 Hero 区的按钮（立即播放/换一换/播放等）：只要焦点回到这里，整页直接顶置
  if (main && el.closest('.tv-hero')) {
    const animated = applyScrollJobs([{ el: main, top: 0, left: null }])
    if (!animated) syncTvFocusRing()
    return
  }
  const headerH = document.querySelector<HTMLElement>('.tv-header')?.getBoundingClientRect().height ?? 58
  const er = el.getBoundingClientRect()
  const jobs: ScrollJob[] = []
  let p = el.parentElement
  let moved = false
  while (p && p !== document.body) {
    const cs = getComputedStyle(p)
    const oy = cs.overflowY
    const ox = cs.overflowX
    const pr = p.getBoundingClientRect()
    let nextTop = p.scrollTop
    let nextLeft: number | null = null
    let changed = false
    // 纵向：支持页面主滚动容器与搜索右侧、设置列表、抽屉/弹窗等嵌套滚动容器
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 1) {
      const isMain = p === main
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
    if ((ox === 'auto' || ox === 'scroll') && p.scrollWidth > p.clientWidth + 1) {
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
    if (changed) {
      jobs.push({ el: p, top: nextTop, left: nextLeft })
      moved = true
    }
    p = p.parentElement
  }
  let mainAnimated = false
  if (jobs.length) mainAnimated = applyScrollJobs(jobs)
  if (!moved && !main) {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  // 主容器还没开始滚动动画时同步一次，悬浮焦点框和元素位置同帧到位；
  // 正在做纵向缓动时由动画每帧平移跟踪，这里不重复读布局。
  if (!mainAnimated) syncTvFocusRing()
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

  const all = collect(document)
  if (!all.length) return false
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const activeItem = findActive(all, active)
  if (!activeItem) {
    const preferred =
      all.find((it) => it.el.closest('.tv-main') && it.el.hasAttribute('data-tv-default')) ??
      all.find((it) => it.el.closest('.tv-main')) ??
      all.find((it) => it.el.hasAttribute('data-tv-default')) ??
      all[0]
    focusEl(preferred.el)
    return true
  }

  const headerRoot = document.querySelector<HTMLElement>('.tv-header')
  const mainRoot = document.querySelector<HTMLElement>('.tv-main')
  const inHeader = Boolean(headerRoot && headerRoot.contains(activeItem.el))
  const inMain = Boolean(mainRoot && mainRoot.contains(activeItem.el))
  const headerList = headerRoot ? all.filter((it) => headerRoot.contains(it.el)) : []
  const mainList = mainRoot ? all.filter((it) => mainRoot.contains(it.el)) : []

  if (inMain) {
    // 内容区优先只在内容区里找；找不到才允许向上回到顶栏，避免顶栏/品牌抢走垂直焦点
    const best = pick(activeItem, mainList, dir)
    if (best) {
      focusEl(best.el)
      return true
    }
    if (dir === 'up') {
      const headerBest = pick(activeItem, headerList, dir)
      if (headerBest) {
        focusEl(headerBest.el)
        return true
      }
    }
    if (dir === 'down' && activeItem.el.closest('.tv-settings-page')) {
      const idx = mainList.findIndex((it) => it.el === activeItem.el)
      if (idx >= 0 && idx < mainList.length - 1) {
        focusEl(mainList[idx + 1].el)
        return true
      }
    }
    return false
  }

  if (inHeader) {
    if (dir === 'down') {
      const target =
        mainList.find((it) => it.el.hasAttribute('data-tv-default')) ?? mainList[0] ?? null
      if (target) {
        focusEl(target.el)
        return true
      }
      return false
    }
    const best = pick(activeItem, headerList, dir)
    if (!best) return false
    focusEl(best.el)
    return true
  }

  const best = pick(activeItem, all, dir)
  if (!best) return false
  focusEl(best.el)
  return true
}

export function focusFirstTv(preferDefault = true): void {
  window.setTimeout(() => {
    const list = collect(document)
    if (!list.length) return
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // 从顶栏切页时焦点还停在导航按钮上，需要把焦点带进新页面；已在页面内容内则不抢焦点
    const activeInHeader = Boolean(active?.closest('.tv-header'))
    if (active && list.some((it) => it.el === active) && !activeInHeader) return
    const defaults = preferDefault ? list.filter((it) => it.el.hasAttribute('data-tv-default')) : []
    const mainDefault = defaults.find((it) => it.el.closest('.tv-main'))
    const fallbackMain = list.find((it) => it.el.closest('.tv-main'))
    const el = mainDefault ?? defaults[0] ?? fallbackMain ?? list[0]
    if (!el) return
    focusEl(el.el)
  }, 60)
}

/**
 * TV 遥控焦点：全局拦截方向键，按屏幕几何位置找下一个可聚焦元素。
 * 播放页自己处理方向键（快进/音量），这里跳过。
 */
export function useTvRemote(): void {
  useEffect(() => {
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
      if (moveFocus(dir)) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('hashchange', cancelMainScrollAnim)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('hashchange', cancelMainScrollAnim)
      cancelMainScrollAnim()
    }
  }, [])
}
