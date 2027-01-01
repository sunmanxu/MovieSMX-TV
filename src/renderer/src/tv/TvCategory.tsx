import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { SiteCatKey, Vod } from '@shared/types'
import {
  EMPTY_CAT_FILTER,
  REGION_FILTER_OPTIONS,
  YEAR_FILTER_OPTIONS,
  catFilterActive,
  catFilterCount,
  genreFilterOptions,
  type CatFilter
} from '@shared/catfilter'
import marvelLogo from '@/assets/marvel-logo.svg'
import dcLogo from '@/assets/dc-logo.svg'
import { focusFirstTv, focusInScope, focusTvElement } from './tvFocus'
import { TvPoster } from './TvPoster'

interface CatMeta {
  key: SiteCatKey
  label: string
}

const CATS: CatMeta[] = [
  { key: 'movie', label: '电影' },
  { key: 'tv', label: '剧集' },
  { key: 'anime', label: '动漫' },
  { key: 'show', label: '综艺' },
  { key: 'doc', label: '纪录片' }
]

const CAT_KEYS = new Set<string>(CATS.map((c) => c.key))
const STORE_KEY = 'moviesmx.tv.category'

interface CatCache {
  cat: SiteCatKey
  filter: CatFilter
  items: Vod[]
  page: number
  hasMore: boolean
  scrollTop: number
  focusKey?: string
}

let lastCatCache: CatCache | null = null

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

