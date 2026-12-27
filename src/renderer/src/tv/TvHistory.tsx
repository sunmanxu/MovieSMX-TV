import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { HistoryGroup } from '@shared/types'
import { Icon } from '@/components/Icon'
import { loadLibrary, useStore } from '@/store'
import { focusFirstTv } from './tvFocus'

function progressOf(g: HistoryGroup): number {
  const it = g.items[0]
  if (!it || !it.duration) return 0
  return Math.max(0, Math.min(100, Math.round((it.position / it.duration) * 100)))
}

export function TvHistory(): JSX.Element {
  const navigate = useNavigate()
  const history = useStore((s) => s.history)
  const [items, setItems] = useState<HistoryGroup[]>(history)

  useEffect(() => {
    setItems(history)
  }, [history])

  useEffect(() => {
    void loadLibrary()
    focusFirstTv()
  }, [])

  const groups = [...items].filter((g) => g.items?.length).sort((a, b) => (b.items[0]?.updatedAt ?? 0) - (a.items[0]?.updatedAt ?? 0))

  // 历史记录异步加载完成后，如果当前没有焦点（原空状态按钮被替换掉），把焦点交给第一条记录
  useEffect(() => {
    if (groups.length) focusFirstTv()
  }, [groups.length])

  return (
    <div className="tv-page tv-history-page">
      <div className="tv-page-head">
        <div>
          <span className="tv-eyebrow">继续观看</span>
          <h1>播放历史</h1>
        </div>
        <div className="tv-head-actions">
          <button type="button" className="tv-btn small" data-tv-focus onClick={() => navigate('/')}>
            <Icon name="home" size={18} />
            <span>返回首页</span>
          </button>
        </div>
      </div>

      {!groups.length ? (
        <div className="tv-empty tv-empty-large">
          <Icon name="clock" size={34} />
          <p>还没有播放记录。去首页挑一部片子，播放后会自动记在这里。</p>
          <button type="button" className="tv-btn primary" data-tv-focus data-tv-default="1" onClick={() => navigate('/')}>
            去首页
          </button>
        </div>
      ) : (
        <div className="tv-history-grid">
          {groups.map((g) => {
            const it = g.items[0]
            const pct = progressOf(g)
            return (
              <button
                key={g.key}
                type="button"
                className="tv-history-card"
                data-tv-focus
                data-tv-default={g === groups[0] ? '1' : undefined}
                onClick={() => {
                  if (!it) return
                  navigate(
                    `/play/${encodeURIComponent(it.siteId)}/${encodeURIComponent(it.vodId)}/${it.lineIndex}/${it.epIndex}?n=${encodeURIComponent(it.name)}`
                  )
                }}
              >
                <span className="tv-history-pic">
                  {g.pic || it?.pic ? (
                    <img src={g.pic || it?.pic} alt="" loading="lazy" decoding="async" />
                  ) : (
                    <span className="tv-card-fallback">{g.name.slice(0, 2)}</span>
                  )}
                  <span className="tv-history-badge">继续观看</span>
                  <span className="tv-history-play">
                    <Icon name="play" size={26} />
                  </span>
                  {pct > 0 ? <span className="tv-card-progress"><i style={{ width: `${pct}%` }} /></span> : null}
                </span>
                <span className="tv-history-text">
                  <b>{g.name}</b>
                  <small>{it?.epName || '上次观看'}</small>
                  <em>{pct > 0 ? `已看 ${pct}%` : '点击继续播放'}</em>
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}