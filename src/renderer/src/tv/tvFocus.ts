import { useEffect } from 'react'

const FOCUS_SELECTOR = '[data-tv-focus]'
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])

function isVisible(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false
  const rect = el.getBoundingClientRect()
  if (rect.width < 2 || rect.height < 2) return false
  const style = getComputedStyle(el)
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.01
}

function candidates(): HTMLElement[] {
  const modal = document.querySelector<HTMLElement>('.tv-modal')
  const scope: ParentNode = modal ?? document
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUS_SELECTOR)).filter(isVisible)
}

function center(el: HTMLElement): { x: number; y: number; w: number; h: number } {
  const r = el.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }
}

function moveFocus(dir: 'left' | 'right' | 'up' | 'down'): boolean {
  const list = candidates()
  if (!list.length) return false
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  let current = active && list.includes(active) ? active : null
  if (!current) {
    const preferred = list.find((el) => el.hasAttribute('data-tv-default')) ?? list[0]
    preferred.focus({ preventScroll: true })
    preferred.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
    return true
  }
  const a = center(current)
  const horizontal = dir === 'left' || dir === 'right'
  let best: HTMLElement | null = null
  let bestScore = Number.POSITIVE_INFINITY
  for (const el of list) {
    if (el === current) continue
    const b = center(el)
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
      best = el
    }
  }
  if (!best) return false
  best.focus({ preventScroll: true })
  best.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' })
  return true
}

export function focusFirstTv(preferDefault = true): void {
  window.setTimeout(() => {
    const list = candidates()
    if (!list.length) return
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (active && list.includes(active)) return
    const el = (preferDefault ? list.find((x) => x.hasAttribute('data-tv-default')) : null) ?? list[0]
    el?.focus({ preventScroll: false })
  }, 80)
}

/**
 * TV 遥控焦点：全局拦截方向键，按屏幕几何位置找下一个可聚焦元素。
 * 播放页自己处理方向键（快进/音量），这里跳过。
 */
export function useTvRemote(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
      if (document.querySelector('.player-page')) return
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
      const dir = e.key.replace('Arrow', '').toLowerCase() as 'left' | 'right' | 'up' | 'down'
      if (moveFocus(dir)) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}