import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { pinyin } from 'pinyin-pro'
import qrcode from 'qrcode-generator'
import type { VodBundle } from '@shared/types'
import { CURATED } from '@shared/curated'
import { Icon } from '@/components/Icon'
import { focusFirstTv } from './tvFocus'
import { listenTvVoice } from './tvVoice'
import { onTvSearchQrKeyword, startTvSearchQr, stopTvSearchQr } from './tvSearchQr'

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

const HOT_KEYWORDS = ['复仇者联盟5', '流浪地球2', '繁花', '庆余年2', '三体']

const HOT_PICKS: Array<{ name: string; year: string; kind: string }> = [
  { name: '流浪地球2', year: '2023', kind: '电影 · 科幻' },
  { name: '繁花', year: '2023', kind: '剧集 · 剧情' },
  { name: '奥本海默', year: '2023', kind: '电影 · 传记' },
  { name: '漫长的季节', year: '2023', kind: '剧集 · 悬疑' },
  { name: '周处除三害', year: '2023', kind: '电影 · 动作' },
  { name: '狂飙', year: '2023', kind: '剧集 · 犯罪' },
  { name: '哪吒之魔童降世', year: '2019', kind: '电影 · 动画' },
  { name: '三体', year: '2023', kind: '剧集 · 科幻' },
  { name: '让子弹飞', year: '2010', kind: '电影 · 剧情' },
  { name: '星际穿越', year: '2014', kind: '电影 · 科幻' },
  { name: '庆余年2', year: '2024', kind: '剧集 · 古装' },
  { name: '我的阿勒泰', year: '2024', kind: '剧集 · 剧情' },
  { name: '沙丘2', year: '2024', kind: '电影 · 科幻' },
  { name: '琅琊榜', year: '2015', kind: '剧集 · 古装' },
  { name: '疯狂动物城', year: '2016', kind: '电影 · 动画' },
  { name: '隐秘的角落', year: '2020', kind: '剧集 · 悬疑' }
]

type PadMode = 't9' | 'qwerty' | 'num'

interface TitleEntry {
  name: string
  year?: string
  pyFull: string
  pyInit: string
}

interface Suggestion extends TitleEntry {
  score: number
}

const pyCache = new Map<string, { full: string; init: string }>()

function pyKeys(name: string): { full: string; init: string } {
  const hit = pyCache.get(name)
  if (hit) return hit
  let full = ''
  let init = ''
  try {
    const arr = pinyin(name, { toneType: 'none', type: 'array' }) as string[]
    full = arr.join('').toLowerCase().replace(/[^a-z0-9]/g, '')
    const ini = pinyin(name, { pattern: 'first', toneType: 'none', type: 'array' }) as string[]
    init = ini.join('').toLowerCase().replace(/[^a-z0-9]/g, '')
  } catch {
    full = name.toLowerCase().replace(/[^a-z0-9]/g, '')
    init = full
  }
  const v = { full, init }
  pyCache.set(name, v)
  return v
}

