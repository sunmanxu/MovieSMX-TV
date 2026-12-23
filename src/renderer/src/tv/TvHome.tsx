import { useEffect, useMemo, useRef, useState } from 'react'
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
          <img src={pic} alt="" loading="lazy" onError={() => setBad(true)} />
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

function Lane({
  title,
  sub,
  children
}: {
  title: string
  sub?: string
  children: React.ReactNode
}): JSX.Element {
  return (
    <section className="tv-lane">
      <div className="tv-lane-head">
        <h2>{title}</h2>
        {sub ? <span>{sub}</span> : null}
      </div>
      <div className="tv-lane-row">{children}</div>
    </section>
  )
}

export function TvHome(): JSX.Element {
  const navigate = useNavigate()
  const history = useStore((s) => s.history)
  const [movie, setMovie] = useState<Vod[]>([])
  const [tv, setTv] = useState<Vod[]>([])
  const [marvel, setMarvel] = useState<Vod[]>([])
  const [dc, setDc] = useState<Vod[]>([])
  const [loading, setLoading] = useState(true)
  const [heroIdx, setHeroIdx] = useState(0)
  const [backdrop, setBackdrop] = useState('')
  const [heroBgBad, setHeroBgBad] = useState(false)
  const backdropCache = useRef(new Map<string, string>())

  useEffect(() => {
    let alive = true
    const cachedMovie = (() => {
      try {
        const db = JSON.parse(localStorage.getItem('moviesmx.feed.movie') || 'null') as { items?: Vod[] }
        return clean(db?.items)
      } catch {
        return []
      }
    })()
    const cachedTv = (() => {
      try {
        const db = JSON.parse(localStorage.getItem('moviesmx.feed.tv') || 'null') as { items?: Vod[] }
        return clean(db?.items)
      } catch {
        return []
      }
    })()
    if (cachedMovie.length) setMovie(cachedMovie)
    if (cachedTv.length) setTv(cachedTv)
    Promise.allSettled([
      window.api.categoryFeed('movie', 0).then((r) => alive && setMovie(clean(r.items))),
      window.api.categoryFeed('tv', 0).then((r) => alive && setTv(clean(r.items))),
      window.api.ip.feed('marvel').then((r) => alive && setMarvel(clean(r.items).slice(0, 36))),
      window.api.ip.feed('dc').then((r) => alive && setDc(clean(r.items).slice(0, 36)))
    ]).finally(() => {
      if (alive) setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [])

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
    if (heroItems.length < 2) return
    const timer = window.setInterval(() => {
      setHeroIdx((i) => (i + 1) % heroItems.length)
    }, 9000)
    return () => window.clearInterval(timer)
  }, [heroItems.length])

  const hero = heroItems[heroIdx] ?? null

  useEffect(() => {
    setHeroBgBad(false)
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
  }, [hero, heroIdx, heroItems])

  useEffect(() => {
    focusFirstTv()
  }, [loading])

  const openDetail = (v: Vod): void => {
    navigate(`/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`, { state: v })
  }

  const playHero = async (): Promise<void> => {
    if (!hero) return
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
    openDetail(hero)
  }

  const continueGroups = history.filter((g) => g.items?.length).slice(0, 16)
  const tvLane = sortLatest(tv).slice(0, 24)
  const movieLane = sortLatest(movie).slice(0, 24)
  const heroBg = backdrop || hero?.pic || ''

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
                <button type="button" className="tv-btn primary" data-tv-focus data-tv-default="1" onClick={() => void playHero()}>
                  <Icon name="play" size={20} />
                  <span>立即播放</span>
                </button>
                <button type="button" className="tv-btn" data-tv-focus onClick={() => openDetail(hero)}>
                  <Icon name="info" size={20} />
                  <span>查看详情</span>
                </button>
              </div>
            </div>
            <div className="tv-hero-dots" aria-label="推荐切换">
              {heroItems.map((v, i) => (
                <button
                  key={`${v.siteId}-${v.vodId}`}
                  type="button"
                  className={`tv-dot${i === heroIdx ? ' active' : ''}`}
                  data-tv-focus
                  aria-label={`第 ${i + 1} 个推荐`}
                  onClick={() => setHeroIdx(i)}
                />
              ))}
            </div>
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

      <div className="tv-home-lanes">
        {continueGroups.length ? (
          <Lane title="继续观看" sub="接着上次的进度看">
            {continueGroups.map((g) => {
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
            })}
          </Lane>
        ) : null}

        {tvLane.length ? (
          <Lane title="近期热剧" sub="按年份排序">
            {tvLane.map((v) => (
              <TvCard
                key={`${v.siteId}-${v.vodId}`}
                title={v.name}
                sub={[v.remarks, v.year].filter(Boolean).join(' · ')}
                pic={v.pic}
                fallback={v.name}
                onClick={() => openDetail(v)}
              />
            ))}
          </Lane>
        ) : null}

        {movieLane.length ? (
          <Lane title="热门电影" sub="新片与口碑片">
            {movieLane.map((v) => (
              <TvCard
                key={`${v.siteId}-${v.vodId}`}
                title={v.name}
                sub={[v.remarks, v.year].filter(Boolean).join(' · ')}
                pic={v.pic}
                fallback={v.name}
                onClick={() => openDetail(v)}
              />
            ))}
          </Lane>
        ) : null}

        {marvel.length ? (
          <Lane title="漫威宇宙" sub="进入完整编年史">
            {marvel.map((v) => (
              <TvCard
                key={`${v.siteId}-${v.vodId}`}
                title={v.name}
                sub={v.ip?.series || v.year}
                pic={v.pic}
                fallback={v.name}
                onClick={() => openDetail(v)}
              />
            ))}
          </Lane>
        ) : null}

        {dc.length ? (
          <Lane title="DC 宇宙" sub="进入完整编年史">
            {dc.map((v) => (
              <TvCard
                key={`${v.siteId}-${v.vodId}`}
                title={v.name}
                sub={v.ip?.series || v.year}
                pic={v.pic}
                fallback={v.name}
                onClick={() => openDetail(v)}
              />
            ))}
          </Lane>
        ) : null}

        {!loading && !continueGroups.length && !tvLane.length && !movieLane.length ? (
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