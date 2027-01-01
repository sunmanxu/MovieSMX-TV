import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { pinyin } from 'pinyin-pro'
import qrcode from 'qrcode-generator'
import type { DoubanHotItem, VodBundle } from '@shared/types'
import { CURATED } from '@shared/curated'
import { Icon } from '@/components/Icon'
import { loadSubs } from '@/store'
import { focusFirstTv } from './tvFocus'
import { syncTvFocusRing } from './tvFocusRing'
import { TvPoster } from './TvPoster'
import { cancelTvVoice, listenTvVoice } from './tvVoice'
import { onTvSearchQrKeyword, startTvSearchQr, stopTvSearchQr } from './tvSearchQr'

const RECENT_KEY = 'mx.recentSearch'
const RECENT_MAX = 10
const KEYS = [
  'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P',
  'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', '-',
  'Z', 'X', 'C', 'V', 'B', 'N', 'M', '·'
]
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']

const T9_KEYS: Array<{ key: string; letters: string }> = [
  { key: '1', letters: '' },
  { key: '2', letters: 'ABC' },
  { key: '3', letters: 'DEF' },
  { key: '4', letters: 'GHI' },
  { key: '5', letters: 'JKL' },
  { key: '6', letters: 'MNO' },
  { key: '7', letters: 'PQRS' },
  { key: '8', letters: 'TUV' },
  { key: '9', letters: 'WXYZ' },
  { key: '0', letters: '' }
]
const T9_LETTERS: Record<string, string> = Object.fromEntries(T9_KEYS.map((k) => [k.key, k.letters]))
const T9_CYCLE_MS = 1500

const HOT_PICKS: Array<{ name: string; year: string; kind: string }> = [
  { name: '流浪地球2', year: '2023', kind: '电影 · 科幻' },
  { name: '繁花', year: '2023', kind: '剧集 · 剧情' },
  { name: '奥本海默', year: '2023', kind: '电影 · 传记' },
  { name: '漫长的季节', year: '2023', kind: '剧集 · 悬疑' },
  { name: '周处除三害', year: '2023', kind: '电影 · 动作' },
  { name: '狂飙', year: '2023', kind: '剧集 · 犯罪' },
  { name: '哪吒之魔童降世', year: '2019', kind: '电影 · 动画' },
  { name: '三体', year: '2023', kind: '剧集 · 科幻' },
  { name: '让子弹飞', year: '2010', kind: '电影 · 剧情' },
  { name: '星际穿越', year: '2014', kind: '电影 · 科幻' },
  { name: '庆余年2', year: '2024', kind: '剧集 · 古装' },
  { name: '我的阿勒泰', year: '2024', kind: '剧集 · 剧情' },
  { name: '沙丘2', year: '2024', kind: '电影 · 科幻' },
  { name: '琅琊榜', year: '2015', kind: '剧集 · 古装' },
  { name: '疯狂动物城', year: '2016', kind: '电影 · 动画' },
  { name: '隐秘的角落', year: '2020', kind: '剧集 · 悬疑' }
]

type PadMode = 't9' | 'qwerty'

const DOMESTIC_STATIC = new Set(['流浪地球2', '繁花', '漫长的季节', '周处除三害', '狂飙', '哪吒之魔童降世', '三体', '让子弹飞', '庆余年2', '我的阿勒泰', '琅琊榜', '隐秘的角落'])

function fallbackHotItems(): DoubanHotItem[] {
  return HOT_PICKS.map((h, i) => ({
    name: h.name,
    year: h.year,
    kind: h.kind.split(' · ')[0] || '电影',
    region: '',
    area: DOMESTIC_STATIC.has(h.name) ? 'domestic' : 'overseas',
    score: undefined,
    pic: '',
    rank: i + 1
  }))
}

interface TitleEntry {
  name: string
  year?: string
  pyFull: string
  pyInit: string
}

interface Suggestion extends TitleEntry {
  score: number
}

const pyCache = new Map<string, { full: string; init: string }>()
// 搜索补全词库跨页面挂载缓存：避免每次进搜索都读缓存片单、重算拼音、走一遍漫威/DC 大接口
const searchPoolCache: { at: number; pool: TitleEntry[] } = { at: 0, pool: [] }
const SEARCH_POOL_TTL = 5 * 60 * 1000

function pyKeys(name: string): { full: string; init: string } {
  const hit = pyCache.get(name)
  if (hit) return hit
  let full = ''
  let init = ''
  try {
    const arr = pinyin(name, { toneType: 'none', type: 'array' }) as string[]
    full = arr.join('').toLowerCase().replace(/[^a-z0-9]/g, '')
    const ini = pinyin(name, { pattern: 'first', toneType: 'none', type: 'array' }) as string[]
    init = ini.join('').toLowerCase().replace(/[^a-z0-9]/g, '')
  } catch {
    full = name.toLowerCase().replace(/[^a-z0-9]/g, '')
    init = full
  }
  const v = { full, init }
  pyCache.set(name, v)
  return v
}

function makeEntry(name: string, year?: string): TitleEntry {
  const { full, init } = pyKeys(name)
  return { name, year, pyFull: full, pyInit: init }
}

function readRecent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

function writeRecent(list: string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)))
  } catch {
    /* ignore */
  }
}

function normQ(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】/\\]/g, '')
}

function mergeTitles(target: Map<string, TitleEntry>, entries: Array<{ name?: string; year?: string }>): void {
  for (const raw of entries) {
    const name = String(raw?.name ?? '').trim()
    if (!name) continue
    const k = normQ(name)
    if (!k || target.has(k)) continue
    target.set(k, makeEntry(name, raw.year ? String(raw.year) : undefined))
  }
}

function readCachedFeed(storageKey: string): Array<{ name?: string; year?: string }> {
  try {
    const db = JSON.parse(localStorage.getItem(storageKey) || 'null') as { items?: Array<{ name?: string; year?: string }> }
    return Array.isArray(db?.items) ? db.items : []
  } catch {
    return []
  }
}

