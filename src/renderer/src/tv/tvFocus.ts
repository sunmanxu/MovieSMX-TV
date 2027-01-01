import { useEffect } from 'react'
import { syncTvFocusRing } from './tvFocusRing'
import { isRestorePending } from './tvViewMemory'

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
    // 竖向换行必须跨过足够大的纵向距离：同一排按钮高度不同导致的几像素错位不能被当成「上/下」，
    // 否则在设置页这类左右两列并排布局里按上/下会横向跳到同排另一列
    const minDy = Math.max(6, Math.min(a.h, b.h) * 0.35)
    if (dir === 'left' && dx > -4) continue
    if (dir === 'right' && dx < 4) continue
    if (dir === 'up' && dy > -minDy) continue
    if (dir === 'down' && dy < minDy) continue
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
 * 页面主内容区（.tv-main）的纵向平滑滚动用 FLIP 位移实现：
 * - 实际 scrollTop 立即落到目标位置，键盘逻辑 / 焦点判断 / 焦点环全部按最终坐标算，下一步不会算错；
 * - 视觉上给页面根节点和焦点环宿主同时加一个反向位移，再用 140ms 的 transform 过渡滑回 0。
 *   transform 走合成层，不触发整页反复重排重绘，旧电视 WebView 上也能稳定 60 帧；
 *   之前的原生 smooth / rAF 滚动在这台电视上每帧重绘，滚动 300px 要 400ms 以上，连续按键时焦点会跑出屏幕好几行。
 */
interface MainFlip {
  main: HTMLElement
  els: HTMLElement[]
  timer: number
  keepLayer: boolean
}
let mainFlip: MainFlip | null = null
const MAIN_FLIP_MS = 130

function clearMainFlip(): void {
  if (!mainFlip) return
  const { els, timer, keepLayer, main } = mainFlip
  window.clearTimeout(timer)
  for (const el of els) {
    el.style.transition = ''
    if (keepLayer && el.classList.contains('tv-home')) {
      // 首页没有 fixed 子元素，保留 0 位移的合成层，避免每次换行都重新建层造成掉帧
      el.style.transform = 'translate3d(0, 0, 0)'
    } else {
      el.style.transform = ''
      el.style.willChange = ''
    }
  }
  if (!keepLayer) {
    // 非首页清掉可能残留的 will-change；首页的 .tv-home 层保持常驻
    main.style.removeProperty('--tv-flip')
  }
  mainFlip = null
}

/** 页面切换等场景：立即结束并清理未完成的位移过渡 */
export function cancelTvScrollAnimations(): void {
  clearMainFlip()
}

/** 主内容区的纵向过渡是否仍在进行（连续按键时先等这一小段过渡结束再走下一步） */
export function isTvMainFlipBusy(): boolean {
  return mainFlip !== null
}

function flipScrollMain(main: HTMLElement, targetTop: number): void {
  const currentTop = main.scrollTop
  // 向下滚 scrollTop 增大、内容上移；为了让画面从旧视口出发，先把内容位移到旧位置（正偏移），再滑回 0
  const delta = targetTop - currentTop
  if (Math.abs(delta) < 4) {
    main.scrollTop = targetTop
    return
  }
  clearMainFlip()
  const els = Array.from(main.children).filter(
    (c): c is HTMLElement => c instanceof HTMLElement
  )
  const keepLayer = Boolean(main.querySelector('.tv-home')) && !main.querySelector('.player-page, .tv-live-player')
  main.scrollTop = targetTop
  // 先无过渡地把内容摆回旧视口位置，再强制刷新样式，最后平滑滑到新位置
  for (const el of els) {
    el.style.transition = 'none'
    el.style.transform = `translate3d(0, ${delta}px, 0)`
    if (keepLayer && el.classList.contains('tv-home')) el.style.willChange = 'transform'
  }
  void main.offsetHeight
  for (const el of els) {
    el.style.transition = `transform ${MAIN_FLIP_MS}ms cubic-bezier(0.22, 0.61, 0.36, 1)`
    el.style.transform = 'translate3d(0, 0, 0)'
  }
  const entry: MainFlip = { main, els, timer: 0, keepLayer }
  entry.timer = window.setTimeout(() => {
    if (mainFlip === entry) clearMainFlip()
  }, MAIN_FLIP_MS + 10)
  mainFlip = entry
}

