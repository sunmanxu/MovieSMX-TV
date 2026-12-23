import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { VodBundle } from '@shared/types'
import { CURATED } from '@shared/curated'
import { Icon } from '@/components/Icon'
import { focusFirstTv } from './tvFocus'
import { listenTvVoice } from './tvVoice'

const RECENT_KEY = 'mx.recentSearch'
const RECENT_MAX = 10
const KEYS = [
  '1', '2', '3', '4', '5', '6', '7', '8', '9', '0',
  'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P',
  'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', '-',
  'Z', 'X', 'C', 'V', 'B', 'N', 'M', '·'
]

const T9_KEYS: Array<{ key: string; letters: string }> = [
  { key: '1', letters: '，。？！' },
  { key: '2', letters: 'ABC' },
  { key: '3', letters: 'DEF' },
  { key: '4', letters: 'GHI' },
  { key: '5', letters: 'JKL' },
  { key: '6', letters: 'MNO' },
  { key: '7', letters: 'PQRS' },
  { key: '8', letters: 'TUV' },
  { key: '9', letters: 'WXYZ' }
]
const T9_LETTERS: Record<string, string> = Object.fromEntries(T9_KEYS.map((k) => [k.key, k.letters]))
const T9_CYCLE_MS = 1500

type PadMode = 'qwerty' | 't9' | 'num'

interface TitleEntry {
  name: string
  year?: string
}

interface Suggestion extends TitleEntry {
  score: number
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
    target.set(k, { name, year: raw.year ? String(raw.year) : undefined })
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
  // 去掉空格/标点后还能匹配上的情况：逐字符找出对应的原位置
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

export function TvSearch(): JSX.Element {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const wd = params.get('wd') ?? ''
  const [draft, setDraft] = useState(wd)
  const [items, setItems] = useState<VodBundle[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [recent, setRecent] = useState<string[]>(readRecent)
  const [padMode, setPadMode] = useState<PadMode>('qwerty')
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [voiceTip, setVoiceTip] = useState('')
  const [pool, setPool] = useState<TitleEntry[]>(() => CURATED.map((x) => ({ name: x.name })))
  const inputRef = useRef<HTMLInputElement>(null)
  const resultRef = useRef<HTMLDivElement>(null)
  const padRef = useRef<{ key: string; at: number; char: string } | null>(null)

  useEffect(() => {
    setDraft(wd)
  }, [wd])

  useEffect(() => {
    focusFirstTv()
  }, [])

  /* 搜索补全词库：精选片单 + 漫威/DC 片池 + 首页缓存 + 播放历史 + 最近搜索 */
  useEffect(() => {
    let alive = true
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
    ]).then(apply)
    return () => {
      alive = false
    }
  }, [])

  const suggestions = useMemo<Suggestion[]>(() => {
    const q = draft.trim()
    if (!q) return []
    const lq = q.toLowerCase()
    const nq = normQ(q)
    const out: Suggestion[] = []
    for (const item of pool) {
      const lower = item.name.toLowerCase()
      const nn = normQ(item.name)
      if (lower === lq || nn === nq) continue
      let sc = 0
      if (lower.startsWith(lq) || nn.startsWith(nq)) sc += 100
      else if (lower.includes(lq) || nn.includes(nq)) sc += 60
      else continue
      sc -= Math.min(24, item.name.length) * 0.3
      if (item.year) sc += 1
      out.push({ ...item, score: sc })
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 8)
  }, [draft, pool])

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
    setDraft(text)
    setVoiceTip('')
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
    padRef.current = null
    setVoiceTip('')
    setDraft((v) => (v.length < 40 ? v + k : v))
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

  /** 九宫格拼音键：同一个键 1.5 秒内连按切换字母（2 → A → B → C），0 为空格 */
  const pressT9 = (key: string): void => {
    setVoiceTip('')
    const letters = key === '0' ? ' ' : T9_LETTERS[key] ?? ''
    if (!letters) return
    const now = Date.now()
    const prev = padRef.current
    if (prev && prev.key === key && now - prev.at < T9_CYCLE_MS) {
      const idx = letters.indexOf(prev.char)
      const nextChar = letters[(idx + 1) % letters.length]
      const out = nextChar === ' ' ? ' ' : nextChar.toLowerCase()
      setDraft((v) => (v.length ? v.slice(0, -1) + out : out))
      padRef.current = { key, at: now, char: nextChar }
      return
    }
    const first = letters[0]
    const out = first === ' ' ? ' ' : first.toLowerCase()
    setDraft((v) => (v.length < 40 ? v + out : v))
    padRef.current = { key, at: now, char: first }
  }

  const pressNum = (k: string): void => {
    padRef.current = null
    setVoiceTip('')
    setDraft((v) => (v.length < 40 ? v + k : v))
  }

  const startVoice = async (): Promise<void> => {
    if (voiceBusy) return
    setVoiceBusy(true)
    setVoiceTip('')
    const r = await listenTvVoice()
    setVoiceBusy(false)
    if (r.ok && r.text) {
      submit(r.text)
    } else {
      setVoiceTip(r.error || '语音输入不可用')
    }
  }

  const changePad = (mode: PadMode): void => {
    padRef.current = null
    setPadMode(mode)
  }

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

