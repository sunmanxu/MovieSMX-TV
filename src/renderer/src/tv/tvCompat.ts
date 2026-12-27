/**
 * 老款 Android TV 的系统 WebView 可能停留在 Chrome 83：
 * flex gap 在该版本里虽然能解析样式但完全不会产生间距，
 * 这里在检测到不支持时做一层运行时兜底，避免电视端导航、卡片和按钮全部贴在一起。
 *
 * 性能注意：只在新增节点/class 变化时做增量处理，不整页反复扫描；
 * 播放页（Artplayer 高频更新 DOM）内不参与兜底，避免播放时持续触发布局计算。
 */

type MarginSide = 'marginTop' | 'marginRight' | 'marginBottom' | 'marginLeft'
type MarginSnapshot = Record<MarginSide, string>
type AutoSides = Record<'top' | 'right' | 'bottom' | 'left', boolean>

const BASELINE = new WeakMap<Element, MarginSnapshot>()
const AUTO_CACHE = new WeakMap<Element, { key: string; sides: AutoSides }>()
const AUTO_RULES: { selector: string; sides: AutoSides }[] = []
const SKIP_SELECTOR = '.player-page, .tv-live-player'

function emptyAuto(): AutoSides {
  return { top: false, right: false, bottom: false, left: false }
}

function collectAutoRules(): void {
  const addRule = (selector: string, style: CSSStyleDeclaration): void => {
    const sides = emptyAuto()
    const shorthand = style.getPropertyValue('margin').trim()
    const tokens = shorthand ? shorthand.split(/\s+/) : []
    const apply = (side: keyof AutoSides): void => {
      sides[side] = true
    }
    if (tokens.length) {
      if (tokens.length === 1) {
        'top right bottom left'.split(' ').forEach((s) => tokens[0] === 'auto' && apply(s as keyof AutoSides))
      } else if (tokens.length === 2) {
        if (tokens[0] === 'auto') {
          apply('top')
          apply('bottom')
        }
        if (tokens[1] === 'auto') {
          apply('left')
          apply('right')
        }
      } else if (tokens.length === 3) {
        if (tokens[0] === 'auto') apply('top')
        if (tokens[1] === 'auto') {
          apply('left')
          apply('right')
        }
        if (tokens[2] === 'auto') apply('bottom')
      } else if (tokens.length === 4) {
        const order: (keyof AutoSides)[] = ['top', 'right', 'bottom', 'left']
        tokens.slice(0, 4).forEach((t, i) => t === 'auto' && apply(order[i]))
      }
    }
    ;(['top', 'right', 'bottom', 'left'] as const).forEach((side) => {
      if (style.getPropertyValue(`margin-${side}`).trim() === 'auto') apply(side)
    })
    if (Object.values(sides).some(Boolean)) AUTO_RULES.push({ selector, sides })
  }

  const walk = (rules: CSSRuleList): void => {
    for (const rule of Array.from(rules)) {
      try {
        if (rule instanceof CSSStyleRule) {
          addRule(rule.selectorText, rule.style)
        } else if (rule instanceof CSSMediaRule) {
          if (window.matchMedia(rule.conditionText).matches) walk(rule.cssRules)
        } else if (rule instanceof CSSSupportsRule) {
          if (CSS.supports(rule.conditionText)) walk(rule.cssRules)
        } else if ('cssRules' in rule) {
          walk((rule as CSSGroupingRule).cssRules)
        }
      } catch {
        /* 跳过无法读取的规则 */
      }
    }
  }

  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules)
    } catch {
      /* 忽略跨域样式表 */
    }
  }
}

function getAutoSides(el: Element): AutoSides {
  const key = typeof el.className === 'string' ? el.className : ''
  const cached = AUTO_CACHE.get(el)
  if (cached && cached.key === key) return cached.sides
  const sides = emptyAuto()
  for (const rule of AUTO_RULES) {
    try {
      if (!el.matches(rule.selector)) continue
    } catch {
      continue
    }
    if (rule.sides.top) sides.top = true
    if (rule.sides.right) sides.right = true
    if (rule.sides.bottom) sides.bottom = true
    if (rule.sides.left) sides.left = true
  }
  AUTO_CACHE.set(el, { key, sides })
  return sides
}