/**
 * 平滑滚动：
 * - 页面主滚动（.tv-main）走上面的 FLIP transform 过渡，既平滑又不让旧 WebView 每帧重绘整页；
 * - 首页泳道 / 选集轨道的横向滚动仍用浏览器原生 smooth（滚动区域窄，开销小）；
 * - 弹窗 / 小面板保持即时定位。
 */
function scrollToSmooth(
  el: HTMLElement,
  top: number,
  left: number | null
): boolean {
  const currentTop = el.scrollTop
  const currentLeft = el.scrollLeft
  const targetLeft = left == null ? currentLeft : left
  const dTop = Math.abs(top - currentTop)
  const dLeft = Math.abs(targetLeft - currentLeft)
  if (dTop < 2 && dLeft < 2) return true
  if (el.classList.contains('tv-main')) {
    if (dTop >= 2) {
      flipScrollMain(el, top)
      return true
    }
    return false
  }
  const rowArea =
    el.classList.contains('tv-lane-row') || el.classList.contains('ipc-track')
  if (!rowArea || typeof el.scrollTo !== 'function') return false
  try {
    el.scrollTo({
      top,
      left: targetLeft,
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

/** 按 TV 焦点系统的方式聚焦指定元素（滚动到可视区并同步焦点环） */
export function focusTvElement(el: HTMLElement): void {
  focusEl(el)
}

/**
 * 平滑滚动未结束时，当前焦点卡片可能还在屏幕外。
 * 连续按方向键时先等上一张焦点卡真正进入可视区，再允许移动到下一张/下一行，
 * 避免选择框在滚动追赶前连着跳出好几屏（会导致焦点环看不见、滚动反复重定向和掉帧）。
 */
function focusReadyInMain(active: HTMLElement, main: HTMLElement): boolean {
  // 主内容区正在做 140ms 的平滑位移过渡时先不接下一步方向键，避免连续按键把过渡打断、选择框连跳多行
  if (mainFlip) return false
  const r = active.getBoundingClientRect()
  const mr = main.getBoundingClientRect()
  const topLimit = headerHeight() - 2
  const bottomLimit = mr.bottom - 2
  if (r.top < topLimit || r.bottom > bottomLimit) return false
  if (r.left < mr.left - 2 || r.right > mr.right + 2) return false
  const row = active.closest<HTMLElement>('.tv-lane-row, .ipc-track')
  if (row) {
    const rr = row.getBoundingClientRect()
    // 卡片贴在泳道可视边缘（最后一张卡滚到底）时可能只差零点几像素，留 2px 容差避免方向键被永久吞掉
    if (r.left < rr.left - 2 || r.right > rr.right + 2) return false
  }
  return true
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
      // 底部多留一点余量：焦点落在列表最后一项时，下面的说明文字/卡片边框不会被屏幕底边裁掉
      const bottomPad = isMain ? 28 : 8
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
    if (
      preferred &&
      !preferred.hasAttribute('disabled') &&
      preferred.getAttribute('aria-hidden') !== 'true' &&
      !(exclude && preferred.closest(exclude))
    ) {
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

  // 顶栏「更多」二级菜单：面板内方向键在按钮间移动；按上键回到顶栏导航（首页/分类/搜索/直播/设置/更多），
  // 不再需要按返回键退出面板；返回键仍由 TvLayout 负责收起
  const morePanel = document.querySelector<HTMLElement>('.tv-more-panel')
  if (morePanel) {
    const activeNow = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const inPanel = Boolean(activeNow && morePanel.contains(activeNow))
    if (!inPanel && activeNow && activeNow.closest('.tv-header')) {
      // 焦点已按上键回到顶栏：左右切换顶栏按钮，下键重新进入更多面板
      if (dir === 'down') {
        const panelList = collect(morePanel)
        if (panelList.length) {
          const preferred = panelList.find((it) => it.el.hasAttribute('data-tv-default')) ?? panelList[0]
          focusEl(preferred.el)
          return true
        }
      } else {
        const headerRoot = document.querySelector<HTMLElement>('.tv-header')
        if (headerRoot) {
          const headerList = collect(headerRoot)
          const activeItem = findActive(headerList, activeNow)
          const best = activeItem ? pick(activeItem, headerList, dir) : null
          if (best) focusEl(best.el)
          return true
        }
      }
      return true
    }
    if (dir === 'up') {
      const trigger = document.querySelector<HTMLElement>('.tv-more-trigger')
      if (trigger && activeNow && morePanel.contains(activeNow)) {
        focusEl(trigger)
        return true
      }
      return true
    }
    const panelList = collect(morePanel)
    if (!panelList.length) return false
    const activeItem = findActive(panelList, activeNow)
    if (!activeItem) {
      const preferred = panelList.find((it) => it.el.hasAttribute('data-tv-default')) ?? panelList[0]
      focusEl(preferred.el)
      return true
    }
    const best = pick(activeItem, panelList, dir)
    if (best) focusEl(best.el)
    return true
  }

  const headerRoot = document.querySelector<HTMLElement>('.tv-header')
  const mainRoot = document.querySelector<HTMLElement>('.tv-main')
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const inHeader = Boolean(active && headerRoot && headerRoot.contains(active))
  const inMain = Boolean(active && mainRoot && mainRoot.contains(active))

  if (inMain && mainRoot && active) {
    // 连续按方向键时，上一步的平滑滚动可能还没把焦点卡带进屏幕：
    // 先消费掉这次按键但不移动焦点，限制选择框一次只前进一格，等卡片进屏后再继续。
    if (!focusReadyInMain(active, mainRoot)) return true
    // 内容区只扫描内容区，不再每次按键都全页 collect + 每个焦点读 boundingClientRect
    const mainList = collect(mainRoot)
    const activeItem = findActive(mainList, active)
    if (!activeItem) return focusFirstInMain(mainRoot)
    // 个别页面显式指定右键落点（例如直播分类栏按右键直接进入频道卡片，不跳到顶部的“重新拉取”）
    if (dir === 'right' && active.dataset.tvRightTarget) {
      const target = mainRoot.querySelector<HTMLElement>(active.dataset.tvRightTarget)
      if (target) {
        const tr = target.getBoundingClientRect()
        if (tr.width >= 2 && tr.height >= 2) {
          focusEl(target)
          return true
        }
      }
    }
    const best = pick(activeItem, mainList, dir)
    // 首页 Hero 轮播圆点：向上直接回顶栏的直播/设置/下载等按钮，不再落回同属 Hero 的“查看详情”
    const fromHeroDots = dir === 'up' && Boolean(active.closest('.tv-hero-dots'))
    if (fromHeroDots) {
      if (headerRoot) {
        const headerList = collect(headerRoot)
        const headerBest = pick(activeItem, headerList, dir)
        if (headerBest) {
          focusEl(headerBest.el)
          return true
        }
      }
      return false
    }
    if (best) {
      focusEl(best.el)
      return true
    }
    if (dir === 'left') {
      const targetSel = active.dataset.tvLeftTarget
      const target = targetSel ? mainRoot.querySelector<HTMLElement>(targetSel) : null
      if (target) {
        focusEl(target)
        return true
      }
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
      const panel = document.querySelector<HTMLElement>('.tv-more-panel')
      if (panel) {
        const panelFirst =
          panel.querySelector<HTMLElement>('[data-tv-default]') ??
          panel.querySelector<HTMLElement>(FOCUS_SELECTOR)
        if (panelFirst) {
          focusEl(panelFirst)
          return true
        }
      }
      if (mainRoot) {
        // 优先落到当前视口里可见的默认项/卡片：页面已滚动时不能再跳回屏幕外的 Hero“立即播放”
        if (focusFirstInMain(mainRoot)) return true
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
    // 返回旧页面时正在恢复之前的焦点/滚动位置，默认首项（首页“立即播放”）先让位
    if (isRestorePending()) return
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
  // 从详情/分类返回首页或页面刚挂载时，旧页面的焦点节点可能在首帧后才从 DOM 移除，
  // 浏览器把 activeElement 落回 BODY；稍后再兜底检查一次，避免首页出现没有焦点环的状态
  window.setTimeout(() => {
    const active = document.activeElement
    if (active && active !== document.body && active !== document.documentElement) return
    run()
  }, 160)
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
      // 确定键：电视端原生按键由 MainActivity 转发成合成键盘事件，浏览器不会再对焦点按钮触发默认 click，
      // 这里统一补上点击（输入框/文本域交给它们自己的 Enter 逻辑）
      if (e.key === 'Enter') {
        const active = document.activeElement as HTMLElement | null
        if (!active || active === document.body || active === document.documentElement) return
        const tag = active.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) return
        e.preventDefault()
        if (e.repeat) return
        active.click()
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