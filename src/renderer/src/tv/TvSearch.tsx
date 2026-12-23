import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { VodBundle } from '@shared/types'
import { Icon } from '@/components/Icon'
import { focusFirstTv } from './tvFocus'

const RECENT_KEY = 'mx.recentSearch'
const RECENT_MAX = 10
const KEYS = [
  '1', '2', '3', '4', '5', '6', '7', '8', '9', '0',
  'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P',
  'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', '-',
  'Z', 'X', 'C', 'V', 'B', 'N', 'M', '·'
]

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

export function TvSearch(): JSX.Element {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const wd = params.get('wd') ?? ''
  const [draft, setDraft] = useState(wd)
  const [items, setItems] = useState<VodBundle[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [recent, setRecent] = useState<string[]>(readRecent)
  const inputRef = useRef<HTMLInputElement>(null)
  const resultRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setDraft(wd)
  }, [wd])

  useEffect(() => {
    focusFirstTv()
  }, [])

  useEffect(() => {
    let alive = true
    if (!wd.trim()) {
      setItems([])
      setLoading(false)
      setError('')
      return
    }
    setLoading(true)
    setError('')
    const streamId = `${Date.now()}-${Math.random()}`
    const off = window.api.onSearchChunk((sid, list) => {
      if (alive && sid === streamId) setItems(list)
    })
    window.api
      .search(wd, streamId)
      .then((list) => {
        if (alive) setItems(list)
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
    if (!items.length) return
    const t = window.setTimeout(() => {
      const first = resultRef.current?.querySelector<HTMLElement>('[data-tv-focus]')
      first?.focus()
    }, 160)
    return () => window.clearTimeout(t)
  }, [items])

  const submit = (q = draft): void => {
    const text = q.trim()
    if (!text) return
    setRecent((prev) => {
      const next = [text, ...prev.filter((x) => x !== text)].slice(0, RECENT_MAX)
      writeRecent(next)
      return next
    })
    setParams({ wd: text })
  }

  const clearRecent = (): void => {
    try {
      localStorage.removeItem(RECENT_KEY)
    } catch {
      /* ignore */
    }
    setRecent([])
  }

  const pressKey = (k: string): void => {
    setDraft((v) => (v.length < 40 ? v + k : v))
  }

  const backspace = (): void => {
    setDraft((v) => v.slice(0, -1))
  }

  return (
    <div className="tv-page tv-search-page">
      <div className="tv-page-head">
        <div>
          <span className="tv-eyebrow">聚合搜索</span>
          <h1>找片</h1>
        </div>
        <div className="tv-search-box">
          <Icon name="search" size={22} />
          <input
            ref={inputRef}
            data-tv-focus
            data-tv-default="1"
            value={draft}
            placeholder="输入片名，回车搜索"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
            }}
          />
          <button type="button" className="tv-btn primary small" data-tv-focus onClick={() => submit()}>
            搜索
          </button>
        </div>
      </div>

      {recent.length ? (
        <div className="tv-search-recent">
          <div className="tv-section-head">
            <span>搜索历史</span>
            <button type="button" className="tv-link" data-tv-focus data-tv-default="1" onClick={clearRecent}>
              清空
            </button>
          </div>
          <div className="tv-chip-row">
            {recent.map((q) => (
              <button key={q} type="button" className="tv-chip" data-tv-focus onClick={() => submit(q)}>
                {q}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <section className="tv-search-keyboard" aria-label="屏幕键盘">
        <div className="tv-section-head">
          <span>遥控输入</span>
          <small>中文可用系统输入法或手机输入</small>
        </div>
        <div className="tv-key-grid">
          {KEYS.map((k) => (
            <button key={k} type="button" className="tv-key" data-tv-focus onClick={() => pressKey(k)}>
              {k}
            </button>
          ))}
          <button type="button" className="tv-key wide" data-tv-focus onClick={backspace}>
            退格
          </button>
          <button type="button" className="tv-key wide" data-tv-focus onClick={() => setDraft('')}>
            清空
          </button>
          <button type="button" className="tv-key wide accent" data-tv-focus onClick={() => submit()}>
            搜索
          </button>
        </div>
      </section>

      {error ? <div className="tv-notice error">搜索失败：{error}</div> : null}

      <section className="tv-results" ref={resultRef}>
        <div className="tv-section-head">
          <span>
            {!wd
              ? '搜索结果'
              : loading && !items.length
                ? `正在搜索「${wd}」…`
                : items.length
                  ? `「${wd}」· ${items.length} 部`
                  : `「${wd}」没搜到`}
          </span>
          {loading && items.length ? <small>还在搜其他站点…</small> : null}
        </div>
        {!wd ? <div className="tv-hint">在顶部输入片名，或用下面的屏幕键盘输入后点「搜索」。</div> : null}
        {!loading && wd && !items.length && !error ? <div className="tv-hint">没搜到，换个片名试试，或检查设置里的订阅源。</div> : null}
        <div className="tv-poster-grid">
          {items.map((b) => {
            const first = b.items[0]
            return (
              <button
                key={`${first.siteId}-${first.vodId}`}
                type="button"
                className="tv-poster-card"
                data-tv-focus
                onClick={() => navigate(`/detail/${encodeURIComponent(first.siteId)}/${encodeURIComponent(first.vodId)}`, { state: first })}
              >
                <span className="tv-poster-pic">
                  {b.pic ? <img src={b.pic} alt="" loading="lazy" /> : <span>{b.name.slice(0, 2)}</span>}
                  {b.items.length > 1 ? <em>{b.items.length} 源</em> : null}
                </span>
                <b>{b.name}</b>
                <small>{[b.remarks, b.year].filter(Boolean).join(' · ') || first.typeName || first.siteName}</small>
              </button>
            )
          })}
          {loading && !items.length
            ? Array.from({ length: 10 }, (_, i) => (
                <div className="tv-poster-card skeleton" key={i}>
                  <span className="tv-poster-pic" />
                  <span className="tv-skel-line" />
                </div>
              ))
            : null}
        </div>
      </section>
    </div>
  )
}