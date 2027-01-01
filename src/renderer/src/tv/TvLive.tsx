import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { LiveChannel, LiveGroup } from '@shared/types'
import { Icon } from '@/components/Icon'
import { focusFirstTv, focusTvElement } from './tvFocus'

function groupLabel(name: string): string {
  const parts = name.split('·').filter(Boolean)
  const raw = parts.length ? parts[parts.length - 1] : name
  return raw.replace(/频道$/, '').trim() || '其他'
}

function isRealChannel(c: LiveChannel): boolean {
  const n = c.name.trim()
  if (!n) return false
  if (/^(支持作者|更新时间|版权声明|免责声明)$/.test(n)) return false
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(n)) return false
  if (/^www\./i.test(n)) return false
  return true
}

const LIVE_CAT_KEY = 'mx.tv.liveCat'
const LIVE_RETURN_CH_KEY = 'mx.tv.liveReturnChannel'

function readLiveCat(): string {
  try {
    return sessionStorage.getItem(LIVE_CAT_KEY) ?? ''
  } catch {
    return ''
  }
}

function buildGroups(raw: LiveGroup[]): { name: string; channels: LiveChannel[] }[] {
  const map = new Map<string, LiveChannel[]>()
  const seen = new Set<string>()
  for (const g of raw) {
    const label = groupLabel(g.name)
    const list = g.channels.filter(isRealChannel)
    if (!list.length) continue
    const target = map.get(label) ?? []
    for (const ch of list) {
      const key = `${label}|${ch.name}`
      if (seen.has(key)) continue
      seen.add(key)
      target.push(ch)
    }
    map.set(label, target)
  }
  return [...map.entries()].map(([name, channels]) => ({ name, channels }))
}

export function TvLive(): JSX.Element {
  const navigate = useNavigate()
  const [groups, setGroups] = useState<LiveGroup[]>([])
  const [selected, setSelected] = useState(readLiveCat)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    window.api
      .live(refreshTick > 0)
      .then((g) => {
        if (alive) setGroups(g)
      })
      .catch((err: Error) => {
        if (alive) setError(err.message)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [refreshTick])

  const cats = useMemo(() => buildGroups(groups), [groups])
  const active = cats.find((c) => c.name === selected) ?? cats[0]

  useEffect(() => {
    if (cats.length && !cats.some((c) => c.name === selected)) setSelected(cats[0].name)
  }, [cats, selected])

  // 记住最后停留的直播分类，从直播播放页返回时仍停留在原来的分类
  useEffect(() => {
    if (!selected) return
    try {
      sessionStorage.setItem(LIVE_CAT_KEY, selected)
    } catch {
      /* ignore */
    }
  }, [selected])

  useEffect(() => {
    if (loading) return
    let wanted = ''
    try {
      wanted = sessionStorage.getItem(LIVE_RETURN_CH_KEY) || ''
      if (wanted) sessionStorage.removeItem(LIVE_RETURN_CH_KEY)
    } catch {
      /* ignore */
    }
    const timer = window.setTimeout(() => {
      // 从直播播放页返回时把焦点送回刚才观看的频道卡，而不是停在左侧分类栏
      if (wanted) {
        const cards = document.querySelectorAll<HTMLElement>('.tv-channel-card[data-channel-name]')
        for (let i = 0; i < cards.length; i++) {
          if (cards[i].dataset.channelName === wanted) {
            focusTvElement(cards[i])
            return
          }
        }
      }
      focusFirstTv()
    }, 60)
    return () => window.clearTimeout(timer)
  }, [loading, active?.name])

  return (
    <div className="tv-page tv-live-page">
      {loading && !cats.length ? (
        <div className="tv-loading"><span className="spin" /><p>正在加载直播源…</p></div>
      ) : null}
      {error ? <div className="tv-notice error">直播源加载失败：{error}</div> : null}
      {!loading && !cats.length ? (
        <div className="tv-empty tv-empty-large">
          <Icon name="broadcast" size={34} />
          <p>当前订阅里没有可用的直播源，可以到设置里添加直播源或检查订阅。</p>
          <button type="button" className="tv-btn primary" data-tv-focus data-tv-default="1" onClick={() => navigate('/settings')}>
            去设置
          </button>
        </div>
      ) : null}

      {cats.length ? (
        <div className="tv-live-layout">
          <aside className="tv-live-cats">
            {cats.map((c) => (
              <button
                key={c.name}
                type="button"
                className={`tv-live-cat${active?.name === c.name ? ' active' : ''}`}
                data-tv-focus
                data-tv-default={c.name === active?.name ? '1' : undefined}
                data-tv-right-target=".tv-channel-card"
                onClick={() => setSelected(c.name)}
              >
                <span>{c.name}</span>
                <em>{c.channels.length}</em>
              </button>
            ))}
          </aside>
          <section className="tv-live-channels" aria-label={active?.name || '频道'}>
            <div className="tv-section-head tv-live-head">
              <div className="tv-live-head-title">
                <span>{active?.name || '频道'}</span>
                <small>{active?.channels.length || 0} 个频道</small>
              </div>
              <button
                type="button"
                className="tv-btn small tv-live-refresh"
                data-tv-focus
                onClick={() => setRefreshTick((n) => n + 1)}
              >
                <Icon name="refresh" size={16} />
                <span>重新拉取</span>
              </button>
            </div>
            <div className="tv-channel-grid">
              {(active?.channels ?? []).map((ch, i) => (
                <button
                  key={`${ch.name}-${i}`}
                  type="button"
                  className="tv-channel-card"
                  data-tv-focus
                  data-channel-name={ch.name}
                  onClick={() => {
                    try {
                      sessionStorage.setItem(LIVE_RETURN_CH_KEY, ch.name)
                    } catch {
                      /* ignore */
                    }
                    navigate(
                      `/live/play?url=${encodeURIComponent(ch.url)}&name=${encodeURIComponent(ch.name)}&group=${encodeURIComponent(active?.name || '')}`,
                      { state: { channel: ch, channels: active?.channels ?? [], group: active?.name || '' } }
                    )
                  }}
                >
                  <span className="tv-channel-logo">{ch.name.replace(/^CCTV[-\s]?/i, 'C').slice(0, 4)}</span>
                  <span className="tv-channel-info">
                    <b>{ch.name}</b>
                    <small><i />直播中</small>
                  </span>
                </button>
              ))}
            </div>
          </section>
        </div>
      ) : null}
    </div>
  )
}