  return (
    <div className="tv-page tv-search-page">
      <div className="tv-page-head">
        <div>
          <span className="tv-eyebrow">聚合搜索</span>
          <h1>找片</h1>
        </div>
        <div className="tv-search-anchor">
          <div className="tv-search-box">
            <Icon name="search" size={22} />
            <input
              ref={inputRef}
              data-tv-focus
              data-tv-default="1"
              value={draft}
              placeholder="输入片名，回车搜索"
              onChange={(e) => {
                setDraft(e.target.value)
                setVoiceTip('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit()
              }}
            />
            <button
              type="button"
              className="tv-btn small tv-voice-btn"
              data-tv-focus
              disabled={voiceBusy}
              onClick={() => void startVoice()}
            >
              <Icon name="mic" size={18} />
              <span>{voiceBusy ? '听取中…' : '语音'}</span>
            </button>
            <button type="button" className="tv-btn primary small" data-tv-focus onClick={() => submit()}>
              搜索
            </button>
          </div>
          {suggestions.length ? (
            <section className="tv-suggest-panel" aria-label="搜索补全">
              <div className="tv-section-head">
                <span>猜你想搜</span>
                <small>按确定直接搜索</small>
              </div>
              <div className="tv-suggest-list">
                {suggestions.map((s) => (
                  <button
                    key={s.name}
                    type="button"
                    className="tv-suggest-item"
                    data-tv-focus
                    onClick={() => submit(s.name)}
                  >
                    <Icon name="search" size={16} />
                    <b>{renderTitle(s.name)}</b>
                    {s.year ? <small>{s.year}</small> : null}
                  </button>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>

      {voiceTip ? <div className="tv-notice error">语音输入：{voiceTip}</div> : null}

      {recent.length ? (
        <div className="tv-search-recent">
          <div className="tv-section-head">
            <span>搜索历史</span>
            <button type="button" className="tv-link" data-tv-focus onClick={clearRecent}>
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

      <section className="tv-search-keyboard" aria-label="屏幕小键盘">
        <div className="tv-section-head">
          <span>屏幕小键盘</span>
          <small>
            {padMode === 'qwerty'
              ? '方向键选键，OK 输入'
              : padMode === 't9'
                ? '同键连按切字母：2 → A → B → C，0 为空格'
                : '九宫格数字键'}
          </small>
        </div>
        <div className="tv-pad-tabs">
          <button
            type="button"
            className={`tv-chip${padMode === 'qwerty' ? ' active' : ''}`}
            data-tv-focus
            onClick={() => changePad('qwerty')}
          >
            遥控全键盘
          </button>
          <button
            type="button"
            className={`tv-chip${padMode === 't9' ? ' active' : ''}`}
            data-tv-focus
            onClick={() => changePad('t9')}
          >
            拼音九宫格
          </button>
          <button
            type="button"
            className={`tv-chip${padMode === 'num' ? ' active' : ''}`}
            data-tv-focus
            onClick={() => changePad('num')}
          >
            数字九宫格
          </button>
        </div>

        {padMode === 'qwerty' ? (
          <div className="tv-key-grid">
            {KEYS.map((k) => (
              <button key={k} type="button" className="tv-key" data-tv-focus onClick={() => pressKey(k)}>
                {k}
              </button>
            ))}
            <button type="button" className="tv-key wide" data-tv-focus onClick={backspace}>
              退格
            </button>
            <button type="button" className="tv-key wide" data-tv-focus onClick={clearDraft}>
              清空
            </button>
            <button type="button" className="tv-key wide accent" data-tv-focus onClick={() => submit()}>
              搜索
            </button>
          </div>
        ) : null}

        {padMode === 't9' ? (
          <div className="tv-nine-grid tv-t9-grid">
            {T9_KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                className="tv-key nine-key t9-key"
                data-tv-focus
                onClick={() => pressT9(k.key)}
              >
                <b>{k.key}</b>
                <span>{k.letters}</span>
              </button>
            ))}
            <button type="button" className="tv-key nine-key" data-tv-focus onClick={backspace}>
              退格
            </button>
            <button type="button" className="tv-key nine-key t9-key" data-tv-focus onClick={() => pressT9('0')}>
              <b>0</b>
              <span>空格</span>
            </button>
            <button type="button" className="tv-key nine-key" data-tv-focus onClick={clearDraft}>
              清空
            </button>
            <button type="button" className="tv-key nine-key accent span-3" data-tv-focus onClick={() => submit()}>
              搜索
            </button>
          </div>
        ) : null}

        {padMode === 'num' ? (
          <div className="tv-nine-grid tv-num-grid">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
              <button key={k} type="button" className="tv-key nine-key num-key" data-tv-focus onClick={() => pressNum(k)}>
                {k}
              </button>
            ))}
            <button type="button" className="tv-key nine-key" data-tv-focus onClick={clearDraft}>
              清空
            </button>
            <button type="button" className="tv-key nine-key num-key" data-tv-focus onClick={() => pressNum('0')}>
              0
            </button>
            <button type="button" className="tv-key nine-key" data-tv-focus onClick={backspace}>
              退格
            </button>
            <button type="button" className="tv-key nine-key accent span-3" data-tv-focus onClick={() => submit()}>
              搜索
            </button>
          </div>
        ) : null}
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
        {!wd ? <div className="tv-hint">在顶部输入片名，或用下面的小键盘输入后点「搜索」。</div> : null}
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