function makeEntry(name: string, year?: string): TitleEntry {
  const { full, init } = pyKeys(name)
  return { name, year, pyFull: full, pyInit: init }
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
    target.set(k, makeEntry(name, raw.year ? String(raw.year) : undefined))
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
  // 只有包含中文时才走去标点匹配；纯拼音靠候选列表展示中文片名
  if (!/[\u4e00-\u9fff]/.test(lq)) return null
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
  const [padMode, setPadMode] = useState<PadMode>('t9')
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [voiceTip, setVoiceTip] = useState('')
  const [qrOpen, setQrOpen] = useState(false)
  const [qrStarting, setQrStarting] = useState(false)
  const [qrUrl, setQrUrl] = useState('')
  const [qrImg, setQrImg] = useState('')
  const [qrError, setQrError] = useState('')
  const [qrTip, setQrTip] = useState('')
  const [qrExpired, setQrExpired] = useState(false)
  const [dockOpen, setDockOpen] = useState(!wd)
  const [sourceFilter, setSourceFilter] = useState('all')
  const [pool, setPool] = useState<TitleEntry[]>(() => CURATED.map((x) => makeEntry(x.name)))
  const inputRef = useRef<HTMLInputElement>(null)
  const resultRef = useRef<HTMLDivElement>(null)
  const resultFocusRef = useRef('')
  const padRef = useRef<{ key: string; at: number; char: string } | null>(null)
  const qrOpenRef = useRef(false)
  const qrCloseRef = useRef<HTMLButtonElement>(null)
  const qrTimerRef = useRef<number | null>(null)

  useEffect(() => {
    setDraft(wd)
  }, [wd])

  useEffect(() => {
    const t = window.setTimeout(() => {
      if (inputRef.current) inputRef.current.focus({ preventScroll: true })
      else focusFirstTv()
    }, 120)
    return () => window.clearTimeout(t)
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

  const isLatinDraft = useMemo(() => /^[a-z0-9\s-]+$/i.test(draft.trim()), [draft])

  const suggestions = useMemo<Suggestion[]>(() => {
    const q = draft.trim()
    if (!q) return []
    const lq = q.toLowerCase()
    const nq = normQ(q)
    const nqAscii = lq.replace(/[^a-z0-9]/g, '')
    const latin = /^[a-z0-9]+$/.test(nqAscii) && /^[a-z0-9\s-]+$/i.test(q)
    const out: Suggestion[] = []
    for (const item of pool) {
      const lower = item.name.toLowerCase()
      const exact = lower === lq
      let sc = -1
      if (exact) {
        sc = 130
      } else if (!latin) {
        const nn = normQ(item.name)
        if (lower.startsWith(lq) || nn.startsWith(nq)) sc = 100
        else if (lower.includes(lq) || nn.includes(nq)) sc = 60
        if (sc < 0) continue
        sc -= Math.min(24, item.name.length) * 0.3
      } else {
        if (!nqAscii) continue
        if (item.pyInit.startsWith(nqAscii)) sc = 105
        else if (item.pyFull.startsWith(nqAscii)) sc = 100
        else if (item.pyInit.includes(nqAscii)) sc = 80
        else if (item.pyFull.includes(nqAscii)) sc = 70
        else if (lower.includes(lq)) sc = 65
        if (sc < 0) continue
        sc -= Math.min(24, item.name.length) * 0.25
      }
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
    setSourceFilter('all')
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
    if (!items.length || resultFocusRef.current === wd) return
    const t = window.setTimeout(() => {
      if (resultFocusRef.current === wd) return
      const first =
        resultRef.current?.querySelector<HTMLElement>('.tv-poster-card[data-tv-focus]') ??
        resultRef.current?.querySelector<HTMLElement>('[data-tv-focus]')
      if (first) {
        resultFocusRef.current = wd
        first.focus({ preventScroll: true })
        first.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
      }
    }, 180)
    return () => window.clearTimeout(t)
  }, [items, wd])

  const sourceCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const b of items) {
      const seen = new Set<string>()
      for (const s of b.items) {
        const name = s.siteName || s.siteId
        if (!name || seen.has(name)) continue
        seen.add(name)
        map.set(name, (map.get(name) ?? 0) + 1)
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4)
  }, [items])

  const filteredItems = useMemo(() => {
    if (sourceFilter === 'all') return items
    return items.filter((b) => b.items.some((s) => (s.siteName || s.siteId) === sourceFilter))
  }, [items, sourceFilter])

  const submit = (q = draft): void => {
    const text = q.trim()
    if (!text) return
    setDraft(text)
    setVoiceTip('')
    setDockOpen(false)
    padRef.current = null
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

  const reopenDock = (): void => {
    setDockOpen(true)
    window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 60)
  }

  const pressKey = (k: string): void => {
    padRef.current = null
    setVoiceTip('')
    const ch = /^[A-Z]$/.test(k) ? k.toLowerCase() : k
    setDraft((v) => (v.length < 40 ? v + ch : v))
  }

  const appendSpace = (): void => {
    padRef.current = null
    setVoiceTip('')
    setDraft((v) => (v.length && !v.endsWith(' ') && v.length < 40 ? `${v} ` : v))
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

  /** 九宫格拼音键：同一个键 1.5 秒内连按切换字母（2 → A → B → C），方便拼出完整拼音 */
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

  const clearQrTimer = (): void => {
    if (qrTimerRef.current) {
      window.clearTimeout(qrTimerRef.current)
      qrTimerRef.current = null
    }
  }

  const closeQr = (): void => {
    qrOpenRef.current = false
    setQrOpen(false)
    setQrStarting(false)
    setQrUrl('')
    setQrImg('')
    setQrError('')
    setQrTip('')
    setQrExpired(false)
    clearQrTimer()
    void stopTvSearchQr()
  }

  const openQr = async (): Promise<void> => {
    if (qrStarting) return
    clearQrTimer()
    qrOpenRef.current = true
    setQrOpen(true)
    setQrStarting(true)
    setQrError('')
    setQrTip('')
    setQrExpired(false)
    setQrUrl('')
    setQrImg('')
    const r = await startTvSearchQr(draft, recent)
    if (!qrOpenRef.current) {
      void stopTvSearchQr()
      return
    }
    setQrStarting(false)
    if (!r.ok || !r.url) {
      setQrError(r.error || '扫码服务启动失败')
      return
    }
    setQrUrl(r.url)
    try {
      const q = qrcode(0, 'M')
      q.addData(r.url)
      q.make()
      setQrImg(q.createDataURL(7, 4))
    } catch {
      setQrError('二维码生成失败，请重试')
    }
    const ttl = Math.max(1000, (r.expiresAt ?? Date.now() + 600000) - Date.now())
    qrTimerRef.current = window.setTimeout(() => {
      setQrExpired(true)
      void stopTvSearchQr()
    }, ttl)
  }

  useEffect(() => {
    let disposed = false
    let handle: { remove: () => Promise<void> } | null = null
    void onTvSearchQrKeyword((ev) => {
      if (!qrOpenRef.current) return
      const text = String(ev.keyword ?? '').trim()
      if (ev.action === 'clear') {
        setDraft('')
        setVoiceTip('')
        setQrTip('已清空电视搜索框')
        return
      }
      if (!text) return
      setDraft(text)
      setVoiceTip('')
      if (ev.action === 'sync') {
        setQrTip(`已同步到搜索框：${text}`)
        return
      }
      closeQr()
      submit(text)
    }).then((h) => {
      if (disposed) void h?.remove()
      else handle = h
    })
    return () => {
      disposed = true
      void handle?.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!qrOpen) return
    const t = window.setTimeout(() => qrCloseRef.current?.focus({ preventScroll: true }), 80)
    return () => window.clearTimeout(t)
  }, [qrOpen])

  useEffect(() => {
    if (!qrOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeQr()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrOpen])

  useEffect(() => {
    return () => {
      clearQrTimer()
      void stopTvSearchQr()
    }
  }, [])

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

  const showDock = !wd || dockOpen

  return (
    <div className="tv-page tv-search-page">
      <div className={`tv-search-layout${showDock ? '' : ' dock-closed'}`}>
        {showDock ? (
          <aside className="tv-search-dock" aria-label="搜索与小键盘">
            <div className="tv-dock-searchbar">
              <Icon name="search" size={19} />
              <input
                ref={inputRef}
                data-tv-focus
                data-tv-default="1"
                inputMode="none"
                autoComplete="off"
                value={draft}
                placeholder="输入片名 · 语音 / 扫码 / 键盘"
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
                className={`tv-dock-voice${voiceBusy ? ' busy' : ''}`}
                data-tv-focus
                disabled={voiceBusy}
                aria-label="语音输入"
                title="语音输入"
                onClick={() => void startVoice()}
              >
                <Icon name="mic" size={19} />
              </button>
              <button
                type="button"
                className="tv-dock-voice tv-dock-qr"
                data-tv-focus
                aria-label="手机扫码输入"
                title="手机扫码输入"
                onClick={() => void openQr()}
              >
                <Icon name="qr" size={19} />
              </button>
            </div>

            {voiceTip ? <div className="tv-dock-msg">语音：{voiceTip}</div> : null}

            <div className="tv-dock-hot" aria-label="热门搜索词">
              {HOT_KEYWORDS.map((k) => (
                <button key={k} type="button" className="tv-chip" data-tv-focus onClick={() => submit(k)}>
                  {k}
                </button>
              ))}
            </div>

            <div className="tv-candidate-box">
              <small>{isLatinDraft && draft.trim() ? '拼音候选词' : '片名候选词'}</small>
              {suggestions.length ? (
                <div className="tv-candidate-list">
                  {suggestions.slice(0, 6).map((s) => (
                    <button
                      key={s.name}
                      type="button"
                      className="tv-candidate-chip"
                      data-tv-focus
                      onClick={() => submit(s.name)}
                    >
                      <b>{renderTitle(s.name)}</b>
                      {s.year ? <em>{s.year}</em> : null}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="tv-candidate-empty">
                  {draft.trim() ? '没有匹配候选，直接点搜索试试' : '输入拼音或片名后，这里会出现补全候选'}
                </span>
              )}
            </div>

            <div className="tv-dock-tabs">
              <span>键盘</span>
              <button
                type="button"
                className={padMode === 't9' ? 'active' : ''}
                data-tv-focus
                onClick={() => changePad('t9')}
              >
                拼音
              </button>
              <button
                type="button"
                className={padMode === 'qwerty' ? 'active' : ''}
                data-tv-focus
                onClick={() => changePad('qwerty')}
              >
                字母
              </button>
              <button
                type="button"
                className={padMode === 'num' ? 'active' : ''}
                data-tv-focus
                onClick={() => changePad('num')}
              >
                123
              </button>
            </div>

            <div className="tv-dock-pad">
              {padMode === 't9' ? (
                <div className="tv-dock-grid three">
                  {T9_KEYS.map((k) => (
                    <button
                      key={k.key}
                      type="button"
                      className="tv-dock-key t9-key"
                      data-tv-focus
                      onClick={() => pressT9(k.key)}
                    >
                      <b>{k.key}</b>
                      <span>{k.letters}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {padMode === 'num' ? (
                <div className="tv-dock-grid three">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
                    <button
                      key={k}
                      type="button"
                      className="tv-dock-key num-key"
                      data-tv-focus
                      onClick={() => pressNum(k)}
                    >
                      {k}
                    </button>
                  ))}
                </div>
              ) : null}

              {padMode === 'qwerty' ? (
                <div className="tv-dock-grid ten">
                  {KEYS.map((k) => (
                    <button key={k} type="button" className="tv-dock-key" data-tv-focus onClick={() => pressKey(k)}>
                      {k}
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="tv-dock-actions">
                {padMode === 't9' ? (
                  <button type="button" className="tv-dock-key action" data-tv-focus onClick={() => pressT9('0')}>
                    空格
                  </button>
                ) : null}
                {padMode === 'num' ? (
                  <button type="button" className="tv-dock-key action" data-tv-focus onClick={() => pressNum('0')}>
                    0
                  </button>
                ) : null}
                {padMode === 'qwerty' ? (
                  <button type="button" className="tv-dock-key action" data-tv-focus onClick={appendSpace}>
                    空格
                  </button>
                ) : null}
                <button type="button" className="tv-dock-key action" data-tv-focus onClick={backspace}>
                  退格
                </button>
                <button type="button" className="tv-dock-key action" data-tv-focus onClick={clearDraft}>
                  清空
                </button>
                <button type="button" className="tv-dock-key action accent" data-tv-focus onClick={() => submit()}>
                  搜索
                </button>
              </div>
            </div>

            <div className="tv-dock-foot">
              <div className="tv-dock-foot-head">
                <span>快捷找片</span>
                <small>遥控器选一个直接搜</small>
              </div>
              <div className="tv-dock-quick">
                {HOT_PICKS.slice(4).map((h) => (
                  <button key={h.name} type="button" className="tv-chip" data-tv-focus onClick={() => submit(h.name)}>
                    {h.name}
                  </button>
                ))}
              </div>
              <p className="tv-dock-tip">
                遥控器按「拼音 / 字母 / 123」切换小键盘；也可以点搜索框右侧扫码，用手机输入后电视自动开始搜索。
              </p>
            </div>
          </aside>
        ) : null}

        <main className="tv-search-main">
          {wd ? (
            <div ref={resultRef} className="tv-results">
              <div className="tv-results-top">
                <div>
                  <h1>“{wd}”的结果</h1>
                  <p>
                    {loading
                      ? `正在搜索已启用的订阅影视源 · 已命中 ${items.length} 部`
                      : `共 ${items.length} 部 · ${sourceCounts.length} 个来源`}
                  </p>
                </div>
                <div className="tv-result-meta">
                  <span className="tv-result-pill active">订阅源搜索</span>
                  <span className="tv-result-pill">{loading ? `搜索中 · ${items.length} 项` : `已完成 · ${items.length} 项`}</span>
                  {showDock ? (
                    <button type="button" className="tv-result-pill clickable" data-tv-focus onClick={() => setDockOpen(false)}>
                      收起搜索框
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="tv-source-row">
                <button
                  type="button"
                  className={`tv-source-chip${sourceFilter === 'all' ? ' active' : ''}`}
                  data-tv-focus
                  onClick={() => setSourceFilter('all')}
                >
                  全部 <em>{items.length}</em>
                </button>
                {sourceCounts.map(([name, count]) => (
                  <button
                    key={name}
                    type="button"
                    className={`tv-source-chip${sourceFilter === name ? ' active' : ''}`}
                    data-tv-focus
                    onClick={() => setSourceFilter(name)}
                  >
                    {name} <em>{count}</em>
                  </button>
                ))}
              </div>

              <div className="tv-results-status">
                搜索 · {loading ? '正在汇总各订阅源' : '已完成'} · {filteredItems.length} 个命中
              </div>

              {error ? <div className="tv-notice error">搜索失败：{error}</div> : null}
              {!loading && !filteredItems.length && !error ? (
                <>
                  <div className="tv-hint">没搜到，换个片名或拼音试试，或检查设置里的订阅源。</div>
                  <div className="tv-explore-section-head tv-result-hot-head">
                    <h2>换个片名试试</h2>
                    <span>热门剧集与电影，遥控器确认即搜</span>
                  </div>
                  <div className="tv-hot-grid tv-result-hot">
                    {HOT_PICKS.slice(0, 10).map((h, i) => (
                      <button key={h.name} type="button" className="tv-hot-item" data-tv-focus onClick={() => submit(h.name)}>
                        <span className="tv-hot-rank">{String(i + 1).padStart(2, '0')}</span>
                        <span className="tv-hot-body">
                          <b>{h.name}</b>
                          <small>
                            {h.year} · {h.kind}
                          </small>
                        </span>
                        <Icon name="chevron-right" size={18} />
                      </button>
                    ))}
                  </div>
                </>
              ) : null}

              <div className="tv-poster-grid tv-result-grid">
                {filteredItems.map((b) => {
                  const first = b.items[0]
                  return (
                    <button
                      key={`${first.siteId}-${first.vodId}`}
                      type="button"
                      className="tv-poster-card"
                      data-tv-focus
                      onClick={() =>
                        navigate(`/detail/${encodeURIComponent(first.siteId)}/${encodeURIComponent(first.vodId)}`, { state: first })
                      }
                    >
                      <span className="tv-poster-pic">
                        {b.pic ? <img src={b.pic} alt="" loading="lazy" /> : <span>{b.name.slice(0, 2)}</span>}
                        {b.items.length > 1 ? <em>{b.items.length} 源</em> : null}
                        <i className="tv-poster-src">{first.siteName || first.siteId}</i>
                      </span>
                      <b>{b.name}</b>
                      <small>{[b.remarks, b.year].filter(Boolean).join(' · ') || first.typeName || `${b.items.length} 条线路`}</small>
                    </button>
                  )
                })}
                {loading && !filteredItems.length
                  ? Array.from({ length: 10 }, (_, i) => (
                      <div className="tv-poster-card skeleton" key={i}>
                        <span className="tv-poster-pic" />
                        <span className="tv-skel-line" />
                      </div>
                    ))
                  : null}
              </div>
            </div>
          ) : (
            <div className="tv-explore">
              <div className="tv-explore-head">
                <div>
                  <h1>探索与搜索</h1>
                  <p>输入关键词，搜索已启用的订阅影视源</p>
                </div>
                <div className="tv-result-meta">
                  <span className="tv-result-pill active">订阅源搜索</span>
                  <span className="tv-result-pill">共 {pool.length} 个片名</span>
                </div>
              </div>

              <div className="tv-explore-section-head">
                <h2>最近搜索</h2>
                {recent.length ? (
                  <button type="button" className="tv-btn small tv-clear-btn" data-tv-focus onClick={clearRecent}>
                    清除记录
                  </button>
                ) : null}
              </div>
              <div className="tv-recent-row">
                {recent.length ? (
                  recent.map((q) => (
                    <button key={q} type="button" className="tv-chip" data-tv-focus onClick={() => submit(q)}>
                      {q}
                    </button>
                  ))
                ) : (
                  <span className="tv-candidate-empty">还没有搜索记录</span>
                )}
              </div>

              <div className="tv-explore-section-head">
                <h2>热门推荐</h2>
                <span>热门剧集与电影，确认即搜</span>
              </div>
              <div className="tv-hot-grid">
                {HOT_PICKS.map((h, i) => (
                  <button key={h.name} type="button" className="tv-hot-item" data-tv-focus onClick={() => submit(h.name)}>
                    <span className="tv-hot-rank">{String(i + 1).padStart(2, '0')}</span>
                    <span className="tv-hot-body">
                      <b>{h.name}</b>
                      <small>
                        {h.year} · {h.kind}
                      </small>
                    </span>
                    <Icon name="chevron-right" size={18} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </main>
      </div>

      {wd && !showDock ? (
        <button type="button" className="tv-dock-reopen" data-tv-focus onClick={reopenDock}>
          <Icon name="chevron-left" size={15} />
          展开搜索框
        </button>
      ) : null}

      {qrOpen ? (
        <div className="tv-modal-mask" onClick={closeQr}>
          <div
            className="tv-modal tv-qr-modal"
            role="dialog"
            aria-modal="true"
            aria-label="手机扫码输入"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tv-qr-code">
              {qrStarting ? (
                <div className="tv-qr-loading">二维码生成中…</div>
              ) : qrImg && !qrError && !qrExpired ? (
                <img src={qrImg} alt="手机扫码输入二维码" />
              ) : (
                <div className="tv-qr-placeholder">
                  <Icon name="qr" size={72} />
                </div>
              )}
            </div>
            <div className="tv-qr-info">
              <span className="tv-qr-eyebrow">MOVIESMX · 手机扫码输入</span>
              <h2>{qrExpired ? '二维码已过期' : qrError ? '扫码输入不可用' : '手机输入 · 电视搜片'}</h2>
              {qrStarting ? (
                <p className="tv-qr-desc">正在准备扫码页面…</p>
              ) : qrError ? (
                <p className="tv-qr-desc error">{qrError}</p>
              ) : qrExpired ? (
                <p className="tv-qr-desc">二维码有效期为 10 分钟，请重新生成后再扫一次。</p>
              ) : (
                <p className="tv-qr-desc">
                  手机连接同一 Wi-Fi，用相机或浏览器扫码；输入片名后点「立即在电视上搜索」，电视会自动开始搜索。
                </p>
              )}
              {qrUrl && !qrError && !qrExpired ? <div className="tv-qr-url">{qrUrl}</div> : null}
              {!qrStarting && !qrError && !qrExpired ? (
                <div className={`tv-qr-status${qrTip ? ' ok' : ''}`}>
                  <i />
                  {qrTip || '等待手机输入…'}
                </div>
              ) : null}
              <div className="tv-qr-actions">
                {qrError || qrExpired ? (
                  <button
                    type="button"
                    className="tv-btn primary"
                    data-tv-focus
                    onClick={() => void openQr()}
                  >
                    重新生成
                  </button>
                ) : null}
                <button
                  ref={qrCloseRef}
                  type="button"
                  className="tv-btn"
                  data-tv-focus
                  onClick={closeQr}
                >
                  {qrError || qrExpired ? '关闭' : '关闭扫码'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}