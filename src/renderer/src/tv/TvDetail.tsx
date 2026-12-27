import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import type { FilmMeta, Vod, VodDetail } from '@shared/types'
import { Icon } from '@/components/Icon'
import { useStore } from '@/store'
import { resolveStaticVod } from '@/components/VodCard'
import { focusFirstTv } from './tvFocus'

export function TvDetail(): JSX.Element {
  const { siteId = '', vodId = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const seed = (location.state || null) as Vod | null
  const history = useStore((s) => s.history)
  const [detail, setDetail] = useState<VodDetail | null>(null)
  const [meta, setMeta] = useState<FilmMeta | null>(null)
  const [others, setOthers] = useState<Vod[]>([])
  const [backdrop, setBackdrop] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [lineIdx, setLineIdx] = useState(0)
  const [epIdx, setEpIdx] = useState(0)
  const [reloadTick, setReloadTick] = useState(0)
  const initRef = useRef(false)
  const [resolvingStatic, setResolvingStatic] = useState(false)

  useEffect(() => {
    let alive = true
    initRef.current = false
    setLoading(true)
    setError('')
    setDetail(null)
    setMeta(null)
    setOthers([])
    setBackdrop('')
    async function load(): Promise<void> {
      try {
        let sid = siteId
        let vid = vodId
        let resolvedSeed = seed
        if (sid === 'ipstatic') {
          if (!seed) {
            setError('静态片单没有片源信息，请回到漫威/DC页面重新选择')
            setLoading(false)
            return
          }
          setResolvingStatic(true)
          const hit = await resolveStaticVod(seed)
          if (!alive) return
          setResolvingStatic(false)
          if (!hit) {
            setError('暂时没在片源里找到这部片，可以点重试或返回')
            setLoading(false)
            return
          }
          sid = hit.siteId
          vid = hit.vodId
          resolvedSeed = hit
        }
        const d = await window.api.detail(sid, vid)
        if (!alive) return
        if (!d) {
          setError('读取影片详情失败，请返回重试')
          setLoading(false)
          return
        }
        setDetail(d)
        setLoading(false)
        const hist = history.flatMap((g) => g.items).find((x) => x.siteId === sid && x.vodId === vid)
        if (hist) {
          const li = Math.max(0, Math.min((d.lines?.length ?? 1) - 1, hist.lineIndex || 0))
          const epLen = d.lines?.[li]?.episodes?.length ?? 1
          setLineIdx(li)
          setEpIdx(Math.max(0, Math.min(epLen - 1, hist.epIndex || 0)))
        } else {
          setLineIdx(0)
          setEpIdx(0)
        }
        const base = seed ?? resolvedSeed ?? d
        void window.api.meta
          .detail(d.name, d.year ?? '')
          .then((m) => alive && setMeta(m))
          .catch(() => undefined)
        const bd = (window.api.meta as unknown as { backdrop?: (n: string, y: string) => Promise<{ url: string } | null> }).backdrop
        void bd?.(d.name, d.year ?? '')
          .then((res) => {
            if (alive && res?.url) setBackdrop(res.url)
          })
          .catch(() => undefined)
        void window.api
          .others(sid, vid, d.name)
          .then((list) => {
            if (alive) setOthers(list ?? [])
          })
          .catch(() => undefined)
        if (base) setDetail((prev) => (prev ? { ...prev } : prev))
      } catch (err) {
        if (alive) {
          setResolvingStatic(false)
          setError((err as Error).message || '读取影片详情失败')
          setLoading(false)
        }
      }
    }
    void load()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, vodId, reloadTick])

  const lines = detail?.lines?.filter((l) => l.episodes?.length) ?? []
  const activeLine = lines[lineIdx] ?? lines[0]
  const episodes = activeLine?.episodes ?? []
  const playable = lines.length > 0 && episodes.length > 0

  useEffect(() => {
    if (!loading) focusFirstTv()
  }, [loading])

  const goPlay = (li = lineIdx, ei = epIdx): void => {
    if (!detail) return
    const realLine = Math.max(0, Math.min(lines.length - 1, li))
    const eps = lines[realLine]?.episodes ?? []
    const realEp = Math.max(0, Math.min(eps.length - 1, ei))
    navigate(
      `/play/${encodeURIComponent(detail.siteId)}/${encodeURIComponent(detail.vodId)}/${realLine}/${realEp}?n=${encodeURIComponent(detail.name)}`
    )
  }

  const goBack = (): void => {
    const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
    if (idx > 0) navigate(-1)
    else navigate('/', { replace: true })
  }

  const title = detail?.name || seed?.name || '影片详情'
  const bg = backdrop || seed?.pic || detail?.pic || ''
  const rating = meta?.douban?.rating ?? 0
  const info = detail ?? seed ?? null
  const tags = [info?.year, info?.area, info?.typeName, info?.remarks].filter(Boolean) as string[]
  const facts = detail
    ? [
        { label: '导演', value: detail.director },
        { label: '主演', value: detail.actor },
        { label: '语言', value: detail.lang },
        { label: '片源', value: detail.siteName }
      ].filter((x) => x.value && x.value.trim())
    : []

  return (
    <div className="tv-detail-page">
      {bg ? <div className="tv-detail-bg" style={{ backgroundImage: `url("${bg.replace(/"/g, '\\"')}")` }} /> : null}
      <div className="tv-detail-shade" />

      <div className="tv-detail-top">
        <button type="button" className="tv-btn small" data-tv-focus onClick={goBack}>
          <Icon name="chevron-left" size={20} />
          <span>返回</span>
        </button>
      </div>

      {loading || resolvingStatic ? (
        <div className="tv-loading tv-detail-loading">
          <span className="spin" />
          <p>{resolvingStatic ? `正在查找《${title}》的播放源…` : '正在读取影片信息…'}</p>
        </div>
      ) : null}

      {error ? (
        <div className="tv-detail-error">
          <p>{error}</p>
          <div className="tv-hero-actions">
            <button type="button" className="tv-btn primary" data-tv-focus data-tv-default="1" onClick={() => setReloadTick((n) => n + 1)}>
              重试
            </button>
            <button type="button" className="tv-btn" data-tv-focus onClick={goBack}>
              返回
            </button>
          </div>
        </div>
      ) : null}

      {detail ? (
        <div className="tv-detail-layout">
          <div className="tv-detail-poster">
            {detail.pic ? <img src={detail.pic} alt="" /> : <span>{title.slice(0, 2)}</span>}
          </div>
          <div className="tv-detail-info">
            <div className="tv-detail-title-row">
              <h1>{title}</h1>
              {rating > 0 ? <span className="tv-rating">豆瓣 {rating.toFixed(1)}</span> : null}
            </div>
            {tags.length ? (
              <div className="tv-detail-tags">
                {tags.map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
            ) : null}
            {detail.content ? <p className="tv-detail-desc">{detail.content.replace(/\s+/g, ' ').slice(0, 420)}</p> : null}
            {facts.length ? (
              <div className="tv-detail-facts">
                {facts.map((f) => (
                  <div key={f.label} className="tv-detail-fact">
                    <small>{f.label}</small>
                    <b>{f.value}</b>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="tv-detail-actions">
              <button
                type="button"
                className="tv-btn primary"
                data-tv-focus
                data-tv-default={playable ? '1' : undefined}
                disabled={!playable}
                onClick={() => goPlay()}
              >
                <Icon name="play" size={22} />
                <span>{epIdx > 0 || lineIdx > 0 ? '继续播放' : '立即播放'}</span>
              </button>
              {!playable && !loading && !resolvingStatic ? (
                <p className="tv-detail-nolines">当前片源没有返回可播放线路，请返回换一个片源或稍后重试。</p>
              ) : null}
            </div>

            {lines.length > 1 ? (
              <div className="tv-detail-section">
                <div className="tv-section-head"><span>播放线路</span></div>
                <div className="tv-chip-row">
                  {lines.map((l, i) => (
                    <button
                      key={`${l.name}-${i}`}
                      type="button"
                      className={`tv-chip${i === lineIdx ? ' active' : ''}`}
                      data-tv-focus
                      onClick={() => {
                        setLineIdx(i)
                        setEpIdx(0)
                      }}
                    >
                      {l.name || `线路 ${i + 1}`}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {episodes.length > 1 ? (
              <div className="tv-detail-section">
                <div className="tv-section-head">
                  <span>选集</span>
                  <small>{episodes.length} 集</small>
                </div>
                <div className="tv-episode-grid">
                  {episodes.map((ep, i) => (
                    <button
                      key={`${ep.url}-${i}`}
                      type="button"
                      className={`tv-episode${i === epIdx ? ' active' : ''}`}
                      data-tv-focus
                      onClick={() => goPlay(lineIdx, i)}
                    >
                      {ep.name || `第 ${i + 1} 集`}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {others.length ? (
              <div className="tv-detail-section">
                <div className="tv-section-head"><span>其他片源</span></div>
                <div className="tv-chip-row">
                  {others.slice(0, 12).map((o, i) => (
                    <button
                      key={`${o.siteId}-${o.vodId}-${i}`}
                      type="button"
                      className="tv-chip"
                      data-tv-focus
                      onClick={() => navigate(`/detail/${encodeURIComponent(o.siteId)}/${encodeURIComponent(o.vodId)}`, { state: o })}
                    >
                      {o.siteName}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}