function mergeItems(prev: Vod[], incoming: Vod[]): Vod[] {
  const seen = new Set(prev.map((v) => `${v.siteId}-${v.vodId}`))
  const out = prev.slice()
  for (const v of incoming) {
    if (!v || !v.name || !v.siteId || !v.vodId) continue
    const k = `${v.siteId}-${v.vodId}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(v)
  }
  return out
}

function readStoredCat(): SiteCatKey {
  try {
    const raw = localStorage.getItem(STORE_KEY) || ''
    if (CAT_KEYS.has(raw)) return raw as SiteCatKey
  } catch {
    /* ignore */
  }
  return 'movie'
}

function scrollMainTop(): void {
  const main = document.querySelector<HTMLElement>('.tv-main')
  if (main) main.scrollTop = 0
}

const CatCard = memo(function CatCard({
  v,
  onOpen
}: {
  v: Vod
  onOpen: (v: Vod) => void
}): JSX.Element {
  const sub = [v.year, v.typeName].filter(Boolean).join(' · ') || v.remarks || ''
  return (
    <button
      type="button"
      className="tv-card tv-cat-card"
      data-tv-focus
      data-vod-key={`${v.siteId}-${v.vodId}`}
      onClick={() => onOpen(v)}
      title={v.name}
    >
      <span className="tv-card-pic">
        <TvPoster src={v.pic} name={v.name} siteId={v.siteId} vodId={v.vodId} fallbackText={v.name} />
      </span>
      <span className="tv-card-name">{v.name}</span>
      {sub ? <span className="tv-card-sub">{sub}</span> : null}
    </button>
  )
})

export function TvCategory(): JSX.Element {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const queryCatRaw = searchParams.get('cat')
  const queryCat = queryCatRaw && CAT_KEYS.has(queryCatRaw) ? (queryCatRaw as SiteCatKey) : null
  const bootRef = useRef<CatCache | null>(lastCatCache)
  const boot = bootRef.current
  // URL 指定了分类且与上次缓存不一致时，不套用旧分类海报墙，直接按新分类加载
  const useBoot = boot && (!queryCat || boot.cat === queryCat) ? boot : null
  const initialCat = queryCat ?? useBoot?.cat ?? readStoredCat()

  const [cat, setCat] = useState<SiteCatKey>(initialCat)
  const [filter, setFilter] = useState<CatFilter>(() => ({ ...(useBoot?.filter ?? EMPTY_CAT_FILTER) }))
  const [items, setItems] = useState<Vod[]>(() => useBoot?.items ?? [])
  const [page, setPage] = useState(() => useBoot?.page ?? 0)
  const [hasMore, setHasMore] = useState(() => useBoot?.hasMore ?? false)
  const [loading, setLoading] = useState(() => !useBoot)
  const [loadingMore, setLoadingMore] = useState(false)
  const [refining, setRefining] = useState(false)
  const [err, setErr] = useState('')
  const seqRef = useRef(0)
  const busyRef = useRef(false)
  const restoreKeyRef = useRef(useBoot?.focusKey ?? '')

  const stateRef = useRef({ cat, filter, items, page, hasMore })
  stateRef.current = { cat, filter, items, page, hasMore }

  // 左侧分类栏与右侧筛选/海报墙是两套布局，几何寻焦的「左右只认同排」无法跨区；
  // 这里补上两栏之间的左右切换：左栏 → 右侧第一条海报（无海报时落到筛选条），右侧最左列 → 左栏当前分类
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (!active) return
      const inRail = Boolean(active.closest('.tv-cat-rail'))
      const mainEl = active.closest<HTMLElement>('.tv-cat-main')
      if (e.key === 'ArrowRight' && inRail) {
        const main = document.querySelector<HTMLElement>('.tv-cat-main')
        if (main) {
          const card = main.querySelector<HTMLElement>('.tv-cat-grid [data-tv-focus]')
          const ok = focusInScope(
            main,
            '[data-tv-focus]',
            card ? '.tv-cat-grid [data-tv-focus]' : '.tv-cat-filters [data-tv-focus]'
          )
          if (ok) {
            e.preventDefault()
            e.stopPropagation()
          }
        }
        return
      }
      if (e.key === 'ArrowLeft' && mainEl) {
        const ar = active.getBoundingClientRect()
        let hasLeft = false
        const list = mainEl.querySelectorAll<HTMLElement>('[data-tv-focus]')
        for (let i = 0; i < list.length; i++) {
          const el = list[i]
          if (el === active) continue
          const r = el.getBoundingClientRect()
          if (r.width < 2 || r.height < 2) continue
          const dx = r.left + r.width / 2 - (ar.left + ar.width / 2)
          const dy = r.top + r.height / 2 - (ar.top + ar.height / 2)
          if (dx < -4 && Math.abs(dy) < Math.max(ar.height, r.height) * 0.55) {
            hasLeft = true
            break
          }
        }
        if (!hasLeft) {
          const rail = document.querySelector<HTMLElement>('.tv-cat-rail')
          if (rail && focusInScope(rail, '[data-tv-focus]', '[data-tv-default]')) {
            e.preventDefault()
            e.stopPropagation()
          }
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const load = useCallback(
    async (target: SiteCatKey, nextPage: number, activeFilter: CatFilter, reset: boolean): Promise<void> => {
      if (!reset && busyRef.current) return
      const seq = ++seqRef.current
      busyRef.current = true
      if (reset) {
        setLoading(true)
        setLoadingMore(false)
        setRefining(false)
        setErr('')
        setItems([])
        setHasMore(false)
        setPage(0)
      } else {
        setLoadingMore(true)
      }
      const filtered = catFilterActive(activeFilter)
      const onPartial = reset
        ? (part: { items: Vod[]; hasMore: boolean }): void => {
            if (seq !== seqRef.current) return
            const list = clean(part.items)
            if (list.length) {
              setItems(list)
              setHasMore(Boolean(part.hasMore))
              setLoading(false)
              setRefining(true)
            }
          }
        : undefined
      try {
        const res = await window.api.categoryFeed(
          target,
          nextPage,
          onPartial,
          filtered ? activeFilter : undefined
        )
        if (seq !== seqRef.current) return
        const incoming = clean(res.items)
        if (reset) setItems(incoming)
        else setItems((prev) => mergeItems(prev, incoming))
        setPage(nextPage)
        setHasMore(Boolean(res.hasMore))
        setLoading(false)
        setLoadingMore(false)
        setRefining(false)
        window.requestAnimationFrame(() => {
          const main = document.querySelector<HTMLElement>('.tv-main')
          const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
          if (!main || !active || !main.contains(active) || !active.hasAttribute('data-tv-focus')) {
            focusFirstTv()
          }
        })
      } catch (e) {
        if (seq !== seqRef.current) return
        setLoading(false)
        setLoadingMore(false)
        setRefining(false)
        setErr(e instanceof Error ? e.message : String(e))
      } finally {
        if (seq === seqRef.current) {
          busyRef.current = false
          setLoadingMore(false)
        }
      }
    },
    []
  )

  useEffect(() => {
    const bootState = useBoot
    const main = document.querySelector<HTMLElement>('.tv-main')
    if (bootState) {
      window.requestAnimationFrame(() => {
        if (main) main.scrollTop = bootState.scrollTop
        // 从详情返回分类时优先把焦点送回刚才点开的那张卡片，保留浏览位置
        const key = bootState.focusKey
        if (key) {
          const cards = document.querySelectorAll<HTMLElement>('.tv-cat-card[data-vod-key]')
          for (let i = 0; i < cards.length; i++) {
            if (cards[i].dataset.vodKey === key) {
              focusTvElement(cards[i])
              return
            }
          }
        }
        focusFirstTv()
      })
    } else {
      focusFirstTv()
      void load(initialCat, 0, filter, true)
    }
    return () => {
      const cur = stateRef.current
      const scroller = document.querySelector<HTMLElement>('.tv-main')
      lastCatCache = {
        cat: cur.cat,
        filter: cur.filter,
        items: cur.items,
        page: cur.page,
        hasMore: cur.hasMore,
        scrollTop: scroller?.scrollTop ?? 0,
        focusKey: restoreKeyRef.current
      }
    }
    // 只在页面挂载/卸载时处理缓存恢复与保存，分类/筛选切换由事件显式加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 「更多」菜单里的快捷分类通过 ?cat=xxx 切换；页面已挂载时监听参数变化重新加载
  useEffect(() => {
    if (!queryCat || queryCat === cat) return
    const empty = { ...EMPTY_CAT_FILTER }
    setCat(queryCat)
    setFilter(empty)
    try {
      localStorage.setItem(STORE_KEY, queryCat)
    } catch {
      /* ignore */
    }
    scrollMainTop()
    void load(queryCat, 0, empty, true)
    // 从顶栏「更多」快捷分类切换过来时，原焦点按钮已随菜单卸载；立刻把焦点送回当前分类栏选中项
    window.setTimeout(() => {
      const activeRail = document.querySelector<HTMLElement>('.tv-cat-rail-item.active')
      if (activeRail) focusTvElement(activeRail)
      else focusFirstTv()
    }, 40)
  }, [queryCat, cat, load])

  const selectCat = useCallback(
    (next: SiteCatKey): void => {
      if (next === cat) {
        scrollMainTop()
        return
      }
      const empty = { ...EMPTY_CAT_FILTER }
      setCat(next)
      setFilter(empty)
      try {
        localStorage.setItem(STORE_KEY, next)
      } catch {
        /* ignore */
      }
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev)
          params.set('cat', next)
          return params
        },
        { replace: true }
      )
      scrollMainTop()
      void load(next, 0, empty, true)
    },
    [cat, load, setSearchParams]
  )

  const patchFilter = useCallback(
    (patch: Partial<CatFilter>): void => {
      const next = { ...filter, ...patch }
      if (next.year === filter.year && next.region === filter.region && next.genre === filter.genre) return
      setFilter(next)
      scrollMainTop()
      void load(cat, 0, next, true)
    },
    [cat, filter, load]
  )

  const resetFilter = useCallback((): void => {
    patchFilter({ ...EMPTY_CAT_FILTER })
  }, [patchFilter])

  const loadMore = useCallback((): void => {
    if (loading || loadingMore || !hasMore) return
    void load(cat, page + 1, filter, false)
  }, [cat, filter, hasMore, load, loading, loadingMore, page])

  const retry = useCallback((): void => {
    void load(cat, 0, filter, true)
  }, [cat, filter, load])

  const openDetail = useCallback(
    (v: Vod): void => {
      restoreKeyRef.current = `${v.siteId}-${v.vodId}`
      navigate(`/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`, { state: v })
    },
    [navigate]
  )

  const activeMeta = useMemo(() => CATS.find((c) => c.key === cat) ?? CATS[0], [cat])
  const genreOptions = useMemo(() => genreFilterOptions(cat), [cat])
  const filterRows = useMemo(
    () => [
      { key: 'genre' as const, label: '类型', options: genreOptions },
      { key: 'region' as const, label: '地区', options: REGION_FILTER_OPTIONS },
      { key: 'year' as const, label: '年份', options: YEAR_FILTER_OPTIONS }
    ],
    [genreOptions]
  )
  const activeFilterCount = catFilterCount(filter)
  const hasActiveFilter = catFilterActive(filter)

  return (
    <div className="tv-page tv-cat-page">
      <div className="tv-cat-layout">
        <aside className="tv-cat-rail">
          <div className="tv-cat-rail-title">片库分类</div>
          <div className="tv-cat-rail-list">
            {CATS.map((c) => (
              <button
                key={c.key}
                type="button"
                className={`tv-cat-rail-item${c.key === cat ? ' active' : ''}`}
                data-tv-focus
                data-tv-default={c.key === cat ? '1' : undefined}
                onClick={() => selectCat(c.key)}
              >
                <span className="tv-cat-rail-name">{c.label}</span>
              </button>
            ))}
            <button
              type="button"
              className="tv-cat-rail-item tv-cat-rail-ip is-marvel"
              data-tv-focus
              onClick={() => navigate('/marvel')}
            >
              <span className="tv-cat-rail-ip-logo">
                <img src={marvelLogo} alt="" />
              </span>
              <span className="tv-cat-rail-name">漫威</span>
            </button>
            <button
              type="button"
              className="tv-cat-rail-item tv-cat-rail-ip is-dc"
              data-tv-focus
              onClick={() => navigate('/dc')}
            >
              <span className="tv-cat-rail-ip-logo is-dc">
                <img src={dcLogo} alt="" />
              </span>
              <span className="tv-cat-rail-name">DC</span>
            </button>
          </div>
          <p className="tv-cat-rail-tip">按右键进入筛选与海报墙</p>
        </aside>

        <section className="tv-cat-main">
          <div className="tv-cat-filters" aria-label="分类筛选">
            {filterRows.map((row) => (
              <div className="tv-cat-filter-row" key={row.key}>
                <span className="tv-cat-filter-label">{row.label}</span>
                <div className="tv-cat-filter-track">
                  {row.options.map((opt) => {
                    const active = filter[row.key] === opt.value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={`tv-cat-chip${active ? ' active' : ''}`}
                        data-tv-focus
                        onClick={() => patchFilter({ [row.key]: opt.value } as Partial<CatFilter>)}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
                {row.key === 'year' && activeFilterCount > 0 ? (
                  <button type="button" className="tv-btn small tv-cat-reset" data-tv-focus onClick={resetFilter}>
                    清空筛选（{activeFilterCount}）
                  </button>
                ) : null}
              </div>
            ))}
          </div>

          {loading && !items.length ? (
            <div className="tv-cat-skeleton-wrap">
              <div className="tv-cat-grid tv-cat-skeleton" aria-hidden="true">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div className="tv-cat-skel" key={i}>
                    <span className="tv-cat-skel-pic" />
                    <span className="tv-cat-skel-line" />
                    <span className="tv-cat-skel-line short" />
                  </div>
                ))}
              </div>
              <div className="tv-cat-skeleton-hint">
                <span className="spin" />
                <span>
                  {hasActiveFilter ? '正在筛选片源，先回来的站点会立刻显示…' : `正在加载${activeMeta.label}片单…`}
                </span>
              </div>
            </div>
          ) : err && !items.length ? (
            <div className="tv-empty">
              <p>加载失败：{err}</p>
              <button type="button" className="tv-btn small primary" data-tv-focus onClick={retry}>
                重试
              </button>
            </div>
          ) : items.length ? (
            <>
              {err ? <div className="tv-notice error tv-cat-warn">部分片源加载异常：{err}</div> : null}
              {refining ? <div className="tv-cat-refining">正在继续汇总更多片源…</div> : null}
              <div className="tv-cat-grid">
                {items.map((v) => (
                  <CatCard key={`${v.siteId}-${v.vodId}`} v={v} onOpen={openDetail} />
                ))}
              </div>
              <div className="tv-cat-more">
                {hasMore ? (
                  <button
                    type="button"
                    className="tv-btn small tv-cat-more-btn"
                    data-tv-focus
                    onClick={loadMore}
                  >
                    {loadingMore ? '正在加载…' : '加载更多'}
                  </button>
                ) : refining ? null : (
                  <span className="tv-cat-end">已经到底了 · 共 {items.length} 部</span>
                )}
              </div>
            </>
          ) : (
            <div className="tv-empty">
              <p>{hasActiveFilter ? '没有符合筛选条件的影片，换个条件试试。' : '这个分类暂时没有片单。'}</p>
              {hasActiveFilter ? (
                <button type="button" className="tv-btn small" data-tv-focus onClick={resetFilter}>
                  清空筛选
                </button>
              ) : (
                <button type="button" className="tv-btn small" data-tv-focus onClick={retry}>
                  重新加载
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}