/** 匹配词在片名中第一次出现的位置；按去标点后的位置也尝试一次，给补全词加高亮 */
function matchRange(title: string, q: string): { start: number; len: number } | null {
  const lower = title.toLowerCase()
  const lq = q.trim().toLowerCase()
  if (!lq) return null
  const direct = lower.indexOf(lq)
  if (direct >= 0) return { start: direct, len: lq.length }
  // 只有包含中文时才走去标点匹配；纯拼音靠候选列表展示中文片名
  if (!/[\u4e00-\u9fff]/.test(lq)) return null
  const nq = normQ(q)
  if (!nq) return null
  const chars: Array<{ ch: string; idx: number }> = []
  for (let i = 0; i < title.length; i++) {
    const ch = title[i]
    if (!/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】/\\]/.test(ch)) {
      chars.push({ ch: ch.toLowerCase(), idx: i })
    }
  }
  const joined = chars.map((x) => x.ch).join('')
  const at = joined.indexOf(nq)
  if (at < 0) return null
  const from = chars[at].idx
  const to = chars[Math.min(chars.length - 1, at + nq.length - 1)].idx
  return { start: from, len: to - from + 1 }
}

/** 流式搜索分片回来时不打乱已经显示的卡片顺序，新命中的条目追加到末尾，焦点不会跟着跳走 */
function stabilizeBundleOrder(prev: VodBundle[], next: VodBundle[]): VodBundle[] {
  if (!prev.length) return next
  const order = new Map(prev.map((b, i) => [b.name, i]))
  const nextPos = new Map(next.map((b, i) => [b.name, i]))
  return next.slice().sort((a, b) => {
    const ai = order.has(a.name) ? (order.get(a.name) as number) : prev.length + (nextPos.get(a.name) ?? 0)
    const bi = order.has(b.name) ? (order.get(b.name) as number) : prev.length + (nextPos.get(b.name) ?? 0)
    return ai - bi
  })
}

