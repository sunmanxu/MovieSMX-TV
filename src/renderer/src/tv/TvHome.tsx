import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { HistoryGroup, Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { useStore } from '@/store'
import { focusFirstTv } from './tvFocus'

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
  onClick: () => void
}

function TvCard({ title, sub, pic, progress = 0, fallback = '影片', onClick }: TvCardProps): JSX.Element {
  const [bad, setBad] = useState(false)
  return (
    <button type="button" className="tv-card" data-tv-focus onClick={onClick} title={title}>
      <span className="tv-card-pic">
        {pic && !bad ? (
          <img src={pic} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />
        ) : (
          <span className="tv-card-fallback">{fallback.slice(0, 2)}</span>
        )}
        {progress > 0 ? <span className="tv-card-progress"><i style={{ width: `${progress}%` }} /></span> : null}
      </span>
      <span className="tv-card-name">{title}</span>
      {sub ? <span className="tv-card-sub">{sub}</span> : null}
    </button>
  )
}

// 泳道横向只挂当前可视范围 ± 几张卡（旧电视 WebView 一次挂 36 张海报太重）；
// 两侧用等高占位撑住滚动宽度，卡片位置/滚动条长度和全量渲染完全一致
const LANE_INITIAL = 10
const LANE_OVERSCAN = 4

const Lane = memo(function Lane({
  title,
  sub,
  items,
  idx,
  lite
}: {
  title: string
  sub?: string
  items: React.ReactNode[]
  idx: number
  lite?: boolean
}): JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null)
  const total = items.length
  const initial = lite ? 7 : LANE_INITIAL
  const overscan = lite ? 2 : LANE_OVERSCAN
  const [win, setWin] = useState(() => ({ s: 0, e: Math.min(total, initial) }))
  const metricRef = useRef({ pitch: 280, gap: 18 })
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

  const syncWindow = useCallback((): void => {
    const row = rowRef.current
    if (!row) return
    if (!row.querySelector('.tv-card')) return
    const { pitch } = metricRef.current
    if (pitch <= 0) return
    // 行内左侧 padding 10px；index 由滚动偏移反推当前可视首/尾卡
    const first = Math.max(0, Math.floor((row.scrollLeft - 10) / pitch))
    const last = Math.ceil((row.scrollLeft + row.clientWidth - 10) / pitch)
    const s = Math.max(0, Math.min(total, first - overscan))
    const e = Math.min(total, Math.max(s + 1, last + overscan))
    setWin((w) => (w.s === s && w.e === e ? w : { s, e }))
  }, [total, overscan])

  useLayoutEffect(() => {
    measure()
    syncWindow()
  }, [total, syncWindow])

  const { pitch, gap } = metric
  const s = Math.max(0, Math.min(win.s, Math.max(0, total - 1)))
  const e = Math.max(Math.min(s + 1, total), Math.min(win.e, total))
  const leftPad = s > 0 ? s * pitch - gap : 0
  const rightPad = e < total ? (total - e) * pitch - gap : 0

  return (
    <section className="tv-lane" data-lane-idx={idx}>
      <div className="tv-lane-head">
        <h2>{title}</h2>
        {sub ? <span>{sub}</span> : null}
      </div>
      <div className="tv-lane-row" ref={rowRef} onScroll={syncWindow}>
        {leftPad > 0 ? <span className="tv-lane-spacer" style={{ width: `${leftPad}px` }} aria-hidden="true" /> : null}
        {items.slice(s, e)}
        {rightPad > 0 ? <span className="tv-lane-spacer" style={{ width: `${rightPad}px` }} aria-hidden="true" /> : null}
      </div>
    </section>
  )
})

