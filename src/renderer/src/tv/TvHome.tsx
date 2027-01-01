import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { HistoryGroup, Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { useStore } from '@/store'
import { focusFirstTv, focusTvElement } from './tvFocus'
import { TvPoster } from './TvPoster'
import { claimRestore, findFocusTarget, getViewSnapshot, type ViewSnapshot } from './tvViewMemory'

function clean(items: Vod[] | undefined): Vod[] {
  const seen = new Set<string>()
  const out: Vod[] = []
  for (const v of items ?? []) {
    if (!v || !v.name || !v.siteId || !v.vodId) continue
    const k = `${v.siteId}-${v.vodId}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(v)
  }
  return out
}

function yearNum(v: Vod): number {
  const m = String(v.year ?? '').match(/\d{4}/)
  return m ? Number(m[0]) : 0
}

function sameFeed(a: Vod[], b: Vod[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (
      x.siteId !== y.siteId ||
      x.vodId !== y.vodId ||
      x.name !== y.name ||
      x.year !== y.year ||
      x.pic !== y.pic ||
      x.remarks !== y.remarks
    ) {
      return false
    }
  }
  return true
}

function sortLatest(items: Vod[]): Vod[] {
  return items
    .map((v, i) => ({ v, i }))
    .sort((a, b) => yearNum(b.v) - yearNum(a.v) || a.i - b.i)
    .map((x) => x.v)
}

function progressOf(g: HistoryGroup): number {
  const it = g.items[0]
  if (!it || !it.duration) return 0
  return Math.max(0, Math.min(100, Math.round((it.position / it.duration) * 100)))
}

interface TvCardProps {
  title: string
  sub?: string
  pic?: string
  progress?: number
  fallback?: string
  siteId?: string
  vodId?: string
  rememberKey?: string
  onClick: () => void
}

const TvCard = memo(
  function TvCard({ title, sub, pic, progress = 0, fallback = '影片', siteId, vodId, rememberKey, onClick }: TvCardProps): JSX.Element {
    return (
      <button type="button" className="tv-card" data-tv-focus data-tv-remember={rememberKey} onClick={onClick} title={title}>
        <span className="tv-card-pic">
          <TvPoster src={pic} name={title} siteId={siteId} vodId={vodId} fallbackText={fallback} />
          {progress > 0 ? <span className="tv-card-progress"><i style={{ width: `${progress}%` }} /></span> : null}
        </span>
        <span className="tv-card-name">{title}</span>
        {sub ? <span className="tv-card-sub">{sub}</span> : null}
      </button>
    )
  },
  // 同一个片源条目数据刷新时卡片展示字段没变就不重绘；点击回调里只用到同一 siteId/vodId，无需因闭包换引用重绘
  (a, b) =>
    a.title === b.title &&
    a.sub === b.sub &&
    a.pic === b.pic &&
    a.progress === b.progress &&
    a.fallback === b.fallback &&
    a.siteId === b.siteId &&
    a.vodId === b.vodId &&
    a.rememberKey === b.rememberKey
)

// 泳道横向只挂当前可视范围 ± 几张卡（旧电视 WebView 一次挂 36 张海报太重）；
// 两侧用等高占位撑住滚动宽度，卡片位置/滚动条长度和全量渲染完全一致
const LANE_INITIAL = 8
const LANE_OVERSCAN = 1
/** 焦点卡片前后额外挂载的张数：快速连按方向键时，下一张卡必须已经在 DOM 里 */
const LANE_FOCUS_AHEAD = 2
const LANE_FOCUS_BEHIND = 1
/** 窗口扩展/回收按整批进行，避免每按一次右键就挂载或卸载一张卡 */
const LANE_CHUNK = 3

const Lane = memo(function Lane({
  title,
  sub,
  items,
  keys,
  idx,
  laneKey,
  restoreScrollLeft,
  restoreFocusKey
}: {
  title: string
  sub?: string
  items: React.ReactNode[]
  keys: string[]
  idx: number
  laneKey: string
  restoreScrollLeft?: number
  restoreFocusKey?: string
}): JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null)
  const total = items.length
  const initial = LANE_INITIAL
  const overscan = LANE_OVERSCAN
  // 返回首页恢复：把目标卡片直接纳入首帧挂载窗口，避免它还未挂载就被迫落回默认按钮
  const restoreTargetRef = useRef(restoreFocusKey ? keys.indexOf(restoreFocusKey) : -1)
  const restoreScrollRef = useRef(restoreScrollLeft)
  const restoreScrollAppliedRef = useRef(false)
  const targetIdx = restoreTargetRef.current
  const initialWinRef = useRef<{ s: number; e: number } | null>(null)
  if (!initialWinRef.current) {
    if (targetIdx >= 0) {
      const s = Math.max(0, targetIdx - 2)
      const e = Math.min(total, Math.max(targetIdx + 1 + LANE_FOCUS_AHEAD + 1, LANE_INITIAL))
      initialWinRef.current = { s, e }
    } else {
      initialWinRef.current = { s: 0, e: Math.min(total, initial) }
    }
  }
  const [win, setWin] = useState(() => initialWinRef.current ?? { s: 0, e: Math.min(total, initial) })
  const winRef = useRef(win)
  const focusIdxRef = useRef(targetIdx >= 0 && targetIdx < total ? targetIdx : -1)
  // 1080p 电视高度≤760 时卡片被压到 140px、泳道间距 14px，默认值直接对齐，避免首次挂载多一次重排 + 重渲染
  const metricRef = useRef({ pitch: 154, gap: 14 })
  const [metric, setMetric] = useState(metricRef.current)

  const measure = (): void => {
    const row = rowRef.current
    if (!row) return
    const cards = row.querySelectorAll<HTMLElement>('.tv-card')
    const c0 = cards[0]
    if (!c0) return
    const w = c0.getBoundingClientRect().width
    if (w < 2) return
    const c1 = cards[1]
    const gap = c1 ? c1.getBoundingClientRect().left - c0.getBoundingClientRect().left - w : metricRef.current.gap
    const pitch = w + (gap > 0 ? gap : 10)
    if (Math.abs(pitch - metricRef.current.pitch) > 0.5 || Math.abs(gap - metricRef.current.gap) > 0.5) {
      metricRef.current = { pitch, gap }
      setMetric(metricRef.current)
    }
  }

  const syncWindow = useCallback((defer = false): void => {
    const row = rowRef.current
    if (!row) return
    const { pitch } = metricRef.current
    if (pitch <= 0) return
    // 行内左侧 padding 10px；index 由滚动偏移反推当前可视首/尾卡
    const first = Math.max(0, Math.floor((row.scrollLeft - 10) / pitch))
    const last = Math.ceil((row.scrollLeft + row.clientWidth - 10) / pitch)
    const focusIdx = focusIdxRef.current
    const cur = winRef.current
    const focusInWindow = focusIdx < 0 || focusIdx >= total
    const focusOK =
      focusInWindow ||
      (focusIdx >= cur.s && focusIdx + 1 + LANE_FOCUS_AHEAD <= cur.e)
    const viewOK = first >= cur.s && last <= cur.e - overscan
    // 常见情况：焦点仍在已挂载窗口内且可视区没越界，直接跳过，不触发任何状态更新
    if (focusOK && viewOK) return
    // 刚切换泳道/快速连按时 focusIdx 与 scrollLeft 可能短暂不同步，两边的需求都并进目标窗口
    const winFirst =
      focusIdx >= 0 && focusIdx < total ? Math.min(first, Math.max(0, focusIdx - LANE_FOCUS_BEHIND)) : first
    const winLast =
      focusIdx >= 0 && focusIdx < total
        ? Math.max(last, Math.min(total, focusIdx + 1 + LANE_FOCUS_AHEAD))
        : last
    const desiredS = Math.max(0, Math.min(total, winFirst - overscan))
    const desiredE = Math.min(total, Math.max(desiredS + 1, winLast + overscan))
    let s = Math.max(0, Math.min(cur.s, Math.max(0, total - 1)))
    let e = Math.max(Math.min(s + 1, total), Math.min(cur.e, total))
    // 向前/向后扩展时一次多挂 LANE_CHUNK 张；回收则要等超出至少 2 批才做，减少 DOM 抖动
    if (s > desiredS) s = Math.max(0, desiredS - LANE_CHUNK)
    else if (s < desiredS - LANE_CHUNK * 2) s = desiredS
    if (e < desiredE) e = Math.min(total, desiredE + LANE_CHUNK)
    else if (e > desiredE + LANE_CHUNK * 2) e = Math.max(s + 1, desiredE)
    s = Math.max(0, Math.min(s, Math.max(0, total - 1)))
    e = Math.min(total, Math.max(Math.min(s + 1, total), e))
    if (winRef.current.s === s && winRef.current.e === e) return
    winRef.current = { s, e }
    const apply = (): void => setWin({ s, e })
    if (defer) startTransition(apply)
    else apply()
  }, [total, overscan])

  const onRowFocus = (ev: React.FocusEvent<HTMLDivElement>): void => {
    const row = rowRef.current
    const target = ev.target as HTMLElement | null
    if (!row || !target || !target.classList.contains('tv-card')) return
    const { pitch } = metricRef.current
    if (pitch <= 0) return
    const rr = row.getBoundingClientRect()
    const tr = target.getBoundingClientRect()
    const contentX = tr.left - rr.left + row.scrollLeft
    const idx = Math.round((contentX - 10) / pitch)
    focusIdxRef.current = Math.max(0, Math.min(total - 1, idx))
    syncWindow(false)
  }

  const onRowBlur = (ev: React.FocusEvent<HTMLDivElement>): void => {
    const row = rowRef.current
    const next = ev.relatedTarget as Node | null
    if (row && next && row.contains(next)) return
    focusIdxRef.current = -1
    syncWindow(true)
  }

  useLayoutEffect(() => {
    measure()
    const row = rowRef.current
    if (row && restoreScrollRef.current != null && !restoreScrollAppliedRef.current) {
      restoreScrollAppliedRef.current = true
      row.scrollLeft = Math.max(0, restoreScrollRef.current)
    }
    syncWindow(false)
  }, [total, syncWindow])

  const { pitch, gap } = metric
  const s = Math.max(0, Math.min(win.s, Math.max(0, total - 1)))
  const e = Math.max(Math.min(s + 1, total), Math.min(win.e, total))
  const leftPad = s > 0 ? s * pitch - gap : 0
  const rightPad = e < total ? (total - e) * pitch - gap : 0

  return (
    <section className="tv-lane" data-lane-idx={idx} data-lane-key={laneKey}>
      <div className="tv-lane-head">
        <h2>{title}</h2>
        {sub ? <span>{sub}</span> : null}
      </div>
      <div
        className="tv-lane-row"
        ref={rowRef}
        tabIndex={-1}
        onScroll={() => syncWindow(true)}
        onFocus={onRowFocus}
        onBlur={onRowBlur}
      >
        {leftPad > 0 ? <span className="tv-lane-spacer" style={{ width: `${leftPad}px` }} aria-hidden="true" /> : null}
        {items.slice(s, e)}
        {rightPad > 0 ? <span className="tv-lane-spacer" style={{ width: `${rightPad}px` }} aria-hidden="true" /> : null}
      </div>
    </section>
  )
})

const HOME_FEED_TTL = 5 * 60 * 1000
const homeFeedCache: {
  movie?: Vod[]
  tv?: Vod[]
  show?: Vod[]
  anime?: Vod[]
  at: number
} = { at: 0 }
const backdropCache = new Map<string, string>()
const decodedBackdrops = new Map<string, { img: HTMLImageElement; promise: Promise<boolean> }>()
const readyBackdrops = new Map<string, string>()

export function TvHome(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  // 从其他页面返回首页时，带回离开前的滚动位置与焦点卡片；首次进入则为空
  const restoreSnapRef = useRef<ViewSnapshot | null | undefined>(undefined)
  if (restoreSnapRef.current === undefined) restoreSnapRef.current = getViewSnapshot(location.key)
  const restoreSnap = restoreSnapRef.current
  const restorePendingRef = useRef(Boolean(restoreSnap?.focus))
  const restoredRef = useRef(false)
  const history = useStore((s) => s.history)
  const [movie, setMovie] = useState<Vod[]>([])
  const [tv, setTv] = useState<Vod[]>([])
  const [show, setShow] = useState<Vod[]>([])
  const [anime, setAnime] = useState<Vod[]>([])
  const [loading, setLoading] = useState(true)
  const [heroIdx, setHeroIdx] = useState(0)
  const [dotsFocused, setDotsFocused] = useState(false)
  const [backdrop, setBackdrop] = useState('')
  const [heroBgBad, setHeroBgBad] = useState(false)
  const [heroOpening, setHeroOpening] = useState(false)
  const heroOpeningRef = useRef(false)
  const backdropCacheRef = useRef(backdropCache)
  const decodedBackdropsRef = useRef(decodedBackdrops)
  const readyBackdropsRef = useRef(readyBackdrops)
  const lanesRef = useRef<HTMLDivElement>(null)
  const lanePosRef = useRef<{ top: number; bottom: number }[]>([])
  const scrollRafRef = useRef(0)
  const [laneRange, setLaneRange] = useState({ s: 0, e: 1 })
  const laneRangeRef = useRef({ s: 0, e: 1 })
  /** 当前焦点所在泳道：快速连按上下键时把当前泳道及相邻泳道留在挂载窗口内，避免焦点卡片被卸载 */
  const focusLaneRef = useRef(-1)
  /**
   * 首屏渲染完成后，空闲时把其余泳道一次性挂好并常驻到离开首页：
   * 首页只有 6 条泳道，连续上下键跨行时不再逐条挂载/卸载整行卡片，按键帧就不会被整行重绘卡住。
   */
  const allLanesMountedRef = useRef(false)
  const [laneH, setLaneH] = useState(329)

  // 异步解码 Hero 横版底图：首次显示/轮播切图前先 decode 完，避免全屏大图同步解码造成几百毫秒长帧
  const warmBackdrop = useCallback((url: string): Promise<boolean> => {
    if (!url) return Promise.resolve(false)
    const map = decodedBackdropsRef.current
    const hit = map.get(url)
    if (hit) return hit.promise
    let resolveDone: (ok: boolean) => void = () => undefined
    const promise = new Promise<boolean>((resolve) => {
      resolveDone = resolve
    })
    const im = new Image()
    im.decoding = 'async'
    im.onload = () => {
      const dec = (im as HTMLImageElement & { decode?: () => Promise<void> }).decode
      if (typeof dec === 'function') {
        dec.call(im).then(
          () => resolveDone(im.naturalWidth > 0),
          () => resolveDone(im.naturalWidth > 0)
        )
      } else {
        resolveDone(im.naturalWidth > 0)
      }
    }
    im.onerror = () => resolveDone(false)
    im.src = url
    map.set(url, { img: im, promise })
    if (map.size > 3) {
      const first = map.keys().next().value
      if (first) map.delete(first)
    }
    return promise
  }, [])

  useEffect(() => {
    let alive = true
    const readCache = (key: string): Vod[] => {
      try {
        const db = JSON.parse(localStorage.getItem(key) || 'null') as { items?: Vod[] }
        return clean(db?.items)
      } catch {
        return []
      }
    }
    const fresh = Date.now() - homeFeedCache.at < HOME_FEED_TTL && Boolean(homeFeedCache.movie && homeFeedCache.tv && homeFeedCache.show && homeFeedCache.anime)
    if (fresh) {
      // 从设置/搜索返回首页：直接复用内存里的片单，不再走一遍 4 路原生桥 + 大 JSON 解析
      setMovie(homeFeedCache.movie!)
      setTv(homeFeedCache.tv!)
      setShow(homeFeedCache.show!)
      setAnime(homeFeedCache.anime!)
      setLoading(false)
      return
    }
    const cachedMovie = homeFeedCache.movie ?? readCache('moviesmx.feed.movie')
    const cachedTv = homeFeedCache.tv ?? readCache('moviesmx.feed.tv')
    const cachedShow = homeFeedCache.show ?? readCache('moviesmx.feed.show')
    const cachedAnime = homeFeedCache.anime ?? readCache('moviesmx.feed.anime')
    if (cachedMovie.length) setMovie(cachedMovie)
    if (cachedTv.length) setTv(cachedTv)
    if (cachedShow.length) setShow(cachedShow)
    if (cachedAnime.length) setAnime(cachedAnime)
    Promise.allSettled([
      window.api.categoryFeed('movie', 0).then((r) => {
        const list = clean(r.items)
        homeFeedCache.movie = list
        // 和当前/缓存片单一致就不更新 state，避免后台返回时整页泳道无意义重渲染造成 200ms+ 卡顿
        if (alive) startTransition(() => setMovie((prev) => (sameFeed(prev, list) ? prev : list)))
      }),
      window.api.categoryFeed('tv', 0).then((r) => {
        const list = clean(r.items)
        homeFeedCache.tv = list
        if (alive) startTransition(() => setTv((prev) => (sameFeed(prev, list) ? prev : list)))
      }),
      window.api.categoryFeed('show', 0).then((r) => {
        const list = clean(r.items)
        homeFeedCache.show = list
        if (alive) startTransition(() => setShow((prev) => (sameFeed(prev, list) ? prev : list)))
      }),
      window.api.categoryFeed('anime', 0).then((r) => {
        const list = clean(r.items)
        homeFeedCache.anime = list
        if (alive) startTransition(() => setAnime((prev) => (sameFeed(prev, list) ? prev : list)))
      })
    ]).finally(() => {
      if (
        homeFeedCache.movie &&
        homeFeedCache.tv &&
        homeFeedCache.show &&
        homeFeedCache.anime
      ) {
        homeFeedCache.at = Date.now()
      }
      if (alive) setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [])

  // 首页不再加载漫威/DC 编年史（体积大、扫描全站）；改为普通分类流的热门综艺 / 热门动漫

  const heroItems = useMemo(() => {
    const picks: Vod[] = []
    const push = (v: Vod): void => {
      if (!v || picks.some((x) => x.siteId === v.siteId && x.vodId === v.vodId)) return
      picks.push(v)
    }
    const movieLatest = sortLatest(movie)
    const tvLatest = sortLatest(tv)
    for (let i = 0; i < 4; i++) {
      if (tvLatest[i]) push(tvLatest[i])
      if (movieLatest[i]) push(movieLatest[i])
    }
    return picks.slice(0, 6)
  }, [movie, tv])

  useEffect(() => {
    if (heroIdx >= heroItems.length) setHeroIdx(0)
  }, [heroIdx, heroItems.length])

  const HERO_INTERVAL = 9000
  const advanceHero = (): void => {
    if (!dotsFocused && heroItems.length > 1) setHeroIdx((i) => (i + 1) % heroItems.length)
  }

  useEffect(() => {
    if (heroItems.length <= 1 && dotsFocused) setDotsFocused(false)
  }, [dotsFocused, heroItems.length])

  const hero = heroItems[heroIdx] ?? null
  const heroKey = hero ? `${hero.name}|${hero.year ?? ''}` : ''
  const keyOf = useCallback((v: Vod): string => `${v.name}|${v.year ?? ''}`, [])

  useEffect(() => {
    setHeroBgBad(false)
    if (!hero) {
      setBackdrop('')
      return
    }
    let alive = true
    const api = (window.api.meta as unknown as { backdrop?: (n: string, y: string) => Promise<{ url: string } | null> }).backdrop
    if (!api) {
      setBackdrop('')
      return
    }
    const key = keyOf(hero)
    const showWhenDecoded = (url: string): void => {
      void warmBackdrop(url).then((ok) => {
        if (!ok) return
        readyBackdropsRef.current.set(key, url)
        if (alive) setBackdrop(url)
      })
    }
    const cached = backdropCacheRef.current.get(key)
    if (cached) {
      showWhenDecoded(cached)
    } else {
      void api(hero.name, hero.year ?? '')
        .then((res) => {
          if (res?.url) {
            backdropCacheRef.current.set(key, res.url)
            showWhenDecoded(res.url)
          } else if (alive) {
            setBackdrop('')
          }
        })
        .catch(() => {
          if (alive) setBackdrop('')
        })
    }
    // 预取并预解码下一部 Hero 的横版底图：解码完成后直接记到 ready 表，切轮播时首帧就能用上
    const next = heroItems[(heroIdx + 1) % Math.max(1, heroItems.length)]
    if (next && next !== hero) {
      const nk = keyOf(next)
      const useNext = (url: string): void => {
        void warmBackdrop(url).then((ok) => {
          if (ok) readyBackdropsRef.current.set(nk, url)
        })
      }
      const cachedNext = backdropCacheRef.current.get(nk)
      if (cachedNext) {
        useNext(cachedNext)
      } else {
        void api(next.name, next.year ?? '')
          .then((res) => {
            if (res?.url) {
              backdropCacheRef.current.set(nk, res.url)
              useNext(res.url)
            }
          })
          .catch(() => undefined)
      }
    }
    return () => {
      alive = false
    }
  }, [hero, heroIdx, heroItems, keyOf, warmBackdrop])

  const heroBg = (heroKey && readyBackdropsRef.current.get(heroKey)) || backdrop || hero?.pic || ''
  useEffect(() => {
    if (heroBg) void warmBackdrop(heroBg)
  }, [heroBg, warmBackdrop])

  useEffect(() => {
    if ((!loading || heroItems.length > 0) && !restorePendingRef.current && !restoredRef.current) {
      focusFirstTv()
      const a = document.activeElement
      if (a && a !== document.body && a !== document.documentElement) restoredRef.current = true
    }
    // 启动开场覆盖层：首页第一次有内容（缓存或片源返回）后通知 tvIntro 可以开始退场
    if (loading && heroItems.length === 0) return
    const readyTimer = window.setTimeout(() => {
      window.dispatchEvent(new Event('mx:tv-home-ready'))
    }, 60)
    return () => window.clearTimeout(readyTimer)
  }, [loading, heroItems.length])

  // 从首页进场到其他页面再返回：恢复纵向滚动与离开前的焦点卡片/按钮，而不是跳回“立即播放”
  useEffect(() => {
    const snap = restoreSnap
    if (!snap || restoredRef.current) return
    if (loading && heroItems.length === 0) return
    const main = document.querySelector<HTMLElement>('.tv-main')
    if (!main) return
    let cancelled = false
    let timer = 0
    let tries = 0
    const applyTop = (): void => {
      if (!cancelled && main) main.scrollTop = snap.mainTop
    }
    const raf1 = window.requestAnimationFrame(() => {
      applyTop()
      window.requestAnimationFrame(applyTop)
    })
    const finishFallback = (): void => {
      restoredRef.current = true
      restorePendingRef.current = false
      claimRestore(location.key)
      focusFirstTv()
      applyTop()
    }
    if (!snap.focus) {
      restoredRef.current = true
      restorePendingRef.current = false
      claimRestore(location.key)
      timer = window.setTimeout(applyTop, 80)
      return () => {
        cancelled = true
        window.cancelAnimationFrame(raf1)
        window.clearTimeout(timer)
      }
    }
    const tryFocus = (): void => {
      if (cancelled) return
      const el = findFocusTarget(snap.focus)
      if (el) {
        restoredRef.current = true
        restorePendingRef.current = false
        claimRestore(location.key)
        applyTop()
        focusTvElement(el)
        return
      }
      tries++
      if (tries < 28) {
        timer = window.setTimeout(tryFocus, 50)
        return
      }
      finishFallback()
    }
    timer = window.setTimeout(tryFocus, 50)
    return () => {
      cancelled = true
      window.cancelAnimationFrame(raf1)
      window.clearTimeout(timer)
    }
  }, [loading, heroItems.length, restoreSnap, location.key])

  const openDetail = useCallback(
    (v: Vod): void => {
      navigate(`/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`, { state: v })
    },
    [navigate]
  )

  const playHero = async (): Promise<void> => {
    if (!hero || heroOpeningRef.current) return
    heroOpeningRef.current = true
    setHeroOpening(true)
    try {
      const d = await window.api.detail(hero.siteId, hero.vodId)
      const li = d?.lines?.findIndex((l) => l.episodes?.length) ?? -1
      if (d && li >= 0) {
        navigate(
          `/play/${encodeURIComponent(hero.siteId)}/${encodeURIComponent(hero.vodId)}/${li}/0?n=${encodeURIComponent(hero.name)}`
        )
        return
      }
    } catch {
      /* 详情失败就退回详情页重试 */
    }
    heroOpeningRef.current = false
    setHeroOpening(false)
    openDetail(hero)
  }

  const laneLimit = 12
  const continueGroups = useMemo(() => history.filter((g) => g.items?.length).slice(0, laneLimit), [history, laneLimit])
  const tvLane = useMemo(() => sortLatest(tv).slice(0, laneLimit), [tv, laneLimit])
  const movieLatest = useMemo(() => sortLatest(movie).slice(0, laneLimit), [movie, laneLimit])
  const movieHot = useMemo(() => {
    const seen = new Set(movieLatest.map((v) => `${v.siteId}|${v.vodId}`))
    return clean(movie)
      .filter((v) => !seen.has(`${v.siteId}|${v.vodId}`))
      .slice(0, laneLimit)
  }, [movie, movieLatest, laneLimit])
  const showLane = useMemo(() => clean(show).slice(0, laneLimit), [show, laneLimit])
  const animeLane = useMemo(() => clean(anime).slice(0, laneLimit), [anime, laneLimit])

  // 首页泳道数据（所有模式都只挂视口上下附近的泳道，其余用等高占位，卡片超出画面即卸载回收）
  const lanes = useMemo(() => {
    const out: { key: string; title: string; sub?: string; items: JSX.Element[]; keys: string[] }[] = []
    const cardKey = (v: Vod): string => `card:${v.siteId}:${v.vodId}`
    const makeCards = (list: Vod[], subOf: (v: Vod) => string): JSX.Element[] =>
      list.map((v) => (
        <TvCard
          key={`${v.siteId}-${v.vodId}`}
          title={v.name}
          sub={subOf(v)}
          pic={v.pic}
          fallback={v.name}
          siteId={v.siteId}
          vodId={v.vodId}
          rememberKey={cardKey(v)}
          onClick={() => openDetail(v)}
        />
      ))
    if (continueGroups.length) {
      out.push({
        key: 'continue',
        title: '继续观看',
        sub: '接着上次的进度看',
        items: continueGroups.map((g) => {
          const it = g.items[0]
          return (
            <TvCard
              key={g.key}
              title={g.name}
              sub={it?.epName || '继续播放'}
              pic={g.pic || it?.pic}
              progress={progressOf(g)}
              fallback={g.name}
              siteId={it?.siteId}
              vodId={it?.vodId}
              rememberKey={`continue:${g.key}`}
              onClick={() => {
                if (!it) return
                navigate(
                  `/play/${encodeURIComponent(it.siteId)}/${encodeURIComponent(it.vodId)}/${it.lineIndex}/${it.epIndex}?n=${encodeURIComponent(it.name)}`
                )
              }}
            />
          )
        }),
        keys: continueGroups.map((g) => `continue:${g.key}`)
      })
    }
    if (tvLane.length) {
      out.push({
        key: 'tv',
        title: '近期新剧',
        sub: '按年份排序',
        items: makeCards(tvLane, (v) => [v.remarks, v.year].filter(Boolean).join(' · ')),
        keys: tvLane.map(cardKey)
      })
    }
    if (movieLatest.length) {
      out.push({
        key: 'movie-latest',
        title: '近期电影',
        sub: '按年份排序',
        items: makeCards(movieLatest, (v) => [v.remarks, v.year].filter(Boolean).join(' · ')),
        keys: movieLatest.map(cardKey)
      })
    }
    if (movieHot.length) {
      out.push({
        key: 'movie-hot',
        title: '热门电影',
        sub: '新片与口碑片',
        items: makeCards(movieHot, (v) => [v.remarks, v.year].filter(Boolean).join(' · ')),
        keys: movieHot.map(cardKey)
      })
    }
    if (showLane.length) {
      out.push({
        key: 'show',
        title: '热门综艺',
        sub: '正在热播',
        items: makeCards(showLane, (v) => [v.remarks, v.year].filter(Boolean).join(' · ')),
        keys: showLane.map(cardKey)
      })
    }
    if (animeLane.length) {
      out.push({
        key: 'anime',
        title: '热门动漫',
        sub: '人气连载',
        items: makeCards(animeLane, (v) => [v.remarks, v.year].filter(Boolean).join(' · ')),
        keys: animeLane.map(cardKey)
      })
    }
    return out
  }, [continueGroups, tvLane, movieLatest, movieHot, showLane, animeLane, navigate, openDetail])

  // 不再后台一次性解码全部海报：卡片离开画面即卸载，避免旧电视把海报位图长期占在内存里
  // 泳道全部按 .tv-main 当前滚动可视区挂载，画面之外自动回收
  const measureLaneTops = useCallback((): void => {
    const main = document.querySelector<HTMLElement>('.tv-main')
    const wrap = lanesRef.current
    if (!main || !wrap) return
    const els = wrap.querySelectorAll<HTMLElement>('[data-lane-idx]')
    if (!els.length) {
      lanePosRef.current = []
      return
    }
    const mainRect = main.getBoundingClientRect()
    const base = main.scrollTop - mainRect.top
    const out: { top: number; bottom: number }[] = []
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      const idx = Number(el.dataset.laneIdx)
      const r = el.getBoundingClientRect()
      const top = r.top + base
      out[idx] = { top, bottom: top + r.height }
    }
    lanePosRef.current = out
  }, [])

  // 滚动时只读缓存的泳道位置，不再每个 scroll 事件读取所有泳道的 boundingClientRect/offsetHeight 触发布局
  const syncLanes = useCallback((defer = false): void => {
    if (allLanesMountedRef.current) return
    const main = document.querySelector<HTMLElement>('.tv-main')
    const cached = lanePosRef.current
    if (!main || !cached.length) return
    const st = main.scrollTop
    const vh = main.clientHeight || 540
    const from = st - vh * 0.45
    const to = st + vh * 1.45
    let s = -1
    let e = -1
    for (let i = 0; i < cached.length; i++) {
      const pos = cached[i]
      if (!pos) continue
      if (pos.bottom >= from && pos.top <= to) {
        if (s < 0) s = i
        e = i + 1
      }
    }
    // 焦点所在泳道及前后相邻泳道也纳入挂载窗口：主页面 smooth 滚动尚未追上焦点时，
    // 下一行卡片仍已在 DOM 中，连按方向下键可以连续切换，不会卡在当前行或把焦点丢给滚动容器
    const fl = focusLaneRef.current
    if (fl >= 0 && fl < cached.length) {
      if (s < 0) {
        s = fl
        e = fl + 1
      } else {
        s = Math.min(s, Math.max(0, fl - 1))
        e = Math.max(e, Math.min(cached.length, fl + 2))
      }
    }
    if (s < 0) return
    if (laneRangeRef.current.s === s && laneRangeRef.current.e === e) return
    laneRangeRef.current = { s, e }
    const apply = (): void => setLaneRange({ s, e })
    // 滚动时新挂载整条泳道是最大的 JS 长任务来源：放进 transition，React 18 可把挂载按时间片让出主线程
    if (defer) startTransition(apply)
    else apply()
  }, [])

  useEffect(() => {
    const main = document.querySelector<HTMLElement>('.tv-main')
    if (!main) return
    const schedule = (): void => {
      if (scrollRafRef.current) return
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = 0
        syncLanes(true)
      })
    }
    main.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    return () => {
      main.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      if (scrollRafRef.current) {
        window.cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = 0
      }
    }
  }, [syncLanes])

  const onLanesFocus = useCallback(
    (e: React.FocusEvent<HTMLDivElement>): void => {
      const target = e.target as HTMLElement | null
      const lane = target?.closest<HTMLElement>('[data-lane-idx]')
      if (!lane) return
      const idx = Number(lane.dataset.laneIdx)
      if (!Number.isFinite(idx) || idx < 0) return
      if (focusLaneRef.current === idx) return
      focusLaneRef.current = idx
      // 相邻泳道的挂载/回收放进 transition，避免正在按键的这一帧被整条泳道重渲染阻塞
      syncLanes(true)
    },
    [syncLanes]
  )

  const onLanesBlur = useCallback(
    (e: React.FocusEvent<HTMLDivElement>): void => {
      const next = e.relatedTarget as Node | null
      const wrap = lanesRef.current
      if (wrap && next && wrap.contains(next)) return
      if (focusLaneRef.current === -1) return
      focusLaneRef.current = -1
      syncLanes(true)
    },
    [syncLanes]
  )

  // 首屏只挂当前可见泳道，稍后在空闲时把剩余泳道整批挂载并常驻，避免连续上下键时逐条挂/卸泳道
  useEffect(() => {
    const len = lanes.length
    if (!len) return
    if (allLanesMountedRef.current) {
      if (laneRangeRef.current.s !== 0 || laneRangeRef.current.e !== len) {
        laneRangeRef.current = { s: 0, e: len }
        startTransition(() => setLaneRange({ s: 0, e: len }))
      }
      return
    }
    let timer = 0
    let doneListener: (() => void) | null = null
    const mountAll = (): void => {
      if (allLanesMountedRef.current) return
      allLanesMountedRef.current = true
      laneRangeRef.current = { s: 0, e: len }
      startTransition(() => setLaneRange({ s: 0, e: len }))
    }
    const root = document.documentElement
    const introPlaying = root.classList.contains('tv-intro-on') || root.classList.contains('tv-intro-exit')
    if (introPlaying) {
      // 启动开场播放期间别把 6 条泳道 48 张卡全挂上来抢主线程，等开场收完再空闲挂载，保证开场顺滑
      doneListener = () => {
        timer = window.setTimeout(mountAll, 240)
      }
      window.addEventListener('mx:tv-intro-done', doneListener, { once: true })
      // 极端兜底：万一事件在监听前已经发过，2.6 秒后照常全量挂载
      timer = window.setTimeout(mountAll, 2600)
    } else {
      timer = window.setTimeout(mountAll, 120)
    }
    return () => {
      window.clearTimeout(timer)
      if (doneListener) window.removeEventListener('mx:tv-intro-done', doneListener)
    }
  }, [lanes.length])

  useLayoutEffect(() => {
    const len = lanes.length
    if (!len) return
    if (allLanesMountedRef.current) {
      if (laneRangeRef.current.s !== 0 || laneRangeRef.current.e !== len) {
        laneRangeRef.current = { s: 0, e: len }
        setLaneRange({ s: 0, e: len })
      }
      return
    }
    const r = laneRangeRef.current
    const s = Math.max(0, Math.min(r.s, len - 1))
    const e = Math.max(Math.min(len, s + 1), Math.min(r.e, len))
    if (s !== r.s || e !== r.e) {
      laneRangeRef.current = { s, e }
      setLaneRange({ s, e })
    }
  }, [lanes.length])

  // 泳道位置只在结构/行高变化时重新测量；滚动换窗口时不读布局、不触发布局抖动
  useLayoutEffect(() => {
    measureLaneTops()
    // 首帧先只保证当前屏的泳道立刻显示，下一屏泳道放进 transition 随后挂载，避免返回首页时一帧塞入两整条泳道
    syncLanes(true)
    const first = lanesRef.current?.querySelector<HTMLElement>('.tv-lane')
    const h = first?.offsetHeight ?? 0
    if (h > 40 && Math.abs(h - laneH) > 1) setLaneH(h)
  }, [lanes.length, laneH, measureLaneTops, syncLanes])

  return (
    <div className="tv-home">
      <section className="tv-hero" aria-label="焦点推荐">
        {hero ? (
          <>
            <div
              className={`tv-hero-bg${heroBgBad ? ' fallback' : ''}`}
              style={heroBg && !heroBgBad ? { backgroundImage: `url("${heroBg.replace(/"/g, '\\"')}")` } : undefined}
            >
              {heroBg && !heroBgBad ? (
                <img className="tv-hero-probe" src={heroBg} alt="" onError={() => setHeroBgBad(true)} />
              ) : null}
            </div>
            <div className="tv-hero-shade" />
            <div className="tv-hero-content">
              <div className="tv-hero-eyebrow">
                <span>MovieSMX 精选</span>
                {[hero.typeName, hero.year].filter(Boolean).length ? (
                  <em>{[hero.typeName, hero.year].filter(Boolean).join(' · ')}</em>
                ) : null}
              </div>
              <h1>{hero.name}</h1>
              {hero.remarks ? <div className="tv-hero-remarks">{hero.remarks}</div> : null}
              <p>{(hero.content || '点击查看详情并选择播放线路与剧集。').replace(/\s+/g, ' ').slice(0, 150)}</p>
              <div className="tv-hero-actions">
                <button type="button" className="tv-btn primary" data-tv-focus data-tv-default="1" data-tv-remember="hero-play" onClick={() => void playHero()}>
                  <Icon name="play" size={20} />
                  <span>{heroOpening ? '正在打开…' : '立即播放'}</span>
                </button>
                <button type="button" className="tv-btn" data-tv-focus data-tv-remember="hero-detail" onClick={() => openDetail(hero)}>
                  <Icon name="info" size={20} />
                  <span>查看详情</span>
                </button>
              </div>
            </div>
            <div
              className="tv-hero-dots"
              aria-label="推荐切换"
              onBlur={(e) => {
                const next = e.relatedTarget as Node | null
                if (!next || !e.currentTarget.contains(next)) setDotsFocused(false)
              }}
            >
              {heroItems.map((v, i) => (
                <button
                  key={`${v.siteId}-${v.vodId}`}
                  type="button"
                  className={`tv-dot${i === heroIdx ? ' active' : ''}`}
                  data-tv-focus
                  tabIndex={-1}
                  aria-label={`第 ${i + 1} 个推荐`}
                  aria-current={i === heroIdx}
                  onFocus={() => {
                    setDotsFocused(true)
                    setHeroIdx(i)
                  }}
                  onClick={() => {
                    setDotsFocused(true)
                    setHeroIdx(i)
                  }}
                />
              ))}
            </div>
            {heroItems.length > 1 && !dotsFocused ? (
              <div className="tv-hero-progress" aria-hidden="true">
                <i
                  key={`${heroKey}-${heroIdx}`}
                  style={{ animationDuration: `${HERO_INTERVAL}ms` }}
                  onAnimationEnd={advanceHero}
                />
              </div>
            ) : null}
          </>
        ) : (
          <div className="tv-hero-empty">
            {loading ? (
              <>
                <span className="spin" />
                <p>正在加载首页片单…</p>
              </>
            ) : (
              <>
                <h1>MovieSMX TV</h1>
                <p>片源暂时没有首页数据，可以先搜索或到设置里检查订阅源。</p>
                <button type="button" className="tv-btn primary" data-tv-focus data-tv-default="1" onClick={() => navigate('/search')}>
                  去搜索
                </button>
              </>
            )}
          </div>
        )}
      </section>

      <div
        className="tv-home-lanes"
        ref={lanesRef}
        onFocus={onLanesFocus}
        onBlur={onLanesBlur}
      >
        {lanes.map((lane, i) =>
          i >= laneRange.s && i < laneRange.e ? (
            <Lane
              key={lane.key}
              idx={i}
              laneKey={lane.key}
              title={lane.title}
              sub={lane.sub}
              items={lane.items}
              keys={lane.keys}
              restoreScrollLeft={restoreSnap?.lanes?.[lane.key]}
              restoreFocusKey={restoreSnap?.focus?.r}
            />
          ) : (
            <div
              key={`${lane.key}-ghost`}
              className="tv-lane-ghost"
              data-lane-idx={i}
              style={{ height: `${laneH}px` }}
              aria-hidden="true"
            />
          )
        )}

        {!loading && lanes.length === 0 ? (
          <div className="tv-empty">
            <Icon name="folder" size={28} />
            <p>暂无片单。可以先在设置里检查订阅源是否已同步。</p>
            <button type="button" className="tv-btn primary" data-tv-focus onClick={() => navigate('/settings')}>
              打开设置
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
