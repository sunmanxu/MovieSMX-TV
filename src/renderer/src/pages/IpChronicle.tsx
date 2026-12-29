import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { ipUniverseOf, type IpUniverse } from '@shared/ipdb'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { resolveStaticVod } from '@/components/VodCard'
import { useLongPress } from '@/components/DoubanMarkMenu'
import { toast, useStore } from '@/store'
import { metaKeyOf } from '@/lib/rating'

export type ChronSort = 'release' | 'timeline' | 'series'
export type ChronKind = 'all' | 'movie' | 'tv'

export interface ChronEntry {
  vod: Vod
  kind: 'movie' | 'tv'
  isTv: boolean
  universe: IpUniverse
  /** 现实上映年份（优先规则表，缺了回退 vod.year） */
  year: number
  /** 现实上映/首播日期 YYYY-MM-DD；有则优先于年份参与排序 */
  date?: string
  line: number
  series: string
  no: number
}

export const UNIVERSE_META: Record<IpUniverse, { label: string; color: string }> = {
  mcu: { label: 'MCU 主宇宙', color: '#e23636' },
  xmen: { label: 'X战警宇宙', color: '#f0a43c' },
  ff: { label: '神奇四侠宇宙', color: '#3b82f6' },
  sony: { label: '索尼蜘蛛侠宇宙', color: '#ec4899' },
  'marvel-classic': { label: '漫威经典', color: '#94a3b8' },
  'marvel-side': { label: '漫威衍生支线', color: '#8b5cf6' },
  dceu: { label: 'DC 扩展宇宙', color: '#3b82f6' },
  dcu: { label: 'DC 新宇宙', color: '#22d3ee' },
  batman: { label: '蝙蝠侠系列', color: '#f2c14e' },
  'dc-indie': { label: 'DC 独立电影', color: '#3b82f6' },
  'dc-tv': { label: 'DC 剧集宇宙', color: '#a78bfa' }
}

export const UNIVERSE_ORDER: Record<'marvel' | 'dc', IpUniverse[]> = {
  marvel: ['mcu', 'xmen', 'ff', 'sony', 'marvel-classic'],
  dc: ['dceu', 'dcu', 'batman', 'dc-indie', 'dc-tv']
}

function yearOfVod(v: Vod): number {
  const hit = /(\d{4})/.exec(String(v.year ?? ''))
  return hit ? Number(hit[1]) : 0
}

/**
 * 把片池整理成编年史条目：同一部片/同一季在多站重复时只留一张，
 * 优先留有封面的那张；同时补齐旧缓存里没有的 universe / year 字段。
 */
export function buildChronEntries(items: Vod[]): ChronEntry[] {
  const map = new Map<string, ChronEntry>()
  for (const v of items) {
    const ip = v.ip
    if (!ip) continue
    const kind: 'movie' | 'tv' = ip.kind === 'tv' ? 'tv' : 'movie'
    const year = Number(ip.year ?? yearOfVod(v)) || 0
    const line = ip.line ?? 999
    const no = ip.no ?? 1
    const universe = ip.universe ?? ipUniverseOf({ owner: ip.owner, kind, series: ip.series, line, year })
    const entry: ChronEntry = {
      vod: v,
      kind,
      isTv: kind === 'tv',
      universe,
      year,
      date: ip.date,
      line,
      series: ip.series,
      no
    }
    const key = `${ip.owner}|${ip.series}|${kind}|${no}|${year}`
    const prev = map.get(key)
    if (!prev || (!prev.vod.pic && v.pic)) map.set(key, entry)
  }
  return [...map.values()]
}

/** 精确到日的排序键；没有日期时退回年份 */
function releaseKey(e: ChronEntry): number {
  if (e.date && /^\d{4}-\d{2}-\d{2}$/.test(e.date)) return Number(e.date.replace(/-/g, ''))
  return (e.year || 0) * 10000
}

/** 时间倒序：左边最新，右边更早；同一天再按剧情线索号兜底 */
function byReleaseDesc(a: ChronEntry, b: ChronEntry): number {
  return releaseKey(b) - releaseKey(a) || a.line - b.line || a.no - b.no
}

