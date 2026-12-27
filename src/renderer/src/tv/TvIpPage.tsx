import { useEffect, useMemo, useState } from 'react'
import type { Vod } from '@shared/types'
import type { IpUniverse } from '@shared/ipdb'
import marvelLogo from '@/assets/marvel-logo.svg'
import dcLogo from '@/assets/dc-logo.svg'
import { focusFirstTv } from './tvFocus'
import {
  IpChronicle,
  UNIVERSE_META,
  UNIVERSE_ORDER,
  buildChronEntries,
  type ChronKind,
  type ChronSort
} from '@/pages/IpChronicle'

const SORTS: { key: ChronSort; label: string }[] = [
  { key: 'release', label: '上映时间' },
  { key: 'timeline', label: '剧情时间线' },
  { key: 'series', label: '按系列' }
]

export function TvIpPage({ owner }: { owner: 'marvel' | 'dc' }): JSX.Element {
  const [items, setItems] = useState<Vod[]>([])
  const [loading, setLoading] = useState(true)
  const [scan, setScan] = useState({ running: false, done: 0, total: 0 })
  const [kind, setKind] = useState<ChronKind>('all')
  const [sort, setSort] = useState<ChronSort>('release')
  const [universe, setUniverse] = useState<IpUniverse | 'all'>('all')
  const [tick, setTick] = useState(0)
  const label = owner === 'marvel' ? '漫威' : 'DC'

  useEffect(() => {
    setKind('all')
    setSort('release')
    setUniverse('all')
    setItems([])
    setLoading(true)
    setTick((n) => n + 1)
  }, [owner])

  useEffect(() => {
    let alive = true
    let timer = 0
    const pull = async (): Promise<void> => {
      try {
        const r = await window.api.ip.feed(owner)
        if (!alive) return
        setItems(r.items ?? [])
        setScan({ running: r.running, done: r.done, total: r.total })
        setLoading(false)
        if (r.running) timer = window.setTimeout(() => void pull(), 400)
      } catch {
        if (alive) {
          setScan((s) => ({ ...s, running: false }))
          setLoading(false)
        }
      }
    }
    void pull()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [owner, tick])

  const entries = useMemo(() => buildChronEntries(items), [items])

  useEffect(() => {
    if (!loading) focusFirstTv()
  }, [loading])

  const universes = UNIVERSE_ORDER[owner]

  return (
    <div className="tv-page tv-ip-page">
      <div className="tv-page-head tv-ip-head">
        <div>
          <span className="tv-eyebrow tv-ip-eyebrow">
            <span className={`tv-ip-logo${owner === 'dc' ? ' is-dc' : ' is-marvel'}`}>
              <img src={owner === 'dc' ? dcLogo : marvelLogo} alt="" />
            </span>
            <span>宇宙</span>
          </span>
          <h1>{label}编年史</h1>
        </div>
        <div className="tv-ip-filters">
          <div className="tv-chip-row tv-ip-kindrow">
            {(
              [
                ['all', '全部'],
                ['movie', '仅电影'],
                ['tv', '仅剧集']
              ] as [ChronKind, string][]
            ).map(([key, text]) => (
              <button
                key={key}
                type="button"
                className={`tv-chip${kind === key ? ' active' : ''}`}
                data-tv-focus
                data-tv-default={kind === key ? '1' : undefined}
                onClick={() => setKind(key)}
              >
                {text}
              </button>
            ))}
          </div>
          <div className="tv-chip-row tv-ip-sortrow">
            {SORTS.map((s) => (
              <button
                key={s.key}
                type="button"
                className={`tv-chip${sort === s.key ? ' active' : ''}`}
                data-tv-focus
                onClick={() => setSort(s.key)}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="tv-chip-row tv-universe-row">
            <button
              type="button"
              className={`tv-chip${universe === 'all' ? ' active' : ''}`}
              data-tv-focus
              onClick={() => setUniverse('all')}
            >
              全部宇宙
            </button>
            {universes.map((u) => (
              <button
                key={u}
                type="button"
                className={`tv-chip${universe === u ? ' active' : ''}`}
                data-tv-focus
                onClick={() => setUniverse(u)}
              >
                {UNIVERSE_META[u].label}
              </button>
            ))}
            {scan.running ? <span className="tv-scan-tip">正在扫片源 {scan.done}/{scan.total || '—'}…</span> : null}
          </div>
        </div>
      </div>

      <div className="tv-ip-body">
        <IpChronicle
          owner={owner}
          entries={entries}
          kind={kind}
          sort={sort}
          universe={universe}
          bigPoster
          directStatic
          loading={loading}
          scanRunning={scan.running}
          scanDone={scan.done}
          scanTotal={scan.total}
        />
      </div>
    </div>
  )
}