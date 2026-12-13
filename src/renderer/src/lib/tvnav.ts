/**
 * 电视遥控器焦点导航。
 *
 * WebView 里方向键默认什么都不做（Android WebView 没有空间导航），所以这一层自己算：
 * 收集所有「可点元素」的矩形，按方向筛掉不在那一侧的，再用「主轴距离 + 2×副轴偏移」
 * 挑最近的下一站。不用 DOM 顺序——瀑布流 / 网格里 DOM 顺序和视觉顺序经常不是一回事。
 *
 * 焦点本身用 class（`.tv-focus`）画，不动原生 focus，避免 WebView 自己那套焦点行为插一脚；
 * 只有输入框才真的 focus()（要弹软键盘打字）。
 */
type Dir = 'up' | 'down' | 'left' | 'right'

const CANDIDATES = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[role="tab"]',
  '.vod-card',
  '.episode',
  '.source-chip'
].join(',')

let cur: HTMLElement | null = null
let cache: { at: number; list: HTMLElement[] } = { at: 0, list: [] }
/** 键盘模式：只有按键时才画焦点框，手指点的时候不画 */
let keyMode = false

/** 播放页把自己的操作挂进来，遥控器按键就能直接控播 */
export interface TvPlayerOps {
  toggle(): void
  seek(delta: number): void
}
let playerOps: TvPlayerOps | null = null

export function setTvPlayerOps(ops: TvPlayerOps | null): void {
  playerOps = ops
}

function visible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect()
  if (r.width < 6 || r.height < 6) return false
  if (r.bottom < -40 || r.top > window.innerHeight + 40) return false
  const cs = getComputedStyle(el)
  if (cs.visibility === 'hidden' || cs.display === 'none') return false
  return Number(cs.opacity || '1') > 0.08
}

/** 卡片内部的按钮不要单独成站，整张卡算一个 */
function normalize(el: HTMLElement): HTMLElement {
  const card = el.closest('.vod-card') as HTMLElement | null
  if (card && card !== el) return card
  return el
}

function collect(): HTMLElement[] {
  const now = performance.now()
  if (now - cache.at < 120 && cache.list.length) return cache.list
  const out: HTMLElement[] = []
  const seen = new Set<HTMLElement>()
  document.querySelectorAll<HTMLElement>(CANDIDATES).forEach((raw) => {
    const el = normalize(raw)
    if (seen.has(el)) return
    if (!visible(el)) return
    seen.add(el)
    out.push(el)
  })
  cache = { at: now, list: out }
  return out
}

/**
 * 和 collect() 一样，但不看是否在屏幕里。
 *
 * 只有「按身份找回焦点」要用这一版：从列表第 3 行点进详情再返回，
 * 列表已经滚回顶部，那张卡在屏幕外——visible() 会把它筛掉，
 * 于是又落回第一张。找回来之后 paint() 会把它滚进视野。
 */
function collectAll(): HTMLElement[] {
  const out: HTMLElement[] = []
  const seen = new Set<HTMLElement>()
  document.querySelectorAll<HTMLElement>(CANDIDATES).forEach((raw) => {
    const el = normalize(raw)
    if (seen.has(el)) return
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none') return
    seen.add(el)
    out.push(el)
  })
  return out
}

/** DOM 变了（切页、加载完一屏）就让缓存失效 */
export function invalidateFocusCache(): void {
  cache = { at: 0, list: [] }
}

function paint(el: HTMLElement | null): void {
  if (cur && cur !== el) cur.classList.remove('tv-focus')
  cur = el
  if (!el) return
  focusSig = sigOf(el)
  if (isCard(el)) cardSig = focusSig
  el.classList.add('tv-focus')
  ensureVisible(el)
}

/**
 * 只在真的露不出来时才滚，而且尽量少滚。
 * 用 block:'center' 的话，从第一行按一下「下」就会把整页顶上去半屏，
 * 看着像页面自己乱跳；这里自己算差值，只补到刚好露全。
 *
 * 上边要留 82px：分类页的分类栏是 sticky 的，卡片滚到它底下会被挡住，
 * scrollIntoView 不认吸顶元素，所以这层自己算。
 */