function sortLane(list: ChronEntry[], sort: ChronSort, universe: IpUniverse): ChronEntry[] {
  const out = [...list]
  // 剧情时间线只对 MCU 主宇宙有意义；倒序展示，最新剧情在最左。
  // MCU 主线占 1~55（复联5 收尾），61+ 是派生剧/动画与 Netflix 街头线，
  // 统一排在主时间线后面，避免跑到最前面冒充“最新”。
  if (sort === 'timeline' && universe === 'mcu') {
    out.sort((a, b) => {
      const sideA = a.line > 60 ? 1 : 0
      const sideB = b.line > 60 ? 1 : 0
      if (sideA !== sideB) return sideA - sideB
      return b.line - a.line || (b.year || 0) - (a.year || 0) || b.no - a.no
    })
    return out
  }
  if (sort === 'series') {
    const groups = new Map<string, ChronEntry[]>()
    for (const e of out) {
      const g = groups.get(e.series) ?? []
      g.push(e)
      groups.set(e.series, g)
    }
    const list = [...groups.entries()].map(([series, items]) => {
      // 系列内也是新作在前
      items.sort((a, b) => b.no - a.no || (b.year || 0) - (a.year || 0) || b.line - a.line)
      const maxYear = Math.max(...items.map((x) => x.year || 0))
      const maxLine = Math.max(...items.map((x) => x.line))
      return { series, items, maxYear, maxLine }
    })
    // 系列之间按最新一部的时间倒序
    list.sort((a, b) => b.maxYear - a.maxYear || b.maxLine - a.maxLine)
    return list.flatMap((g) => g.items)
  }
  out.sort(byReleaseDesc)
  return out
}

/** TV 大卡直接走轻量 img，不再为每张卡挂 Poster 的 store 订阅/原生桥/图片队列 */
function TvChronPoster({ src, name }: { src?: string; name: string }): JSX.Element {
  const [bad, setBad] = useState(false)
  if (!src || bad) {
    return (
      <span className="poster tv-chron-poster tv-chron-poster-fallback">
        <span>{name.slice(0, 1)}</span>
      </span>
    )
  }
  return (
    <span className="poster tv-chron-poster">
      <img src={src} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />
    </span>
  )
}

const ChronCard = memo(function ChronCard({
  entry,
  hot,
  bigPoster,
  directStatic
}: {
  entry: ChronEntry
  hot?: boolean
  bigPoster?: boolean
  directStatic?: boolean
}): JSX.Element {
  const v = entry.vod
  const metaKey = metaKeyOf(v.name, v.year ?? '')
  // 只订阅本片评分这个标量：其它片评分/状态更新不会导致整页卡片跟着重渲染
  const score = useStore((s) => {
    const hint = s.ratings[metaKey]
    return typeof hint?.douban === 'number' ? hint.douban : typeof hint?.tomato === 'number' ? hint.tomato / 10 : 0
  })
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const press = useLongPress({
    name: v.name,
    year: v.year,
    sub: v.sub,
    doubanId: (v as Vod & { doubanId?: string }).doubanId
  })
  const direct = v.siteId !== 'ipstatic'
  const to = `/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`

  async function open(): Promise<void> {
    if (busy) return
    if (direct) {
      navigate(to, { state: v })
      return
    }
    if (directStatic) {
      // 电视端直接进详情页解析，单页内单次查询；连点不同卡片时只保留当前详情页，不再排队后一起跳转
      navigate(`/detail/ipstatic/${encodeURIComponent(v.vodId)}`, { state: v })
      return
    }
    setBusy(true)
    toast(`正在站内找《${v.name}》…`)
    try {
      const hit = await resolveStaticVod(v)
      if (!hit) {
        toast('站里暂时没搜到这部，等片源更新再点一次')
        return
      }
      navigate(`/detail/${encodeURIComponent(hit.siteId)}/${encodeURIComponent(hit.vodId)}`, {
        state: hit
      })
    } catch {
      toast('搜索出错了，稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <a
      className={`ipc-card${entry.isTv ? ' is-tv' : ''}${bigPoster ? ' is-big' : ''}`}
      href={direct ? to : `/detail/ipstatic/${encodeURIComponent(v.vodId)}`}
      data-tv-focus
      aria-busy={busy}
      title={`${v.name}${entry.date ? `（${entry.date}）` : entry.year ? `（${entry.year}）` : ''}`}
      {...press}
      onClick={(e) => {
        e.preventDefault()
        void open()
      }}
    >
      <span className="ipc-strip" aria-hidden />
      <span className="ipc-thumb">
        {bigPoster ? (
          <TvChronPoster src={v.pic} name={v.name} />
        ) : (
          <Poster
            src={v.pic}
            name={v.name}
            year={String(v.year ?? '')}
            sub={v.sub}
            siteId={v.siteId}
            vodId={v.vodId}
            noBadge
          />
        )}
      </span>
      <span className="ipc-main">
        <span className="ipc-card-name">{v.name}</span>
        <span className="ipc-meta">
          <span className={`ipc-kind${entry.isTv ? ' tv' : ''}`}>{entry.isTv ? '剧集' : '电影'}</span>
          {entry.date || entry.year ? <span className="ipc-year">{entry.date || entry.year}</span> : null}
          {score > 0 ? <span className="ipc-score">豆瓣 {score.toFixed(1)}</span> : null}
        </span>
      </span>
      {hot ? <span className="ipc-new">NEW</span> : null}
    </a>
  )
})

/** 横向泳道：保留安卓原生触摸横滑，同时跟踪真实 scrollLeft 与溢出状态驱动两侧渐隐 */
function ChronTrack({ children }: { children: ReactNode }): JSX.Element {
  const railRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = railRef.current
    if (!el) return
    const syncEdge = (): void => {
      const max = Math.max(0, el.scrollWidth - el.clientWidth)
      el.dataset.overflow = max > 2 ? '1' : '0'
      el.dataset.atStart = el.scrollLeft > 2 ? '1' : '0'
      el.dataset.atEnd = max <= 2 || el.scrollLeft >= max - 2 ? '1' : '0'
    }
    syncEdge()
    el.addEventListener('scroll', syncEdge, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncEdge) : null
    ro?.observe(el)
    window.addEventListener('resize', syncEdge)
    return () => {
      el.removeEventListener('scroll', syncEdge)
      window.removeEventListener('resize', syncEdge)
      ro?.disconnect()
    }
  }, [])
  return (
    <div className="ipc-track" role="list" ref={railRef}>
      {children}
    </div>
  )
}