export function TvHome({ lite = false }: { lite?: boolean }): JSX.Element {
  const navigate = useNavigate()
  const history = useStore((s) => s.history)
  const [movie, setMovie] = useState<Vod[]>([])
  const [tv, setTv] = useState<Vod[]>([])
  const [show, setShow] = useState<Vod[]>([])
  const [anime, setAnime] = useState<Vod[]>([])
  const [loading, setLoading] = useState(true)
  const [heroIdx, setHeroIdx] = useState(0)
  const [backdrop, setBackdrop] = useState('')
  const [heroBgBad, setHeroBgBad] = useState(false)
  const [heroOpening, setHeroOpening] = useState(false)
  const heroOpeningRef = useRef(false)
  const backdropCache = useRef(new Map<string, string>())
  const lanesRef = useRef<HTMLDivElement>(null)
  const [laneRange, setLaneRange] = useState({ s: 0, e: 3 })
  const [laneH, setLaneH] = useState(329)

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
    const cachedMovie = readCache('moviesmx.feed.movie')
    const cachedTv = readCache('moviesmx.feed.tv')
    const cachedShow = readCache('moviesmx.feed.show')
    const cachedAnime = readCache('moviesmx.feed.anime')
    if (cachedMovie.length) setMovie(cachedMovie)
    if (cachedTv.length) setTv(cachedTv)
    if (cachedShow.length) setShow(cachedShow)
    if (cachedAnime.length) setAnime(cachedAnime)
    Promise.allSettled([
      window.api.categoryFeed('movie', 0).then((r) => alive && setMovie(clean(r.items))),
      window.api.categoryFeed('tv', 0).then((r) => alive && setTv(clean(r.items))),
      window.api.categoryFeed('show', 0).then((r) => alive && setShow(clean(r.items))),
      window.api.categoryFeed('anime', 0).then((r) => alive && setAnime(clean(r.items)))
    ]).finally(() => {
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

  useEffect(() => {
    if (lite || heroItems.length < 2) return
    const timer = window.setInterval(() => {
      setHeroIdx((i) => (i + 1) % heroItems.length)
    }, 9000)
    return () => window.clearInterval(timer)
  }, [heroItems.length, lite])

  const hero = heroItems[heroIdx] ?? null

  useEffect(() => {
    setHeroBgBad(false)
    if (lite) {
      setBackdrop('')
      return
    }
    setBackdrop('')
    if (!hero) return
    let alive = true
    const api = (window.api.meta as unknown as { backdrop?: (n: string, y: string) => Promise<{ url: string } | null> }).backdrop
    if (!api) return
    const keyOf = (v: Vod): string => `${v.name}|${v.year ?? ''}`
    const key = keyOf(hero)
    const cached = backdropCache.current.get(key)
    if (cached) {
      setBackdrop(cached)
    } else {
      void api(hero.name, hero.year ?? '')
        .then((res) => {
          if (res?.url) {
            backdropCache.current.set(key, res.url)
            if (alive) setBackdrop(res.url)
          }
        })
        .catch(() => undefined)
    }
    // 预取下一部 Hero 的横版底图，轮播切过去时直接命中缓存，不闪竖版海报
    const next = heroItems[(heroIdx + 1) % Math.max(1, heroItems.length)]
    if (next && next !== hero) {
      const nk = keyOf(next)
      if (!backdropCache.current.has(nk)) {
        void api(next.name, next.year ?? '')
          .then((res) => {
            if (res?.url) backdropCache.current.set(nk, res.url)
          })
          .catch(() => undefined)
      }
    }
    return () => {
      alive = false
    }
  }, [hero, heroIdx, heroItems, lite])

  useEffect(() => {
    if (!loading) focusFirstTv()
  }, [loading])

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

  const laneLimit = lite ? 8 : 12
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
  const heroBg = lite ? '' : backdrop || hero?.pic || ''

  // 首页泳道数据（所有模式都只挂视口上下附近的泳道，其余用等高占位，卡片超出画面即卸载回收）
  const lanes = useMemo(() => {
    const out: { key: string; title: string; sub?: string; items: JSX.Element[] }[] = []
    const makeCards = (list: Vod[], subOf: (v: Vod) => string): JSX.Element[] =>
      list.map((v) => (
        <TvCard
          key={`${v.siteId}-${v.vodId}`}
          title={v.name}
          sub={subOf(v)}
          pic={v.pic}
          fallback={v.name}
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
              onClick={() => {
                if (!it) return
                navigate(
                  `/play/${encodeURIComponent(it.siteId)}/${encodeURIComponent(it.vodId)}/${it.lineIndex}/${it.epIndex}?n=${encodeURIComponent(it.name)}`
                )
              }}
            />
          )
        })
      })
    }
    if (tvLane.length) {
      out.push({
        key: 'tv',
        title: '近期新剧',
        sub: '按年份排序',
        items: makeCards(tvLane, (v) => [v.remarks, v.year].filter(Boolean).join(' · '))
      })
    }
    if (movieLatest.length) {
      out.push({
        key: 'movie-latest',
        title: '近期电影',
        sub: '按年份排序',
        items: makeCards(movieLatest, (v) => [v.remarks, v.year].filter(Boolean).join(' · '))
      })
    }
    if (movieHot.length) {
      out.push({
        key: 'movie-hot',
        title: '热门电影',
        sub: '新片与口碑片',
        items: makeCards(movieHot, (v) => [v.remarks, v.year].filter(Boolean).join(' · '))
      })
    }
    if (showLane.length) {
      out.push({
        key: 'show',
        title: '热门综艺',
        sub: '正在热播',
        items: makeCards(showLane, (v) => [v.remarks, v.year].filter(Boolean).join(' · '))
      })
    }
    if (animeLane.length) {
      out.push({
        key: 'anime',
        title: '热门动漫',
        sub: '人气连载',
        items: makeCards(animeLane, (v) => [v.remarks, v.year].filter(Boolean).join(' · '))
      })
    }
    return out
  }, [continueGroups, tvLane, movieLatest, movieHot, showLane, animeLane, navigate, openDetail])

  // 不再后台一次性解码全部海报：卡片离开画面即卸载，避免旧电视把海报位图长期占在内存里
  // 泳道全部按 .tv-main 当前滚动可视区挂载，画面之外自动回收（含非精简模式）
  const syncLanes = useCallback((): void => {
    const main = document.querySelector<HTMLElement>('.tv-main')
    const wrap = lanesRef.current
    if (!main || !wrap) return
    const els = wrap.querySelectorAll<HTMLElement>('[data-lane-idx]')
    if (!els.length) return
    const st = main.scrollTop
    const vh = main.clientHeight || 540
    const mainTop = main.getBoundingClientRect().top
    const from = st - vh * 0.45
    const to = st + vh * 1.45
    let s = -1
    let e = -1
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      const idx = Number(el.dataset.laneIdx)
      const top = el.getBoundingClientRect().top - mainTop + st
      const bottom = top + el.offsetHeight
      if (bottom >= from && top <= to) {
        if (s < 0) s = idx
        e = idx + 1
      }
    }
    if (s < 0) return
    setLaneRange((r) => (r.s === s && r.e === e ? r : { s, e }))
  }, [])

  useEffect(() => {
    const main = document.querySelector<HTMLElement>('.tv-main')
    if (!main) return
    const onScroll = (): void => syncLanes()
    main.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      main.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [syncLanes])

  useLayoutEffect(() => {
    setLaneRange((r) => {
      const len = lanes.length
      if (!len) return r
      const s = Math.max(0, Math.min(r.s, len - 1))
      const e = Math.max(Math.min(len, s + 1), Math.min(r.e, len))
      return s === r.s && e === r.e ? r : { s, e }
    })
    syncLanes()
    const first = lanesRef.current?.querySelector<HTMLElement>('.tv-lane')
    const h = first?.offsetHeight ?? 0
    if (h > 40 && Math.abs(h - laneH) > 1) setLaneH(h)
  }, [lanes.length, laneRange.s, laneRange.e, laneH, syncLanes])

  return (
    <div className="tv-home">
      <section className="tv-hero" aria-label="焦点推荐">
        {hero ? (
          <>
            {!lite ? (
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
              </>
            ) : null}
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
                <button type="button" className="tv-btn primary" data-tv-focus data-tv-default="1" onClick={() => void playHero()}>
                  <Icon name="play" size={20} />
                  <span>{heroOpening ? '正在打开…' : '立即播放'}</span>
                </button>
                <button type="button" className="tv-btn" data-tv-focus onClick={() => openDetail(hero)}>
                  <Icon name="info" size={20} />
                  <span>查看详情</span>
                </button>
              </div>
            </div>
            {!lite ? (
              <div className="tv-hero-dots" aria-label="推荐切换">
                {heroItems.map((v, i) => (
                  <button
                    key={`${v.siteId}-${v.vodId}`}
                    type="button"
                    className={`tv-dot${i === heroIdx ? ' active' : ''}`}
                    tabIndex={-1}
                    aria-label={`第 ${i + 1} 个推荐`}
                    onClick={() => setHeroIdx(i)}
                  />
                ))}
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

      <div className="tv-home-lanes" ref={lanesRef}>
        {lanes.map((lane, i) =>
          i >= laneRange.s && i < laneRange.e ? (
            <Lane key={`${lane.key}-${lite ? 'lite' : 'std'}`} idx={i} title={lane.title} sub={lane.sub} items={lane.items} lite={lite} />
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