const TOP_SAFE = 82

function ensureVisible(el: HTMLElement): void {
  const r = el.getBoundingClientRect()
  const bottomSafe = window.innerHeight - 10
  if (r.top >= TOP_SAFE && r.bottom <= bottomSafe) return
  const scroller = document.querySelector<HTMLElement>('.app-content')
  if (scroller) {
    if (r.top < TOP_SAFE) {
      // 普通卡片（比可视区矮）就直接补到 82 以下；比屏幕还高的才退让，别把底切掉
      const avail = bottomSafe - TOP_SAFE
      const delta = r.height <= avail ? TOP_SAFE - r.top : Math.max(0, r.bottom - bottomSafe)
      scroller.scrollTop -= delta + 4
    } else if (r.bottom > bottomSafe) {
      scroller.scrollTop += r.bottom - bottomSafe + 4
    }
  } else {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  // chip 那一排是横向滚动容器，选中靠右的分类要把它带进视野
  const row = el.closest<HTMLElement>('.chip-row')
  if (row) {
    const er = el.getBoundingClientRect()
    const rr = row.getBoundingClientRect()
    if (er.left < rr.left) row.scrollLeft -= rr.left - er.left + 10
    else if (er.right > rr.right) row.scrollLeft += er.right - rr.right + 10
  }
}

export function focusedElement(): HTMLElement | null {
  return cur
}

/**
 * 焦点身份。
 *
 * 列表数据刷新（磁盘缓存 → 真数据、翻页、排序）时 React 会把节点重建一遍，
 * 旧的那个 cur 不在 document 里了。以前这时候直接 focusFirst() 回第一张，
 * 表现就是「明明选到第二张，一下跳回第一张」——手感和被抢鼠标一样。
 * 所以记下当前焦点的身份（标签 + 链接 + 文案），重建后按身份找回来。
 */
let focusSig = ''
/** 最近一次停在的海报（返回列表时用它接回去，比停在侧栏「首页」合理得多） */
let cardSig = ''

function sigOf(el: HTMLElement): string {
  const href = el.getAttribute('href') ?? ''
  const txt = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24)
  return `${el.tagName}|${href}|${txt}`
}

function restoreFocus(): boolean {
  if (!focusSig) return false
  const hit = collect().find((el) => sigOf(el) === focusSig)
  if (!hit) return false
  paint(hit)
  return true
}

/**
 * 刚跳完页面的一小段时间里允许「按身份找回焦点」。
 * 典型场景：从列表第 3 行点进详情，再按返回——列表是重新挂载的，
 * 卡片要等一两百毫秒才出来，早一步 restore 找不到就落到第一张（或侧栏）了。
 * 所以跳页时先把「用户原来停在谁身上」记下来，之后每次定时校验再试，
 * 页面一渲染出来就把他接回去。
 */
let restoreUntil = 0
let pendingSig = ''
let pendingCardSig = ''

export function armFocusRestore(ms = 4200): void {
  pendingSig = focusSig
  pendingCardSig = cardSig
  restoreUntil = performance.now() + ms
}

/** 按跳页前记下的身份找回来：先认原来那个元素，再退一步认那张海报 */
function restorePending(): boolean {
  const trySig = (sig: string): boolean => {
    if (!sig) return false
    const hit = collectAll().find((el) => sigOf(el) === sig)
    if (!hit) return false
    pendingSig = ''
    pendingCardSig = ''
    paint(hit)
    return true
  }
  return trySig(pendingSig) || trySig(pendingCardSig)
}
/** 这些位置只是"垫底"的落脚点，出现主按钮 / 卡片时应该让位 */
const WEAK = '.nav-item, .chip, a[href], button, .seg button'

/**
 * 数据是异步回来的：进详情页那一刻按钮还没渲染，焦点会先落在侧栏的「首页」上，
 * 等播放键出现就没人管了——用户按第一下方向键是从侧栏开始的，很别扭。
 * 所以页面稳定前多补几次：只要现在停的是垫底位置、而且用户还没动过遥控器，就重新落焦点。
 */