/** TV 编年史泳道：横向只挂当前可视卡 ± 几张，纵向离开视口的整条泳道卸载为等高占位 */
function TvChronLane({
  lane,
  bigPoster,
  directStatic,
  initialNear,
  index
}: {
  lane: {
    u: IpUniverse
    meta: { label: string; color: string }
    items: ChronEntry[]
    range: string
    desc: string
    newest: number
  }
  bigPoster?: boolean
  directStatic?: boolean
  initialNear: boolean
  index: number
}): JSX.Element {
  const laneRef = useRef<HTMLElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(initialNear)
  const [placeholderH, setPlaceholderH] = useState(0)
  const total = lane.items.length
  const [win, setWin] = useState(() => ({ s: 0, e: Math.min(total, 7) }))
  const winRef = useRef({ s: 0, e: Math.min(total, 7) })
  // 1080p 电视大卡宽度 140px + 间距 12px；默认值直接对齐，首次挂载不再量完再重排
  const metricRef = useRef({ pitch: 152, gap: 12 })
  const [metric, setMetric] = useState(metricRef.current)

  useEffect(() => {
    const el = laneRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const root = document.querySelector<HTMLElement>('.tv-main')
    const io = new IntersectionObserver(
      (entries) => {
        const hit = entries.some((e) => e.isIntersecting)
        const h = !hit && el.offsetHeight > 40 ? el.offsetHeight : 0
        const apply = (): void =>
          setNear((prev) => {
            if (!hit && prev && h) setPlaceholderH(h)
            return hit
          })
        // 进入视口时挂载整条泳道也走 transition，分片挂载避免横滑/纵滑时单帧 50ms+
        if (hit) startTransition(apply)
        else apply()
      },
      { root, rootMargin: '220px 0px', threshold: 0.01 }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  const measureTrack = useCallback((): void => {
    const track = trackRef.current
    if (!track) return
    const cards = track.querySelectorAll<HTMLElement>('.ipc-card')
    const c0 = cards[0]
    if (!c0) return
    const r0 = c0.getBoundingClientRect()
    const w = r0.width
    if (w < 2) return
    const c1 = cards[1]
    const gap = c1
      ? c1.getBoundingClientRect().left - r0.left - w
      : metricRef.current.gap
    const pitch = w + (gap > 0 ? gap : 10)
    if (Math.abs(pitch - metricRef.current.pitch) > 0.5 || Math.abs(gap - metricRef.current.gap) > 0.5) {
      metricRef.current = { pitch, gap }
      setMetric(metricRef.current)
    }
  }, [])

  // 横向滚动只算当前可视窗口，不再每个 scroll 事件 querySelectorAll + getBoundingClientRect
  const syncWindow = useCallback((defer = false): void => {
    const track = trackRef.current
    if (!track) return
    const { pitch } = metricRef.current
    if (pitch <= 0) return
    const first = Math.max(0, Math.floor((track.scrollLeft - 6) / pitch))
    const last = Math.ceil((track.scrollLeft + track.clientWidth - 6) / pitch)
    const overscan = 1
    const s = Math.max(0, Math.min(total, first - overscan))
    const e = Math.min(total, Math.max(s + 1, last + overscan))
    if (winRef.current.s !== s || winRef.current.e !== e) {
      winRef.current = { s, e }
      const apply = (): void => setWin({ s, e })
      if (defer) startTransition(apply)
      else apply()
    }
    const max = Math.max(0, track.scrollWidth - track.clientWidth)
    const overflow = max > 2 ? '1' : '0'
    const atStart = track.scrollLeft > 2 ? '1' : '0'
    const atEnd = max <= 2 || track.scrollLeft >= max - 2 ? '1' : '0'
    // 只在边缘状态真的变化时写 dataset，减少无意义 DOM 属性变更触发的样式重算
    if (track.dataset.overflow !== overflow) track.dataset.overflow = overflow
    if (track.dataset.atStart !== atStart) track.dataset.atStart = atStart
    if (track.dataset.atEnd !== atEnd) track.dataset.atEnd = atEnd
  }, [total])

  useLayoutEffect(() => {
    if (!near) return
    measureTrack()
    syncWindow(false)
  }, [near, total, measureTrack, syncWindow])

  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    const onResize = (): void => {
      measureTrack()
      syncWindow(false)
    }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null
    ro?.observe(track)
    window.addEventListener('resize', onResize)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', onResize)
    }
  }, [near, measureTrack, syncWindow])

  const { pitch, gap } = metric
  const s = Math.max(0, Math.min(win.s, Math.max(0, total - 1)))
  const e = Math.max(Math.min(s + 1, total), Math.min(win.e, total))
  const leftPad = s > 0 ? s * pitch - gap : 0
  const rightPad = e < total ? (total - e) * pitch - gap : 0

  return (
    <section
      ref={laneRef}
      className={`ipc-lane${!near ? ' is-recycled' : ''}`}
      style={
        {
          '--lane': lane.meta.color,
          height: !near ? `${placeholderH || 0}px` : undefined,
          minHeight: !near && !placeholderH ? 'calc(clamp(128px, 11.2vw, 214px) * 1.5 + 118px)' : undefined
        } as CSSProperties
      }
      aria-label={lane.meta.label}
      data-ipc-lane={index}
    >
      <div className="ipc-lane-head">
        <span className="ipc-lane-dot" />
        <div className="ipc-lane-title">
          <h3 className="ipc-lane-name">{lane.meta.label}</h3>
          <span className="ipc-lane-sub">
            {lane.items.length} 部{lane.range ? ` · ${lane.range}` : ''}
          </span>
          <span className="ipc-lane-desc">{lane.desc}</span>
        </div>
      </div>
      {near ? (
        <div className="ipc-track" role="list" ref={trackRef} onScroll={() => syncWindow(true)}>
          <div className="ipc-track-inner">
            {leftPad > 0 ? <span className="ipc-track-spacer" style={{ width: `${leftPad}px` }} aria-hidden="true" /> : null}
            {lane.items.slice(s, e).map((entry) => (
              <ChronCard
                key={`${entry.vod.siteId}-${entry.vod.vodId}`}
                entry={entry}
                hot={lane.newest >= 2025 && entry.year === lane.newest}
                bigPoster={bigPoster}
                directStatic={directStatic}
              />
            ))}
            {rightPad > 0 ? <span className="ipc-track-spacer" style={{ width: `${rightPad}px` }} aria-hidden="true" /> : null}
          </div>
        </div>
      ) : null}
    </section>
  )
}

