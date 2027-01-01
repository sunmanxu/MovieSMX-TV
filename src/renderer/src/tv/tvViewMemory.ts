/**
 * TV 端页面视图记忆：
 * 从当前页跳走时记录主内容滚动位置、泳道横向滚动位置和焦点项；
 * 按返回回到同一历史记录时恢复滚动位置与焦点，而不是重新跳回首页的“立即播放”。
 */
export interface FocusRef {
  /** data-tv-remember 显式 key */
  r?: string
  /** 通用签名（元素标签/类名/文案 + 同签名序号） */
  sig?: string
  n?: number
}

export interface ViewSnapshot {
  mainTop: number
  focus: FocusRef | null
  lanes: Record<string, number>
}

const memory = new Map<string, ViewSnapshot>()
const lastFocus = new Map<string, FocusRef | null>()
const pendingRestore = new Set<string>()
let activeKey = ''

function cssClass(el: HTMLElement): string {
  const c = el.className
  return typeof c === 'string' ? c.trim() : ''
}

function signatureOf(el: HTMLElement): string {
  const cls = cssClass(el)
  const label =
    el.getAttribute('aria-label') ||
    (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48)
  const lane = el.closest<HTMLElement>('.tv-lane')?.dataset.laneKey
  return `${lane ? `${lane}>` : ''}${el.tagName}.${cls}|${label}`
}

export function describeFocus(el: HTMLElement | null | undefined): FocusRef | null {
  if (!el || el === document.body || el === document.documentElement) return null
  const explicit = el.dataset?.tvRemember
  if (explicit) return { r: explicit }
  const sig = signatureOf(el)
  let n = 0
  const all = document.querySelectorAll<HTMLElement>('[data-tv-focus]')
  for (let i = 0; i < all.length; i++) {
    const x = all[i]
    if (signatureOf(x) !== sig) continue
    if (x === el) break
    n++
  }
  return { sig, n }
}

export function findFocusTarget(f: FocusRef | null | undefined): HTMLElement | null {
  if (!f) return null
  if (f.r) {
    const all = document.querySelectorAll<HTMLElement>('[data-tv-remember]')
    for (let i = 0; i < all.length; i++) {
      if (all[i].dataset.tvRemember === f.r) return all[i]
    }
    return null
  }
  if (f.sig) {
    const want = f.n ?? 0
    const all = document.querySelectorAll<HTMLElement>('[data-tv-focus]')
    let n = 0
    for (let i = 0; i < all.length; i++) {
      const x = all[i]
      if (signatureOf(x) !== f.sig) continue
      if (n === want) return x
      n++
    }
  }
  return null
}

/** 记录当前活跃路由，并在返回到带快照的历史记录时标记「待恢复」 */
export function setActiveViewKey(key: string): void {
  if (!key) return
  if (key === activeKey) return
  activeKey = key
  const snap = memory.get(key)
  if (snap && snap.focus) pendingRestore.add(key)
}

export function getActiveViewKey(): string {
  return activeKey
}

export function isRestorePending(key = activeKey): boolean {
  return Boolean(key && pendingRestore.has(key))
}

export function claimRestore(key = activeKey): ViewSnapshot | null {
  if (key) pendingRestore.delete(key)
  return memory.get(key) ?? null
}

export function getViewSnapshot(key: string): ViewSnapshot | null {
  return memory.get(key) ?? null
}

function isMeaningfulFocus(el: HTMLElement | null): boolean {
  if (!el) return false
  return Boolean(el.closest('.tv-main, .tv-nav'))
}

/** 页面内焦点变化时，记住该页面最后一次有效内容焦点（忽略「更多」面板/弹窗里的临时焦点） */
export function noteFocus(el: HTMLElement | null | undefined): void {
  if (!activeKey || !el || !isMeaningfulFocus(el)) return
  const f = describeFocus(el)
  if (f) lastFocus.set(activeKey, f)
}

/**
 * 离开页面前拍一份视图快照。
 * @param key 当前 location.key
 * @param clicked 触发跳转/操作的按钮（可选）
 */
export function captureViewSnapshot(key: string, clicked?: HTMLElement | null): void {
  if (!key) return
  const main = document.querySelector<HTMLElement>('.tv-main')
  const prev = memory.get(key)
  let focus: FocusRef | null = null
  if (clicked && isMeaningfulFocus(clicked)) {
    focus = describeFocus(clicked)
  } else {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (active && isMeaningfulFocus(active)) focus = describeFocus(active)
  }
  if (!focus) focus = lastFocus.get(key) ?? prev?.focus ?? null
  const lanes: Record<string, number> = {}
  const laneEls = document.querySelectorAll<HTMLElement>('.tv-lane[data-lane-key]')
  for (let i = 0; i < laneEls.length; i++) {
    const lk = laneEls[i].dataset.laneKey
    const row = laneEls[i].querySelector<HTMLElement>('.tv-lane-row')
    if (lk && row) lanes[lk] = row.scrollLeft
  }
  memory.set(key, {
    mainTop: main ? main.scrollTop : 0,
    focus,
    lanes
  })
}