export function focusFirstIfWeak(force = false): void {
  // 用户已经拿遥控器在走了，就别再自动挪他的焦点。
  // 但「刚跳完页面」这一次例外：进详情页时卡片还没渲染，第一落点常停在侧栏「首页」，
  // 这时用户的第一下按键是从侧栏开始走的，很别扭。
  if (!force && keyMode && cur && document.contains(cur)) return
  /*
   * 跳页后的第一轮（这时上一页的节点大多已经卸载，cur 指向的是死节点）：
   * 先按跳页前记下的身份找，别急着落第一个——否则返回到列表就直接回第一张。
   */
  if (force && performance.now() < restoreUntil) {
    if (restorePending()) return
  } else if (force) {
    pendingSig = ''
    pendingCardSig = ''
  }
  if (!cur || !document.contains(cur)) {
    if (restoreFocus()) return
    focusFirst()
    return
  }
  if (!cur.matches(WEAK)) return
  // force 只用来救「刚进页面、焦点还在侧栏」这一种情况；
  // 用户自己按到分类 chip 上属于主动行为，不能被定时器拽走
  if (force && !cur.matches('.nav-item')) return
  // 停在侧栏或分类 chip 上：主内容区里有播放键 / 卡片就让位；没有（设置、收藏这类页）就留着
  if (cur.matches('.nav-item, .chip') && !document.querySelector('.btn-primary, .vod-card')) return
  focusFirst()
}

/** 焦点落到页面第一个可点元素（切页面时用） */
export function focusFirst(): void {
  invalidateFocusCache()
  const list = collect()
  if (!list.length) return
  /*
   * 优先级：主按钮 → 卡片 → 选集 → 换源 → 侧栏 → 分类 chip。
   * 别一上来落在搜索框上——电视上谁都不想开机先看见一个空输入框。
   */
  const order = [
    '.btn-primary',
    '.vod-card',
    '.episode',
    '.source-chip',
    '.nav-item',
    '.chip',
    'a[href]',
    'button'
  ]
  for (const sel of order) {
    const hit = list.find((el) => el.matches(sel))
    if (hit) {
      paint(hit)
      return
    }
  }
  paint(list[0])
}

function centerOf(el: HTMLElement): { x: number; y: number } {
  const r = el.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}

/** 整卡（normalize 之后卡片内部按钮已经折算成卡片本身） */
function isCard(el: HTMLElement): boolean {
  return el.matches('.vod-card, .continue-card')
}

/**
 * 上下移动时的「层级偏好」。
 *
 * 分类页那颗吸顶的分类栏一直悬在卡片正上方，从海报往上按，它的 chip 在几何上
 * 往往比上一排海报更「近」（副轴偏移小的时候尤其明显），于是焦点就窜到「电影/剧集」
 * 上去了，用户感觉是往上翻页没翻成。顶栏的搜索框、版本号也是同理。
 * 规则：上下移动时先按层级筛（海报 > 分类 chip / 侧栏 / 按钮 > 顶栏那些杂项），
 * 同层之内再比距离。左右不动这套，侧栏照样按左能到。
 */
const TIER_MID = '.chip, .nav-item, .episode, .source-chip, .seg button, .btn, [role="tab"]'

/**
 * 所有会盖住主界面的弹层。
 * 弹层一出现，方向键和 OK 都必须被锁在里面——不然就是「焦点在背后乱跑，
 * 弹窗盖在上面点不到」那种手感。更新弹窗（.upd-mask）以前漏在这张表里，
 * 所以「版本更新」弹出来以后遥控器完全选不动，这里补上。
 */
export const PANEL_SEL =
  '.player-error, .sl-card, .drawer.open, .dmx-panel, .modal, .sheet, .ctx-menu, .dlg, .upd-mask'

function panelNow(): HTMLElement | null {
  return document.querySelector<HTMLElement>(PANEL_SEL)
}