function hasAuto(sides: AutoSides): boolean {
  return sides.top || sides.right || sides.bottom || sides.left
}

function parsePx(value: string): number {
  if (!value || value === 'normal') return 0
  const n = Number.parseFloat(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function supportsFlexGap(): boolean {
  const box = document.createElement('div')
  box.style.cssText = 'position:absolute;visibility:hidden;display:flex;gap:10px;width:40px;height:2px'
  const a = document.createElement('span')
  const b = document.createElement('span')
  a.style.cssText = 'display:block;width:10px;height:2px;flex:none'
  b.style.cssText = 'display:block;width:10px;height:2px;flex:none'
  box.append(a, b)
  document.body.appendChild(box)
  const ok = b.getBoundingClientRect().left - a.getBoundingClientRect().right > 1
  box.remove()
  return ok
}

function getBaseline(el: Element): MarginSnapshot {
  const existing = BASELINE.get(el)
  if (existing) return existing
  const cs = getComputedStyle(el)
  const snap: MarginSnapshot = {
    marginTop: cs.marginTop,
    marginRight: cs.marginRight,
    marginBottom: cs.marginBottom,
    marginLeft: cs.marginLeft
  }
  BASELINE.set(el, snap)
  return snap
}

function setMargin(el: Element, prop: MarginSide, value: string): void {
  const style = (el as HTMLElement).style
  if (style[prop] !== value) style[prop] = value
}

function restore(el: Element): void {
  if (hasAuto(getAutoSides(el))) return
  const base = BASELINE.get(el)
  if (!base) return
  setMargin(el, 'marginTop', base.marginTop)
  setMargin(el, 'marginRight', base.marginRight)
  setMargin(el, 'marginBottom', base.marginBottom)
  setMargin(el, 'marginLeft', base.marginLeft)
}

function isFlexItem(el: Element): boolean {
  const cs = getComputedStyle(el)
  return cs.display !== 'none' && cs.position !== 'absolute' && cs.position !== 'fixed'
}

function applyContainer(el: Element, cs: CSSStyleDeclaration): void {
  const rowGap = parsePx(cs.rowGap)
  const columnGap = parsePx(cs.columnGap)
  const children = Array.from(el.children)
  if (!rowGap && !columnGap) {
    children.forEach(restore)
    return
  }

  const items = children.filter(isFlexItem)
  const direction = cs.flexDirection
  const isRow = direction.startsWith('row')
  const reverse = direction.endsWith('reverse')
  const wrap = cs.flexWrap === 'wrap' || cs.flexWrap === 'wrap-reverse'

  children.forEach((child) => restore(child))

  if (wrap) {
    // 换行容器用半间距加在四周：相邻两项之间正好是 gap，边缘只多出半个 gap
    const halfRow = rowGap / 2
    const halfCol = columnGap / 2
    items.forEach((item) => {
      const auto = getAutoSides(item)
      if (hasAuto(auto)) return
      const base = getBaseline(item)
      setMargin(item, 'marginTop', `calc(${base.marginTop} + ${halfRow}px)`)
      setMargin(item, 'marginBottom', `calc(${base.marginBottom} + ${halfRow}px)`)
      setMargin(item, 'marginLeft', `calc(${base.marginLeft} + ${halfCol}px)`)
      setMargin(item, 'marginRight', `calc(${base.marginRight} + ${halfCol}px)`)
    })
    return
  }

  items.forEach((item, index) => {
    if (index === 0) return
    const prev = items[index - 1]
    const auto = getAutoSides(item)
    const prevAuto = getAutoSides(prev)
    if (isRow) {
      const side: MarginSide = reverse ? 'marginRight' : 'marginLeft'
      const currentAutoSide = reverse ? auto.right : auto.left
      const prevAutoSide = reverse ? prevAuto.left : prevAuto.right
      if (currentAutoSide || prevAutoSide || hasAuto(auto) || hasAuto(prevAuto)) return
      const base = getBaseline(item)
      setMargin(item, side, `calc(${base[side]} + ${columnGap}px)`)
    } else {
      const side: MarginSide = reverse ? 'marginBottom' : 'marginTop'
      const currentAutoSide = reverse ? auto.bottom : auto.top
      const prevAutoSide = reverse ? prevAuto.top : prevAuto.bottom
      if (currentAutoSide || prevAutoSide || hasAuto(auto) || hasAuto(prevAuto)) return
      const base = getBaseline(item)
      setMargin(item, side, `calc(${base[side]} + ${rowGap}px)`)
    }
  })
}

export function installTvCompat(): void {
  if (supportsFlexGap()) return
  document.documentElement.classList.add('no-flex-gap')
  collectAutoRules()

  const tracked = new Set<Element>()
  const dirty = new Set<Element>()
  let frame = 0

  const isSkipped = (el: Element): boolean => Boolean(el.closest(SKIP_SELECTOR))

  const process = (el: Element): void => {
    if (!el.isConnected || isSkipped(el)) return
    const cs = getComputedStyle(el)
    const isFlex = cs.display === 'flex' || cs.display === 'inline-flex'
    const rowGap = isFlex ? parsePx(cs.rowGap) : 0
    const columnGap = isFlex ? parsePx(cs.columnGap) : 0
    if (isFlex && (rowGap || columnGap)) {
      applyContainer(el, cs)
      tracked.add(el)
      return
    }
    if (tracked.delete(el) && el.isConnected) {
      Array.from(el.children).forEach(restore)
    }
  }

  const enqueueSelfAndParent = (el: Element): void => {
    if (!isSkipped(el)) dirty.add(el)
    const parent = el.parentElement
    if (parent && !isSkipped(parent)) dirty.add(parent)
  }

  const enqueueSubtree = (root: Element): void => {
    if (isSkipped(root)) return
    dirty.add(root)
    const all = root.querySelectorAll<HTMLElement>('*')
    for (const el of Array.from(all)) dirty.add(el)
    const parent = root.parentElement
    if (parent && !isSkipped(parent)) dirty.add(parent)
  }

  const flush = (): void => {
    frame = 0
    const batch = Array.from(dirty)
    dirty.clear()
    for (const el of batch) process(el)
    if (tracked.size > 160) {
      for (const el of Array.from(tracked)) {
        if (!el.isConnected) tracked.delete(el)
      }
    }
  }

  const schedule = (): void => {
    if (frame) return
    frame = window.requestAnimationFrame(flush)
  }

  const observer = new MutationObserver((mutations) => {
    let changed = false
    for (const m of mutations) {
      if (m.type === 'childList') {
        if (m.target instanceof Element) {
          const parent = m.target
          if (isSkipped(parent)) continue
          // 增删子项后父容器的间距需要重算（被删掉的是首项时，后面项的 margin 也要还原）
          dirty.add(parent)
          changed = true
        }
        for (const node of Array.from(m.addedNodes)) {
          if (node instanceof Element) {
            const added = node
            if (isSkipped(added)) continue
            enqueueSubtree(added)
            changed = true
          }
        }
        for (const node of Array.from(m.removedNodes)) {
          if (node instanceof Element) {
            tracked.delete(node)
          }
        }
      } else if (m.type === 'attributes' && m.target instanceof Element) {
        const el = m.target
        if (isSkipped(el)) continue
        // class 变化后元素自身 baseline 可能已变，清掉旧快照再重算
        BASELINE.delete(el)
        AUTO_CACHE.delete(el)
        enqueueSelfAndParent(el)
        changed = true
      }
    }
    if (changed) schedule()
  })

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class']
  })

  // 启动时补齐一次已有 DOM（正常渲染后大部分节点会由新增子树增量处理）
  const initial = document.querySelectorAll<HTMLElement>('*')
  for (const el of Array.from(initial)) dirty.add(el)
  schedule()
}