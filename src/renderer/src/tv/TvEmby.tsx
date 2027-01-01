import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { NasEntry } from '@shared/types'
import { Icon } from '@/components/Icon'
import { focusFirstTv } from './tvFocus'

interface Cfg {
  type: 'jellyfin' | 'emby' | 'plex' | 'webdav'
  url: string
  username: string
  password: string
  token: string
}

interface Crumb {
  id: string
  name: string
}

function cardKindLabel(e: NasEntry): string {
  const k = e.kind || ''
  if (k === 'Series') return '剧集'
  if (k === 'Season') return '分季'
  if (k === 'BoxSet') return '合集'
  if (k === 'Episode') return '单集'
  if (k === 'Movie') return '电影'
  if (e.playUrl) return '影片'
  return ''
}

function isEmbyCfg(c: Cfg): boolean {
  return Boolean(c.url && (c.type === 'emby' || c.type === 'jellyfin'))
}

export function TvEmby(): JSX.Element {
  const navigate = useNavigate()
  const [cfg, setCfg] = useState<Cfg | null>(null)
  const [ready, setReady] = useState(false)
  const [stack, setStack] = useState<Crumb[]>([{ id: '', name: 'Emby' }])
  const [items, setItems] = useState<NasEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(false)
  const runRef = useRef(0)

  const cur = stack[stack.length - 1] ?? { id: '', name: 'Emby' }

  const browse = useCallback(async (path: string, useCfg: Cfg): Promise<void> => {
    const run = ++runRef.current
    setLoading(true)
    setError('')
    try {
      const list = await window.api.nas.list(path, useCfg)
      if (run !== runRef.current) return
      setItems(Array.isArray(list) ? list : [])
      setConnected(true)
    } catch (e) {
      if (run !== runRef.current) return
      setItems([])
      setError((e as Error)?.message || '读取 Emby 失败')
      setConnected(false)
    } finally {
      if (run === runRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const c = (await window.api.nas.config()) as Cfg
        if (!alive) return
        setCfg(c)
        if (isEmbyCfg(c)) {
          setStack([{ id: '', name: c.type === 'emby' ? 'Emby' : 'Jellyfin' }])
          void browse('', c)
        }
      } catch {
        /* ignore */
      } finally {
        if (alive) setReady(true)
      }
    })()
    return () => {
      alive = false
    }
  }, [browse])

  const configured = Boolean(cfg && isEmbyCfg(cfg))
  const serverLabel = cfg?.type === 'jellyfin' ? 'Jellyfin' : 'Emby'

  useEffect(() => {
    if (!ready || loading) return
    const t = window.setTimeout(() => focusFirstTv(), 60)
    return () => window.clearTimeout(t)
  }, [ready, configured, loading, cur.id])

  const jump = (i: number): void => {
    if (!cfg || i < 0 || i >= stack.length) return
    const next = stack.slice(0, i + 1)
    setStack(next)
    void browse(next[next.length - 1]!.id, cfg)
  }

  const open = (e: NasEntry): void => {
    if (!cfg) return
    if (e.kind === 'Series' || !e.isDir || e.playUrl) {
      navigate(`/detail/emby/${encodeURIComponent(e.path)}`, {
        state: { pic: e.pic || '', name: e.name, siteId: 'emby', siteName: serverLabel }
      })
      return
    }
    const next = [...stack, { id: e.path, name: e.name }]
    setStack(next)
    void browse(e.path, cfg)
  }

  useEffect(() => {
    const onBack = (e: Event): void => {
      if (stack.length > 1 && cfg) {
        e.preventDefault()
        const next = stack.slice(0, -1)
        setStack(next)
        void browse(next[next.length - 1]!.id, cfg)
      }
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [stack, cfg, browse])

  const goSettings = (): void => {
    navigate('/settings', { state: { openQr: true } })
  }

  const reload = (): void => {
    if (!cfg || !configured) return
    void browse(cur.id, cfg)
  }

  const crumbs = useMemo(() => stack, [stack])

  return (
    <div className="tv-page tv-emby-page">
      <div className="tv-page-head">
        <div>
          <span className="tv-eyebrow">EMBY MEDIA SERVER</span>
          <h1>{serverLabel} 片库</h1>
        </div>
        <div className="tv-emby-head-actions">
          {configured && !loading ? (
            <button type="button" className="tv-btn small" data-tv-focus onClick={reload}>
              <Icon name="refresh" size={16} />
              <span>刷新</span>
            </button>
          ) : null}
          <button type="button" className="tv-btn small" data-tv-focus onClick={goSettings}>
            <Icon name="qr" size={16} />
            <span>{configured ? '重新配置' : '扫码配置 Emby'}</span>
          </button>
        </div>
      </div>

      {!ready ? (
        <div className="tv-loading">
          <span className="spin" />
          <p>正在读取 Emby 配置…</p>
        </div>
      ) : !configured ? (
        <div className="tv-emby-setup">
          <div className="tv-emby-setup-ico">
            <Icon name="play-circle" size={64} />
          </div>
          <h2>连接家里的 Emby 媒体库</h2>
          <p>
            在电视上扫码，用手机填写 Emby 服务器地址与账号（用户名密码或 API Key），保存后即可在电视上按媒体库、剧集和选集直接播放。
          </p>
          <button
            type="button"
            className="tv-btn primary"
            data-tv-focus
            data-tv-default="1"
            onClick={goSettings}
          >
            <Icon name="qr" size={22} />
            <span>手机扫码配置 Emby</span>
          </button>
          <p className="tv-hint">
            也可以进入「设置 → 手机扫码填写」，在 Emby 媒体库一栏填好地址后保存；电视会立即生效。
          </p>
        </div>
      ) : (
        <>
          <div className="tv-emby-bar">
            <div className="tv-emby-crumbs">
              {crumbs.map((c, i) => (
                <span key={`${c.id}-${i}`} className="tv-emby-crumb-wrap">
                  {i > 0 ? <Icon name="chevron-right" size={16} /> : null}
                  <button
                    type="button"
                    className={`tv-emby-crumb${i === crumbs.length - 1 ? ' on' : ''}`}
                    data-tv-focus
                    onClick={() => jump(i)}
                  >
                    {c.name}
                  </button>
                </span>
              ))}
            </div>
            <span className="tv-emby-server" title={cfg?.url || ''}>
              {cfg?.type === 'emby' ? 'Emby' : 'Jellyfin'} · {cfg?.url?.replace(/^https?:\/\//i, '')}
            </span>
          </div>

          {loading ? (
            <div className="tv-loading">
              <span className="spin" />
              <p>正在读取 Emby 片库…</p>
            </div>
          ) : error ? (
            <div className="tv-emby-error">
              <p>{error}</p>
              <div className="tv-hero-actions">
                <button type="button" className="tv-btn primary" data-tv-focus data-tv-default="1" onClick={reload}>
                  重试
                </button>
                <button type="button" className="tv-btn" data-tv-focus onClick={goSettings}>
                  重新配置
                </button>
              </div>
            </div>
          ) : !items.length ? (
            <div className="tv-empty tv-emby-empty">
              <div className="empty-title">这里没有内容</div>
              <div className="empty-sub">当前媒体库是空的，或者 Emby 账号没有这个媒体库的权限。</div>
              <div className="tv-hero-actions">
                <button type="button" className="tv-btn" data-tv-focus onClick={reload}>
                  刷新
                </button>
                <button type="button" className="tv-btn" data-tv-focus onClick={goSettings}>
                  更换服务器
                </button>
              </div>
            </div>
          ) : (
            <div className="tv-emby-grid">
              {items.map((e, i) => {
                const label = cardKindLabel(e)
                return (
                  <button
                    key={`${e.path}-${i}`}
                    type="button"
                    className={`tv-emby-card${e.isDir ? ' is-dir' : ''}`}
                    data-tv-focus
                    data-tv-default={i === 0 ? '1' : undefined}
                    title={e.name}
                    onClick={() => open(e)}
                  >
                    <span className="tv-emby-poster">
                      {e.pic ? (
                        <img
                          src={e.pic}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          onError={(ev) => {
                            ev.currentTarget.style.display = 'none'
                          }}
                        />
                      ) : null}
                      <span className="tv-emby-fallback">
                        <Icon name={e.isDir && e.kind !== 'Series' ? 'folder' : 'play-circle'} size={44} />
                      </span>
                      {label ? <i className="tv-emby-badge">{label}</i> : null}
                      {e.rating ? <i className="tv-emby-rating">{e.rating.toFixed(1)}</i> : null}
                    </span>
                    <span className="tv-emby-name">{e.name}</span>
                    {e.sub ? <span className="tv-emby-sub">{e.sub}</span> : null}
                  </button>
                )
              })}
            </div>
          )}
          {connected && !loading && !error ? (
            <div className="tv-emby-foot">已连接 {serverLabel} · {items.length} 个条目</div>
          ) : null}
        </>
      )}
    </div>
  )
}