/** 弹层刚挂上时立刻把焦点搬进去，不用等 tick 那一下 */
export function focusIntoPanel(): void {
  const panel = panelNow()
  if (!panel) return
  // 优先落在主按钮上（更新弹窗是「下载并安装」），别一上来就停在右上角的关闭 ✕
  const preferred =
    panel.querySelector<HTMLElement>('.btn-primary') ??
    panel.querySelector<HTMLElement>('.btn')
  const first = preferred ?? collect().find((el) => panel.contains(el))
  if (first && first !== cur) {
    keyMode = true
    document.body.classList.add('tv-keys')
    paint(first)
  }
}

function tierOf(el: HTMLElement): number {
  if (isCard(el)) return 2
  if (el.matches(TIER_MID)) return 1
  return 0
}

interface Cand {
  el: HTMLElement
  score: number
}

export function moveFocus(dir: Dir): void {
  keyMode = true
  document.body.classList.add('tv-keys')
  const panel = panelNow()
  // 焦点已经在弹层里：这一下只在弹层内部找，别让方向键把框带到背后的卡片上
  const list = panel && cur && panel.contains(cur) ? collect().filter((el) => panel.contains(el)) : collect()
  if (!list.length) return
  if (!cur || !document.contains(cur) || !visible(cur)) {
    const first = list[0]
    if (panel && first) {
      paint(first)
      return
    }
    focusFirst()
    return
  }
  const from = centerOf(cur)
  const cands: Cand[] = []
  for (const el of list) {
    if (el === cur) continue
    const c = centerOf(el)
    const dx = c.x - from.x
    const dy = c.y - from.y
    let main = 0
    let side = 0
    if (dir === 'left') {
      if (dx > -8) continue
      main = -dx
      side = Math.abs(dy)
    } else if (dir === 'right') {
      if (dx < 8) continue
      main = dx
      side = Math.abs(dy)
    } else if (dir === 'up') {
      if (dy > -8) continue
      main = -dy
      side = Math.abs(dx)
    } else {
      if (dy < 8) continue
      main = dy
      side = Math.abs(dx)
    }
    // 斜后方的不算（副轴偏移超过主轴两倍就丢掉，免得左右移动时跳到下一行）
    if (side > main * 2.2) continue
    cands.push({ el, score: main + side * 2 })
  }
  // 上下走：层级高的候选先上，层级里没人才往下让
  let pool = cands
  if (dir === 'up' && tierOf(cur) === 2) {
    /*
     * 焦点在海报上、往上按：先只认「上方的海报」。
     * 分类之前是顶部一条横栏，正好压在第一排海报上方，往上按时几何上更"近"，
     * 焦点就被它抢走了，用户感觉是"想往上翻一页，结果跳到分类上"。
     * 分类挪到左侧竖栏以后，同排的 chip 上下位移几乎为 0，天然不进 up 候选；
     * 只有在第一排（真的没有上一排了）才让焦点往上走到顶栏的搜索/更新按钮。
     */
    const cards = cands.filter((c) => tierOf(c.el) === 2)
    if (cards.length) {
      pool = cards
    } else {
      /*
       * 第一排再往上：只认顶栏（搜索框 / 版本号），不往左侧的分类栏走。
       * 分类栏现在窄了一半，几何上离第一排海报更近，松一点就又变成"往上按一下窜到分类"；
       * 想切分类按左键进竖栏，路径是分开的。
       */
      const top = cands.filter((c) => tierOf(c.el) === 0)
      if (!top.length) return
      pool = top
    }
  } else if (dir === 'up' || dir === 'down') {
    /*
     * 同层优先。
     * 焦点在「电影」那个分类按钮上按一下「下」，按几何最近的是右边第一排海报（它们离得也近），
     * 于是一按就窜进卡片网格里 —— 用户的预期是「电影 → 剧集」。
     * 所以先把「和当前焦点同一层」的候选挑出来：chip 之间先互相走，海报之间先互相走，
     * 这一层走空了才让给下一层（chip 往下走到排序按钮、或者走到第一排海报）。
     */
    const curTier = tierOf(cur)
    // 顶栏（搜索框 / 更新按钮）往下按，先回海报网格，别先落进左边那条分类竖栏
    const order = curTier === 1 ? [1, 2, 0] : [2, 1, 0]
    for (const t of order) {
      const sub = cands.filter((c) => tierOf(c.el) === t)
      if (sub.length) {
        pool = sub
        break
      }
    }
  }
  if (!pool.length) return
  pool.sort((a, b) => a.score - b.score)
  paint(pool[0].el)
}