interface Props {
  owner: 'marvel' | 'dc'
  entries: ChronEntry[]
  kind: ChronKind
  sort: ChronSort
  universe: IpUniverse | 'all'
  bigPoster?: boolean
  directStatic?: boolean
  loading: boolean
  scanRunning: boolean
  scanDone: number
  scanTotal: number
}

export function IpChronicle({
  owner,
  entries,
  kind,
  sort,
  universe,
  bigPoster = false,
  directStatic = false,
  loading,
  scanRunning,
  scanDone,
  scanTotal
}: Props): JSX.Element {
  const label = owner === 'marvel' ? '漫威' : 'DC'

  const lanes = useMemo(() => {
    const order = UNIVERSE_ORDER[owner]
    const active = universe === 'all' ? order : order.filter((u) => u === universe)
    return active
      .map((u) => {
        const list = entries.filter((e) => e.universe === u && (kind === 'all' || e.kind === kind))
        if (!list.length) return null
        const items = sortLane(list, sort, u)
        const years = items.map((e) => e.year).filter((y) => y > 0)
        const min = years.length ? Math.min(...years) : 0
        const max = years.length ? Math.max(...years) : 0
        const range = min ? (min === max ? `${max}` : `${max} → ${min}`) : ''
        const desc =
          sort === 'timeline' && u === 'mcu'
            ? '剧情时间线倒序 · 影剧混排'
            : sort === 'series'
              ? '同系列聚合 · 系列内新→旧'
              : '上映时间倒序 · 影剧混排'
        return { u, meta: UNIVERSE_META[u], items, range, desc, newest: max }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
  }, [entries, owner, kind, sort, universe])

  if (!entries.length && (loading || scanRunning)) {
    return (
      <div className="ip-loading ipc-loading">
        <span className="spin" />
        {loading && !scanRunning
          ? `正在加载${label}宇宙片单…`
          : `正在扫片源 ${scanDone}/${scanTotal || '—'}…`}
      </div>
    )
  }

  if (!lanes.length) {
    return (
      <div className="cat-empty">
        <Icon name="folder" size={24} />
        <p>
          {entries.length
            ? `这个${universe === 'all' ? '' : UNIVERSE_META[universe].label + ' '}筛选下暂时没有${
                kind === 'tv' ? '剧集' : kind === 'movie' ? '电影' : '影片'
              }，换个类型或宇宙看看`
            : `${label}分类里还没扫到片子，片源里可能暂时没有，点右上角「重扫」再试一次`}
        </p>
      </div>
    )
  }

  const useTvVirtual = bigPoster && typeof document !== 'undefined' && document.documentElement.classList.contains('tv-mode')

  return (
    <div className={`ipc-body${bigPoster ? ' is-big' : ''}`}>
      {lanes.map((lane, idx) =>
        useTvVirtual ? (
          <TvChronLane
            key={lane.u}
            lane={lane}
            bigPoster={bigPoster}
            directStatic={directStatic}
            initialNear={idx < 1}
            index={idx}
          />
        ) : (
          <section
            className="ipc-lane"
            key={lane.u}
            style={{ '--lane': lane.meta.color } as CSSProperties}
            aria-label={lane.meta.label}
          >
            <div className="ipc-lane-head">
              <span className="ipc-lane-dot" />
              <div className="ipc-lane-title">
                <h3 className="ipc-lane-name">{lane.meta.label}</h3>
                <span className="ipc-lane-sub">
                  {lane.items.length} 部{lane.range ? ` · ${lane.range}` : ''}
                </span>
                <span className="ipc-lane-desc">{lane.desc}</span>
              </div>
            </div>
            <ChronTrack>
              <div className="ipc-track-inner">
                {lane.items.map((entry) => (
                  <ChronCard
                    key={`${entry.vod.siteId}-${entry.vod.vodId}`}
                    entry={entry}
                    hot={lane.newest >= 2025 && entry.year === lane.newest}
                    bigPoster={bigPoster}
                    directStatic={directStatic}
                  />
                ))}
              </div>
            </ChronTrack>
          </section>
        )
      )}
    </div>
  )
}