export function TvSearch(): JSX.Element {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const wd = params.get('wd') ?? ''
  const [draft, setDraft] = useState(wd)
  const [items, setItems] = useState<VodBundle[]>([])
  const [loading, setLoading] = useState(Boolean(wd))
  const [error, setError] = useState('')
  const [recent, setRecent] = useState<string[]>(readRecent)
  const [padMode, setPadMode] = useState<PadMode>('qwerty')
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [voiceTip, setVoiceTip] = useState('')
  const [qrOpen, setQrOpen] = useState(false)
  const [qrStarting, setQrStarting] = useState(false)
  const [qrUrl, setQrUrl] = useState('')
  const [qrImg, setQrImg] = useState('')
  const [qrError, setQrError] = useState('')
  const [qrTip, setQrTip] = useState('')
  const [qrExpired, setQrExpired] = useState(false)
  const [dockOpen, setDockOpen] = useState(!wd)
  const [hotItems, setHotItems] = useState<DoubanHotItem[]>(fallbackHotItems)
  const [hotLoading, setHotLoading] = useState(true)
  const [sourceFilter, setSourceFilter] = useState('all')
  const [pool, setPool] = useState<TitleEntry[]>(() => CURATED.map((x) => makeEntry(x.name)))
  const inputRef = useRef<HTMLInputElement>(null)
  const resultRef = useRef<HTMLDivElement>(null)
  const resultFocusRef = useRef('')
  const padRef = useRef<{ key: string; at: number; char: string } | null>(null)
  const qrOpenRef = useRef(false)
  const qrReturnRef = useRef<HTMLElement | null>(null)
  const qrRunRef = useRef(0)
  const qrCloseRef = useRef<HTMLButtonElement>(null)
  const qrTimerRef = useRef<number | null>(null)
  const voiceLayerRef = useRef<HTMLDivElement>(null)
  const voiceRafRef = useRef<number>(0)
  const voiceTargetRef = useRef(0.08)
  const voiceCurrentRef = useRef(0.08)
  const voiceLastLevelRef = useRef(0)
  const voiceRunRef = useRef(0)
  const holdTimerRef = useRef<number | null>(null)
  const holdFiredRef = useRef(false)
  const wdRef = useRef(wd)
  wdRef.current = wd

  useEffect(() => {
    let alive = true
    void loadSubs().catch(() => {
      if (alive) {
        /* 读取订阅源数量失败时按 0 个源显示，不影响搜索 */
      }
    })
    return () => {
      alive = false
    }
  }, [])

  // 换关键词时把右侧滚动区拉回顶部，避免从底部结果回到上面时标题被裁掉
  useEffect(() => {
    const main = document.querySelector<HTMLElement>('.tv-search-main')
    if (main) main.scrollTop = 0
    setDraft(wd)
    if (wd.trim()) return
    // 从结果页返回成空关键词时，组件不会重新挂载：把搜索面板重新展开并聚焦输入框
    setDockOpen(true)
    padRef.current = null
    const t = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 60)
    return () => window.clearTimeout(t)
  }, [wd])

  useEffect(() => {
    const t = window.setTimeout(() => {
      if (inputRef.current) inputRef.current.focus({ preventScroll: true })
      else {
        const inResults = resultRef.current?.querySelector<HTMLElement>('[data-tv-focus]')
        if (inResults) inResults.focus({ preventScroll: true })
        else focusFirstTv()
      }
    }, 120)
    return () => window.clearTimeout(t)
  }, [])

  /* 热门推荐：真实抓取豆瓣实时热门电影 + 实时热门剧集，失败时退回内置片单 */
  useEffect(() => {
    let alive = true
    const load = async (): Promise<void> => {
      try {
        const api = (window.api as unknown as { doubanHot?: (force?: boolean) => Promise<DoubanHotItem[]> }).doubanHot
        if (!api) return
        const rows = await api(false)
        if (alive && Array.isArray(rows) && rows.length) setHotItems(rows)
      } catch {
        /* 保留内置兜底片单 */
      } finally {
        if (alive) setHotLoading(false)
      }
    }
    void load()
    return () => {
      alive = false
    }
  }, [])

  /* 搜索补全词库：精选片单 + 漫威/DC 片池 + 首页缓存 + 播放历史 + 最近搜索 */
  useEffect(() => {
    let alive = true
    if (Date.now() - searchPoolCache.at < SEARCH_POOL_TTL && searchPoolCache.pool.length) {
      const map = new Map<string, TitleEntry>()
      mergeTitles(map, searchPoolCache.pool)
      mergeTitles(map, readRecent().map((name) => ({ name })))
      setPool(Array.from(map.values()))
      return
    }
    const map = new Map<string, TitleEntry>()
    mergeTitles(map, CURATED.map((x) => ({ name: x.name })))
    mergeTitles(map, readCachedFeed('moviesmx.feed.movie'))
    mergeTitles(map, readCachedFeed('moviesmx.feed.tv'))
    mergeTitles(map, readRecent().map((name) => ({ name })))
    const apply = (): void => {
      if (alive) setPool(Array.from(map.values()))
    }
    apply()
    void Promise.allSettled([
      window.api.ip.feed('marvel').then((r) => mergeTitles(map, r.items ?? [])),
      window.api.ip.feed('dc').then((r) => mergeTitles(map, r.items ?? [])),
      window.api.library.history().then((groups) => mergeTitles(map, (groups ?? []).map((g) => ({ name: g.name }))))
    ]).then(() => {
      if (!alive) return
      const list = Array.from(map.values())
      searchPoolCache.pool = list
      searchPoolCache.at = Date.now()
      setPool(list)
    })
    return () => {
      alive = false
    }
  }, [])

  const isLatinDraft = useMemo(() => /^[a-z0-9\s'-]+$/i.test(draft.trim()), [draft])

  const suggestions = useMemo<Suggestion[]>(() => {
    const q = draft.trim()
    if (!q) return []
    const lq = q.toLowerCase()
    const nq = normQ(q)
    const nqAscii = lq.replace(/[^a-z0-9]/g, '')
    const latin = /^[a-z0-9]+$/.test(nqAscii) && /^[a-z0-9\s'-]+$/i.test(q)
    const out: Suggestion[] = []
    for (const item of pool) {
      const lower = item.name.toLowerCase()
      const exact = lower === lq
      let sc = -1
      if (exact) {
        sc = 130
      } else if (!latin) {
        const nn = normQ(item.name)
        if (lower.startsWith(lq) || nn.startsWith(nq)) sc = 100
        else if (lower.includes(lq) || nn.includes(nq)) sc = 60
        if (sc < 0) continue
        sc -= Math.min(24, item.name.length) * 0.3
      } else {
        if (!nqAscii) continue
        if (item.pyInit.startsWith(nqAscii)) sc = 105
        else if (item.pyFull.startsWith(nqAscii)) sc = 100
        else if (item.pyInit.includes(nqAscii)) sc = 80
        else if (item.pyFull.includes(nqAscii)) sc = 70
        else if (lower.includes(lq)) sc = 65
        if (sc < 0) continue
        sc -= Math.min(24, item.name.length) * 0.25
      }
      if (item.year) sc += 1
      out.push({ ...item, score: sc })
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 8)
  }, [draft, pool])

  const focusFirstResultCard = (targetWd: string): void => {
    const poster = resultRef.current?.querySelector<HTMLElement>('.tv-poster-card[data-tv-focus]')
    const fallback = resultRef.current?.querySelector<HTMLElement>('[data-tv-focus]')
    const first = poster ?? fallback
    if (!first) return
    // 焦点先落在加载中的结果页控件上时，不要提前标记为“已聚焦首张海报”，等结果回来再移一次
    if (poster) resultFocusRef.current = targetWd
    first.focus({ preventScroll: true })
    if (poster) first.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' })
  }

  useEffect(() => {
    let alive = true
    if (!wd.trim()) {
      setItems([])
      setLoading(false)
      setError('')
      resultFocusRef.current = ''
      return
    }
    setLoading(true)
    setError('')
    setSourceFilter('all')
    // 换关键词时先清空上一轮结果，避免旧结果短暂挂在新标题下，也避免焦点落到即将被替换的旧卡片上
    setItems([])
    resultFocusRef.current = ''
    const streamId = `${Date.now()}-${Math.random()}`
    const off = window.api.onSearchChunk((sid, list) => {
      if (alive && sid === streamId) setItems((prev) => stabilizeBundleOrder(prev, list))
    })
    window.api
      .search(wd, streamId)
      .then((list) => {
        if (alive) setItems((prev) => stabilizeBundleOrder(prev, list))
      })
      .catch((err: Error) => {
        if (alive) setError(err.message)
      })
      .finally(() => {
        if (alive) setLoading(false)
        off()
      })
    return () => {
      alive = false
      off()
    }
  }, [wd])

  useEffect(() => {
    if (!items.length || resultFocusRef.current === wd) return
    const t = window.setTimeout(() => {
      if (resultFocusRef.current === wd) return
      focusFirstResultCard(wd)
    }, 180)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, wd])

  // 结果增补或筛选后如果当前焦点卡片跑出可视区，立刻滚回可见位置，避免“焦点消失”
  useEffect(() => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!active || !resultRef.current?.contains(active)) return
    const scroller = document.querySelector<HTMLElement>('.tv-search-main')
    if (!scroller) return
    const ar = active.getBoundingClientRect()
    const sr = scroller.getBoundingClientRect()
    if (ar.top < sr.top + 4 || ar.bottom > sr.bottom - 4) {
      active.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' })
    }
  }, [items, sourceFilter])

  // 结果页挂载/返回后，只要焦点还落在 body 就接住并送到首张海报（流式追加不能把焦点甩丢）
  useEffect(() => {
    if (!wd.trim() || dockOpen) return
    const t = window.setTimeout(() => {
      const active = document.activeElement
      if (!active || active === document.body || active === document.documentElement) focusFirstResultCard(wd)
    }, 0)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wd, dockOpen, loading, items.length])

  const sourceCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const b of items) {
      const seen = new Set<string>()
      for (const s of b.items) {
        const name = s.siteName || s.siteId
        if (!name || seen.has(name)) continue
        seen.add(name)
        map.set(name, (map.get(name) ?? 0) + 1)
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4)
  }, [items])

  const filteredItems = useMemo(() => {
    if (sourceFilter === 'all') return items
    return items.filter((b) => b.items.some((s) => (s.siteName || s.siteId) === sourceFilter))
  }, [items, sourceFilter])

  const submit = (q = draft): void => {
    const text = q.trim()
    if (!text) return
    setDraft(text)
    setVoiceTip('')
    setDockOpen(false)
    padRef.current = null
    setRecent((prev) => {
      const next = [text, ...prev.filter((x) => x !== text)].slice(0, RECENT_MAX)
      writeRecent(next)
      return next
    })
    setParams({ wd: text })
  }

  const reopenDock = (): void => {
    setDockOpen(true)
    window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 60)
  }

  const focusFirstPadKey = (): void => {
    window.requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('.tv-dock-pad .tv-dock-grid [data-tv-focus]')
      el?.focus({ preventScroll: true })
    })
  }

  const focusInput = (): void => {
    inputRef.current?.focus({ preventScroll: true })
  }

  const focusActiveTab = (): void => {
    const el = document.querySelector<HTMLElement>('.tv-dock-tabs button.active')
    ;(el ?? inputRef.current)?.focus({ preventScroll: true })
  }

  const focusAbovePad = (): void => {
    const candidate = document.querySelector<HTMLElement>('.tv-candidate-box .tv-candidate-chip')
    ;(candidate ?? inputRef.current)?.focus({ preventScroll: true })
  }

  const focusFirstSuggestOrKey = (): void => {
    const candidate = document.querySelector<HTMLElement>('.tv-candidate-box .tv-candidate-chip')
    if (candidate) candidate.focus({ preventScroll: true })
    else focusFirstPadKey()
  }

  const focusFirstAction = (): void => {
    const el = document.querySelector<HTMLElement>('.tv-dock-actions [data-tv-focus]')
    ;(el ?? inputRef.current)?.focus({ preventScroll: true })
  }

  const clearHoldTimer = (): void => {
    if (holdTimerRef.current != null) {
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
  }

  const startHold = (action: () => void): void => {
    clearHoldTimer()
    holdFiredRef.current = false
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null
      holdFiredRef.current = true
      action()
    }, 600)
  }

  /** 支持点击/OK 上屏，也支持长按（触屏、鼠标、遥控器按住 OK）执行第二动作 */
  const holdHandlers = (
    onTap: () => void,
    onHold: () => void
  ): {
    onClick: () => void
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => void
    onPointerUp: () => void
    onPointerLeave: () => void
    onPointerCancel: () => void
    onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => void
    onKeyUp: (e: ReactKeyboardEvent<HTMLButtonElement>) => void
  } => ({
    onClick: () => {
      if (holdFiredRef.current) {
        holdFiredRef.current = false
        return
      }
      onTap()
    },
    onPointerDown: (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return
      holdFiredRef.current = false
      startHold(onHold)
    },
    onPointerUp: clearHoldTimer,
    onPointerLeave: clearHoldTimer,
    onPointerCancel: clearHoldTimer,
    onKeyDown: (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      holdFiredRef.current = false
      startHold(onHold)
    },
    onKeyUp: (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      clearHoldTimer()
      if (holdFiredRef.current) {
        holdFiredRef.current = false
        return
      }
      onTap()
    }
  })

  const pressKey = (k: string): void => {
    padRef.current = null
    setVoiceTip('')
    const ch = /^[A-Z]$/.test(k) ? k.toLowerCase() : k
    setDraft((v) => (v.length < 40 ? v + ch : v))
  }

  const appendSpace = (): void => {
    padRef.current = null
    setVoiceTip('')
    setDraft((v) => (v.length && !v.endsWith(' ') && v.length < 40 ? `${v} ` : v))
  }

  const backspace = (): void => {
    padRef.current = null
    setVoiceTip('')
    setDraft((v) => v.slice(0, -1))
  }

  const clearDraft = (): void => {
    padRef.current = null
    setVoiceTip('')
    setDraft('')
  }

  const pressDigit = (k: string): void => {
    padRef.current = null
    setVoiceTip('')
    setDraft((v) => (v.length < 40 ? v + k : v))
  }

  /** 九宫格拼音键：同一个键 1.5 秒内连按切换字母（2 → A → B → C），方便拼出完整拼音 */
  const pressT9 = (key: string): void => {
    setVoiceTip('')
    if (key === '1') {
      // 1 键作为拼音分词分隔符，插入后候选匹配会自动忽略分隔符
      padRef.current = null
      setDraft((v) => {
        if (!v || /\s$|'$/.test(v)) return v
        return v.length < 40 ? `${v}'` : v
      })
      return
    }
    if (key === '0') {
      padRef.current = null
      appendSpace()
      return
    }
    const letters = T9_LETTERS[key] ?? ''
    if (!letters) return
    const now = Date.now()
    const prev = padRef.current
    if (prev && prev.key === key && now - prev.at < T9_CYCLE_MS) {
      const idx = letters.indexOf(prev.char)
      const nextChar = letters[(idx + 1) % letters.length]
      const out = nextChar.toLowerCase()
      setDraft((v) => (v.length ? v.slice(0, -1) + out : out))
      padRef.current = { key, at: now, char: nextChar }
      return
    }
    const first = letters[0]
    const out = first.toLowerCase()
    setDraft((v) => (v.length < 40 ? v + out : v))
    padRef.current = { key, at: now, char: first }
  }

  const focusVoiceButton = (): void => {
    window.setTimeout(() => {
      if (document.querySelector('.tv-voice-layer')) return
      const btn = document.querySelector<HTMLElement>('.tv-dock-voice:not(.tv-dock-qr)')
      if (btn && document.contains(btn)) btn.focus({ preventScroll: true })
    }, 50)
  }

  const cancelVoice = (): void => {
    if (!voiceBusy) return
    voiceRunRef.current += 1
    window.cancelAnimationFrame(voiceRafRef.current)
    void cancelTvVoice()
    setVoiceBusy(false)
    setVoiceTip('')
    focusVoiceButton()
  }

  const startVoice = async (): Promise<void> => {
    if (voiceBusy) return
    const runId = ++voiceRunRef.current
    setVoiceBusy(true)
    setVoiceTip('')
    voiceTargetRef.current = 0.08
    voiceCurrentRef.current = 0.08
    voiceLastLevelRef.current = performance.now()
    window.cancelAnimationFrame(voiceRafRef.current)
    const tick = (now: number): void => {
      const el = voiceLayerRef.current
      if (el) {
        if (now - voiceLastLevelRef.current > 220) voiceTargetRef.current *= 0.93
        const cur = voiceCurrentRef.current
        const next = cur + (voiceTargetRef.current - cur) * 0.2
        voiceCurrentRef.current = next
        const level = Math.max(0, Math.min(1, next))
        el.style.setProperty('--w1', (0.88 + level * 0.24).toFixed(3))
        el.style.setProperty('--o1', (0.18 + level * 0.82).toFixed(3))
        el.style.setProperty('--w2', (0.76 + level * 0.42).toFixed(3))
        el.style.setProperty('--o2', (0.1 + level * 0.6).toFixed(3))
        el.style.setProperty('--w3', (0.64 + level * 0.64).toFixed(3))
        el.style.setProperty('--o3', (0.05 + level * 0.4).toFixed(3))
        el.style.setProperty('--orb-scale', (1 + level * 0.04).toFixed(3))
        el.style.setProperty('--orb-glow', (0.28 + level * 0.72).toFixed(3))
      }
      if (runId === voiceRunRef.current) {
        voiceRafRef.current = window.requestAnimationFrame(tick)
      }
    }
    voiceRafRef.current = window.requestAnimationFrame(tick)
    let submitted = false
    try {
      const r = await listenTvVoice({
        onLevel: (level) => {
          voiceTargetRef.current = Math.max(0.06, Math.min(1, level))
          voiceLastLevelRef.current = performance.now()
        }
      })
      if (runId !== voiceRunRef.current) return
      setVoiceBusy(false)
      if (r.ok && r.text) {
        submitted = true
        submit(r.text)
      } else if (r.cancelled) {
        setVoiceTip('')
      } else {
        setVoiceTip(r.error || '语音输入不可用')
      }
    } finally {
      if (runId === voiceRunRef.current) {
        window.cancelAnimationFrame(voiceRafRef.current)
        setVoiceBusy(false)
        if (!submitted) focusVoiceButton()
      }
    }
  }

  const changePad = (mode: PadMode): void => {
    padRef.current = null
    setPadMode(mode)
    // 键盘布局切换后立刻把悬浮焦点框对齐到当前输入方式按钮，避免停留在旧布局高度
    window.requestAnimationFrame(() => syncTvFocusRing())
    window.setTimeout(() => syncTvFocusRing(), 120)
  }

  const clearQrTimer = (): void => {
    if (qrTimerRef.current) {
      window.clearTimeout(qrTimerRef.current)
      qrTimerRef.current = null
    }
  }

  const closeQr = (): void => {
    qrRunRef.current += 1
    const back = qrReturnRef.current
    qrReturnRef.current = null
    qrOpenRef.current = false
    setQrOpen(false)
    setQrStarting(false)
    setQrUrl('')
    setQrImg('')
    setQrError('')
    setQrTip('')
    setQrExpired(false)
    clearQrTimer()
    void stopTvSearchQr()
    if (back) {
      window.setTimeout(() => {
        if (!qrOpenRef.current && document.contains(back)) back.focus({ preventScroll: true })
      }, 60)
    }
  }

  const openQr = async (): Promise<void> => {
    if (qrStarting) return
    const runId = ++qrRunRef.current
    clearQrTimer()
    qrReturnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    qrOpenRef.current = true
    setQrOpen(true)
    setQrStarting(true)
    setQrError('')
    setQrTip('')
    setQrExpired(false)
    setQrUrl('')
    setQrImg('')
    const r = await startTvSearchQr(draft, recent)
    if (runId !== qrRunRef.current) return
    if (!qrOpenRef.current) {
      void stopTvSearchQr()
      return
    }
    setQrStarting(false)
    if (!r.ok || !r.url) {
      setQrError(r.error || '扫码服务启动失败')
      return
    }
    setQrUrl(r.url)
    try {
      const q = qrcode(0, 'M')
      q.addData(r.url)
      q.make()
      setQrImg(q.createDataURL(7, 4))
    } catch {
      setQrError('二维码生成失败，请重试')
    }
    const ttl = Math.max(1000, (r.expiresAt ?? Date.now() + 600000) - Date.now())
    qrTimerRef.current = window.setTimeout(() => {
      setQrExpired(true)
      void stopTvSearchQr()
    }, ttl)
  }

  useEffect(() => {
    let disposed = false
    let handle: { remove: () => Promise<void> } | null = null
    void onTvSearchQrKeyword((ev) => {
      if (!qrOpenRef.current) return
      const text = String(ev.keyword ?? '').trim()
      if (ev.action === 'clear') {
        setDraft('')
        setVoiceTip('')
        setQrTip('已清空电视搜索框')
        return
      }
      if (!text) return
      setDraft(text)
      setVoiceTip('')
      if (ev.action === 'sync') {
        setQrTip(`已同步到搜索框：${text}`)
        return
      }
      closeQr()
      submit(text)
    }).then((h) => {
      if (disposed) void h?.remove()
      else handle = h
    })
    return () => {
      disposed = true
      void handle?.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!qrOpen) return
    const t = window.setTimeout(() => qrCloseRef.current?.focus({ preventScroll: true }), 80)
    return () => window.clearTimeout(t)
  }, [qrOpen])

  useEffect(() => {
    if (!qrOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeQr()
      }
    }
    const onBack = (e: Event): void => {
      // 安卓硬件返回键走 mx:back，不能让它绕过弹窗直接把页面退掉
      e.preventDefault()
      closeQr()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mx:back', onBack)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mx:back', onBack)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrOpen])

  useEffect(() => {
    if (!wd || !dockOpen || qrOpen || voiceBusy) return
    const onBack = (e: Event): void => {
      e.preventDefault()
      setDockOpen(false)
      window.setTimeout(() => {
        if (wdRef.current === wd) focusFirstResultCard(wd)
      }, 80)
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wd, dockOpen, qrOpen, voiceBusy])

  useEffect(() => {
    if (!voiceBusy) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cancelVoice()
      }
    }
    const onBack = (e: Event): void => {
      e.preventDefault()
      cancelVoice()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mx:back', onBack)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mx:back', onBack)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceBusy])

  useEffect(() => {
    return () => {
      clearQrTimer()
      clearHoldTimer()
      qrOpenRef.current = false
      qrRunRef.current += 1
      qrReturnRef.current = null
      voiceRunRef.current += 1
      window.cancelAnimationFrame(voiceRafRef.current)
      void cancelTvVoice()
      void stopTvSearchQr()
    }
  }, [])

  const renderTitle = (title: string): JSX.Element => {
    const hit = matchRange(title, draft)
    if (!hit) return <>{title}</>
    return (
      <>
        {title.slice(0, hit.start)}
        <mark>{title.slice(hit.start, hit.start + hit.len)}</mark>
        {title.slice(hit.start + hit.len)}
      </>
    )
  }

  const onGridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowUp') return
    const target = e.target as HTMLElement | null
    if (!target) return
    const grid = e.currentTarget
    const buttons = Array.from(grid.querySelectorAll<HTMLElement>('[data-tv-focus]'))
    const idx = buttons.indexOf(target)
    const cols = grid.classList.contains('ten') ? 10 : 3
    if (idx < 0 || idx >= cols) return
    e.preventDefault()
    e.stopPropagation()
    focusAbovePad()
  }

  const showDock = !wd || dockOpen
  const hotOverseas = hotItems.filter((h) => h.area === 'overseas').slice(0, 6)
  const hotDomestic = hotItems.filter((h) => h.area === 'domestic').slice(0, 6)
  const renderHotItem = (h: DoubanHotItem, i: number): JSX.Element => (
    <button
      key={h.name}
      type="button"
      className="tv-hot-item"
      data-tv-focus
      onClick={() => submit(h.name)}
      title={`搜索 ${h.name}`}
    >
      <span className="tv-hot-rank">{String(i + 1).padStart(2, '0')}</span>
      <span className="tv-hot-body">
        <b>{h.name}</b>
        <small>
          {[h.year, h.kind, h.score ? `豆瓣 ${h.score.toFixed(1)}` : ''].filter(Boolean).join(' · ')}
        </small>
      </span>
      <Icon name="chevron-right" size={18} />
    </button>
  )
  const renderHotLists = (
    <>
      <div className="tv-explore-section-head">
        <h2>豆瓣实时热门</h2>
        <span>{hotLoading ? '正在更新…' : '热剧 · 热门电影 · 遥控器确认即搜'}</span>
      </div>
      <div className="tv-hot-cols">
        <section className="tv-hot-col" aria-label="国外热门">
          <div className="tv-hot-col-head">
            <b>国外</b>
            <small>海外热播</small>
          </div>
          <div className="tv-hot-list">
            {hotOverseas.length ? hotOverseas.map(renderHotItem) : <div className="tv-hot-empty">暂无国外热门</div>}
          </div>
        </section>
        <section className="tv-hot-col" aria-label="国内热门">
          <div className="tv-hot-col-head">
            <b>国内</b>
            <small>华语热播</small>
          </div>
          <div className="tv-hot-list">
            {hotDomestic.length ? hotDomestic.map(renderHotItem) : <div className="tv-hot-empty">暂无国内热门</div>}
          </div>
        </section>
      </div>
    </>
  )

  return (
    <div className="tv-page tv-search-page">
      <div className={`tv-search-layout${showDock ? '' : ' dock-closed'}`}>
        {showDock ? (
          <aside className="tv-search-dock" aria-label="搜索与小键盘">
            <div className="tv-dock-searchbar">
              <Icon name="search" size={19} />
              <input
                ref={inputRef}
                data-tv-focus
                data-tv-default="1"
                inputMode="none"
                autoComplete="off"
                value={draft}
                placeholder="输入片名 · 语音 / 扫码 / 键盘"
                onChange={(e) => {
                  setDraft(e.target.value)
                  setVoiceTip('')
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    submit()
                    return
                  }
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    e.stopPropagation()
                    focusFirstSuggestOrKey()
                  }
                }}
              />
              <button
                type="button"
                className={`tv-dock-voice${voiceBusy ? ' busy' : ''}`}
                data-tv-focus
                disabled={voiceBusy}
                aria-label="语音输入"
                title="语音输入"
                onClick={() => void startVoice()}
              >
                <Icon name="mic" size={19} />
              </button>
              <button
                type="button"
                className="tv-dock-voice tv-dock-qr"
                data-tv-focus
                aria-label="手机扫码输入"
                title="手机扫码输入"
                onClick={() => void openQr()}
              >
                <Icon name="qr" size={19} />
              </button>
            </div>

            {voiceTip ? <div className="tv-dock-msg">语音：{voiceTip}</div> : null}

            {draft.trim() ? (
              <div
                className="tv-candidate-box"
                aria-label={isLatinDraft ? '拼音候选词' : '片名候选词'}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    e.stopPropagation()
                    focusInput()
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    e.stopPropagation()
                    focusFirstPadKey()
                  }
                }}
              >
                {suggestions.length ? (
                  <div className="tv-candidate-list">
                    {suggestions.slice(0, 6).map((s) => (
                      <button
                        key={s.name}
                        type="button"
                        className="tv-candidate-chip"
                        data-tv-focus
                        onClick={() => submit(s.name)}
                      >
                        <b>{renderTitle(s.name)}</b>
                        {s.year ? <em>{s.year}</em> : null}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="tv-candidate-empty">没有匹配候选，直接点搜索试试</span>
                )}
              </div>
            ) : null}

            <div className="tv-dock-pad">
              {padMode === 't9' ? (
                <div className="tv-dock-grid three" onKeyDown={onGridKeyDown}>
                  {T9_KEYS.map((k) => (
                    <button
                      key={k.key}
                      type="button"
                      className={`tv-dock-key t9-key${k.key === '1' ? ' t9-fn' : ''}${k.key === '0' ? ' t9-zero' : ''}`}
                      data-tv-focus
                      {...holdHandlers(
                        () => pressT9(k.key),
                        () => pressDigit(k.key)
                      )}
                    >
                      <span className="t9-num">{k.key}</span>
                      {k.key === '1' ? (
                        <span className="t9-sub">分词</span>
                      ) : k.key === '0' ? (
                        <span className="t9-sub">空格</span>
                      ) : (
                        <b className="t9-letters">{k.letters}</b>
                      )}
                    </button>
                  ))}
                </div>
              ) : null}

              {padMode === 'qwerty' ? (
                <div className="tv-dock-grid ten" onKeyDown={onGridKeyDown}>
                  <Fragment key="digits">
                    {DIGITS.map((d) => (
                      <button
                        key={`d-${d}`}
                        type="button"
                        className="tv-dock-key qwerty-key digit-key"
                        data-tv-focus
                        onClick={() => pressDigit(d)}
                      >
                        {d}
                      </button>
                    ))}
                  </Fragment>
                  {[KEYS.slice(0, 10), KEYS.slice(10, 20), KEYS.slice(20)].map((row, ri) => (
                    <Fragment key={ri}>
                      {ri === 2 ? <span className="tv-dock-key-gap" aria-hidden="true" /> : null}
                      {row.map((k) => (
                        <button key={k} type="button" className="tv-dock-key qwerty-key" data-tv-focus onClick={() => pressKey(k)}>
                          {k}
                        </button>
                      ))}
                    </Fragment>
                  ))}
                </div>
              ) : null}

              <div
                className="tv-dock-actions"
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    e.stopPropagation()
                    focusActiveTab()
                  }
                }}
              >
                <button type="button" className="tv-dock-key action" data-tv-focus onClick={appendSpace}>
                  空格
                </button>
                <button type="button" className="tv-dock-key action" data-tv-focus onClick={clearDraft}>
                  清空
                </button>
                <button
                  type="button"
                  className="tv-dock-key action"
                  data-tv-focus
                  {...holdHandlers(backspace, clearDraft)}
                >
                  退格
                </button>
                <button type="button" className="tv-dock-key action accent" data-tv-focus onClick={() => submit()}>
                  搜索
                </button>
              </div>

              <div
                className="tv-dock-tabs"
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    e.stopPropagation()
                    focusFirstAction()
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    e.stopPropagation()
                  }
                }}
              >
                <span>输入方式</span>
                <button
                  type="button"
                  className={padMode === 'qwerty' ? 'active' : ''}
                  data-tv-focus
                  onClick={() => changePad('qwerty')}
                >
                  字母
                </button>
                <button
                  type="button"
                  className={padMode === 't9' ? 'active' : ''}
                  data-tv-focus
                  onClick={() => changePad('t9')}
                >
                  拼音
                </button>
              </div>
            </div>
          </aside>
        ) : null}

        <main className={`tv-search-main${wd ? '' : ' is-explore'}`}>
          {wd ? (
            <div ref={resultRef} className="tv-results">
              <div className="tv-results-top">
                <div>
                  <h1>“{wd}”的结果</h1>
                  <p>
                    {loading
                      ? `正在搜索已启用的订阅影视源 · 已命中 ${items.length} 部`
                      : `共 ${items.length} 部 · ${sourceCounts.length} 个来源`}
                  </p>
                </div>
                <div className="tv-result-meta">
                  <span className="tv-result-pill active">订阅源搜索</span>
                  <span className="tv-result-pill">{loading ? `搜索中 · ${items.length} 项` : `已完成 · ${items.length} 项`}</span>
                  {showDock ? (
                    <button type="button" className="tv-result-pill clickable" data-tv-focus onClick={() => setDockOpen(false)}>
                      收起搜索框
                    </button>
                  ) : (
                    <button type="button" className="tv-result-pill clickable" data-tv-focus onClick={reopenDock}>
                      <Icon name="search" size={15} />
                      展开搜索框
                    </button>
                  )}
                </div>
              </div>

              <div className="tv-source-row">
                <button
                  type="button"
                  className={`tv-source-chip${sourceFilter === 'all' ? ' active' : ''}`}
                  data-tv-focus
                  onClick={() => setSourceFilter('all')}
                >
                  全部 <em>{items.length}</em>
                </button>
                {sourceCounts.map(([name, count]) => (
                  <button
                    key={name}
                    type="button"
                    className={`tv-source-chip${sourceFilter === name ? ' active' : ''}`}
                    data-tv-focus
                    onClick={() => setSourceFilter(name)}
                  >
                    {name} <em>{count}</em>
                  </button>
                ))}
              </div>

              <div className="tv-results-status">
                搜索 · {loading ? '正在汇总各订阅源' : '已完成'} · {filteredItems.length} 个命中
              </div>

              {error ? <div className="tv-notice error">搜索失败：{error}</div> : null}
              {!loading && !filteredItems.length && !error ? (
                <>
                  <div className="tv-hint">没搜到，换个片名或拼音试试，或检查设置里的订阅源。</div>
                  {renderHotLists}
                </>
              ) : null}

              <div className="tv-poster-grid tv-result-grid">
                {filteredItems.map((b) => {
                  const first = b.items[0]
                  return (
                    <button
                      key={b.name}
                      type="button"
                      className="tv-poster-card"
                      data-tv-focus
                      onClick={() =>
                        navigate(`/detail/${encodeURIComponent(first.siteId)}/${encodeURIComponent(first.vodId)}`, { state: first })
                      }
                    >
                      <span className="tv-poster-pic">
                        <TvPoster src={b.pic} name={b.name} siteId={first.siteId} vodId={first.vodId} fallbackText={b.name} />
                        {b.items.length > 1 ? <em>{b.items.length} 源</em> : null}
                        <i className="tv-poster-src">{first.siteName || first.siteId}</i>
                      </span>
                      <b>{b.name}</b>
                      <small>{[b.remarks, b.year].filter(Boolean).join(' · ') || first.typeName || `${b.items.length} 条线路`}</small>
                    </button>
                  )
                })}
                {loading && !filteredItems.length
                  ? Array.from({ length: 10 }, (_, i) => (
                      <div className="tv-poster-card skeleton" key={i}>
                        <span className="tv-poster-pic" />
                        <span className="tv-skel-line" />
                      </div>
                    ))
                  : null}
              </div>
            </div>
          ) : (
            <div className="tv-explore">
              {renderHotLists}
            </div>
          )}
        </main>
      </div>

      {qrOpen ? (
        <div className="tv-modal-mask" onClick={closeQr}>
          <div
            className="tv-modal tv-qr-modal"
            role="dialog"
            aria-modal="true"
            aria-label="手机扫码输入"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tv-qr-code">
              {qrStarting ? (
                <div className="tv-qr-loading">二维码生成中…</div>
              ) : qrImg && !qrError && !qrExpired ? (
                <img src={qrImg} alt="手机扫码输入二维码" />
              ) : (
                <div className="tv-qr-placeholder">
                  <Icon name="qr" size={72} />
                </div>
              )}
            </div>
            <div className="tv-qr-info">
              <span className="tv-qr-eyebrow">MOVIESMX · 手机扫码输入</span>
              <h2>{qrExpired ? '二维码已过期' : qrError ? '扫码输入不可用' : '手机输入 · 电视搜片'}</h2>
              {qrStarting ? (
                <p className="tv-qr-desc">正在准备扫码页面…</p>
              ) : qrError ? (
                <p className="tv-qr-desc error">{qrError}</p>
              ) : qrExpired ? (
                <p className="tv-qr-desc">二维码有效期为 10 分钟，请重新生成后再扫一次。</p>
              ) : (
                <p className="tv-qr-desc">
                  手机连接同一 Wi-Fi，用相机或浏览器扫码；输入片名后点「立即在电视上搜索」，电视会自动开始搜索。
                </p>
              )}
              {qrUrl && !qrError && !qrExpired ? <div className="tv-qr-url">{qrUrl}</div> : null}
              {!qrStarting && !qrError && !qrExpired ? (
                <div className={`tv-qr-status${qrTip ? ' ok' : ''}`}>
                  <i />
                  {qrTip || '等待手机输入…'}
                </div>
              ) : null}
              <div className="tv-qr-actions">
                {qrError || qrExpired ? (
                  <button
                    type="button"
                    className="tv-btn primary"
                    data-tv-focus
                    onClick={() => void openQr()}
                  >
                    重新生成
                  </button>
                ) : null}
                <button
                  ref={qrCloseRef}
                  type="button"
                  className="tv-btn"
                  data-tv-focus
                  onClick={closeQr}
                >
                  {qrError || qrExpired ? '关闭' : '关闭扫码'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {voiceBusy ? (
        <div ref={voiceLayerRef} className="tv-voice-layer" role="dialog" aria-modal="true" aria-label="语音搜索">
          <div className="tv-voice-wrap">
            <div className="tv-voice-orb-zone">
              <span className="tv-voice-wave w3" />
              <span className="tv-voice-wave w2" />
              <span className="tv-voice-wave w1" />
              <div className="tv-voice-orb">
                <svg width="92" height="112" viewBox="0 0 120 150" fill="none" aria-hidden="true">
                  <defs>
                    <linearGradient id="tvVoiceMicFill" x1="34" y1="8" x2="86" y2="102" gradientUnits="userSpaceOnUse">
                      <stop stopColor="#F8FBFF" />
                      <stop offset="1" stopColor="#CBDDFE" />
                    </linearGradient>
                  </defs>
                  <rect x="34" y="8" width="52" height="94" rx="26" fill="url(#tvVoiceMicFill)" />
                  <path
                    d="M22 62v7a38 38 0 0 0 76 0v-7"
                    stroke="rgba(235,244,255,.94)"
                    strokeWidth="7"
                    strokeLinecap="round"
                  />
                  <path d="M60 112v22" stroke="rgba(235,244,255,.94)" strokeWidth="7" strokeLinecap="round" />
                  <path d="M37 137h46" stroke="rgba(235,244,255,.94)" strokeWidth="7" strokeLinecap="round" />
                </svg>
              </div>
            </div>
            <div className="tv-voice-title">正在聆听…</div>
            <div className="tv-voice-sub">请说出片名，例如「流浪地球2」</div>
            <div className="tv-voice-hint">
              <kbd>OK</kbd>
              <span>说完自动搜索</span>
              <i>·</i>
              <kbd>返回</kbd>
              <span>取消</span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}