function activate(): void {
  const el = cur
  if (!el) {
    focusFirst()
    return
  }
  const tag = el.tagName.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    el.focus()
    return
  }
  el.click()
  invalidateFocusCache()
  // 点了之后页面可能整块换掉，稍后把焦点落到新页面的第一个可点上
  window.setTimeout(() => {
    if (!cur || !document.contains(cur)) focusFirst()
    else invalidateFocusCache()
  }, 60)
}

/** 返回键：能退就退，退到首页返回 false 交给原生决定是否退出 */
export function goBackInApp(): boolean {
  const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
  if (idx > 0) {
    window.history.back()
    return true
  }
  const path = window.location.hash.replace(/^#/, '')
  if (path && path !== '/') {
    window.location.hash = '#/'
    return true
  }
  return false
}

/**
 * 原生按键入口：MainActivity 的 dispatchKeyEvent 把按键转成这里的调用。
 * 播放页优先交给播放器（左右快进退、OK 暂停），其它页面走空间导航。
 */
export function handleKey(key: string): boolean {
  const inPlayer = window.location.hash.startsWith('#/play/')
  if (inPlayer && playerOps) {
    if (key === 'left') {
      playerOps.seek(-10)
      return true
    }
    if (key === 'right') {
      playerOps.seek(10)
      return true
    }
    if (key === 'enter') {
      playerOps.toggle()
      return true
    }
  }
  if (key === 'up' || key === 'down' || key === 'left' || key === 'right') {
    moveFocus(key)
    return true
  }
  if (key === 'enter') {
    activate()
    return true
  }
  return false
}

/** 启动：接管原生按键 + 键盘（插了 USB 键盘也能用）+ 触摸时收起焦点框 */
export function initTvNav(): () => void {
  const w = window as unknown as {
    __tvKey?: (k: string) => boolean
    __tvBack?: () => boolean
  }
  w.__tvKey = handleKey
  w.__tvBack = () => goBackInApp()

  const onKey = (e: KeyboardEvent): void => {
    const map: Record<string, string> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
      Enter: 'enter',
      ' ': 'enter'
    }
    const k = map[e.key]
    if (!k) return
    e.preventDefault()
    handleKey(k)
  }

  // 只有真的点了一下（鼠标/触摸/飞鼠按键）才退出遥控器模式。
  // 只动鼠标不作数——电视上鼠标稍微一晃焦点框就没了，看着像"被抢"。
  const onPointer = (): void => {
    keyMode = false
    document.body.classList.remove('tv-keys')
  }

  window.addEventListener('keydown', onKey)
  window.addEventListener('pointerdown', onPointer, true)

  /*
   * 版面是会动的：骨架换成真卡片、分页又挂进来一批、图片加载完高度才定下来。
   * 这几种情况下焦点元素可能被整块替换或甩到屏幕外——用户看到的就是"框没了"或"跳回第一张"。
   * 所以隔一会儿核一次：节点没了先按身份找回来，找不回才重落第一个。
   */
  const PANEL = PANEL_SEL

  const tick = window.setInterval(() => {
    if (!keyMode) return
    // 弹层（换源面板、选集抽屉、确认框、更新弹窗）冒出来了，焦点要跟进去，不然方向键还在背后乱跑
    const panel = document.querySelector<HTMLElement>(PANEL)
    if (panel && (!cur || !panel.contains(cur))) {
      const first = collect().find((el) => panel.contains(el))
      if (first) {
        paint(first)
        return
      }
    }
    if (!cur) return
    if (!document.contains(cur)) {
      if (!restoreFocus()) focusFirst()
      return
    }
    ensureVisible(cur)
  }, 400)

  return () => {
    window.clearInterval(tick)
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('pointerdown', onPointer, true)
  }
}
