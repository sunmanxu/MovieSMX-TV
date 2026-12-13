import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CatKey, RatingHint, SiteCatKey, Vod } from '@shared/types'
import { VodCard } from '@/components/VodCard'
import { Icon } from '@/components/Icon'
import { useStore } from '@/store'
import { SLIM } from '@/lib/slim'
import { metaKeyOf } from '@/lib/rating'

const CHIPS: { key: CatKey; label: string }[] = (
  [
    { key: 'movie' as CatKey, label: '电影' },
    { key: 'tv' as CatKey, label: '剧集' },
    { key: 'show' as CatKey, label: '综艺' },
    { key: 'anime' as CatKey, label: '动漫' },
    { key: 'doc' as CatKey, label: '纪录片' },
    { key: 'marvel' as CatKey, label: '漫威' },
    { key: 'dc' as CatKey, label: 'DC' }
  ] as { key: CatKey; label: string; on?: boolean }[]
)
  .filter((c) => SLIM.ipPools || (c.key !== 'marvel' && c.key !== 'dc'))
  .map((c) => ({ key: c.key, label: c.label }))

/** 漫威 / DC 走本地规则表的片池，不走站点分类接口 */
const IP_KEYS = new Set<CatKey>(['marvel', 'dc'])
const isIp = (k: CatKey): k is 'marvel' | 'dc' => IP_KEYS.has(k)

type SortKey = 'default' | 'rating' | 'yearNew' | 'yearOld'

const SORTS: { key: SortKey; label: string; tip: string }[] = [
  { key: 'default', label: '默认', tip: '按片源原本的顺序' },
  { key: 'yearNew', label: '新→旧', tip: '年份新的在前' },
  { key: 'yearOld', label: '旧→新', tip: '年份老的在前' }
]

const LAST_KEY = 'moviesmx.cat'
const SORT_KEY = 'moviesmx.catsort'
/** 一次挂多少张卡，滚到尾巴再加一屏 */
const PAGE_STEP = 24

/**
 * 五个分类的首屏常驻内存：软件一开就按顺序摸一遍，
 * 之后切分类直接出图，不用先看一屏骨架再等 IPC。
 */
const FEED_CACHE = new Map<CatKey, { items: Vod[]; hasMore: boolean; at: number }>()
const FEED_TTL = 10 * 60_000
const WARM_KEYS: CatKey[] = ['movie', 'tv', 'show', 'anime', 'doc']

/**
 * 冷启动第一屏。
 *
 * 采集站第一页要十几秒才回来，这段时间以前是一屏骨架——电视开机就盯着灰块等。
 * 所以把上次拿到的第一页（只存 30 条，够铺满一屏）落在 localStorage 里，
 * 下次开机先把这版直接铺上去，再静默换成新的。图有磁盘缓存，出来就是现成的。
 */
const DISK_KEY = (cat: CatKey): string => `moviesmx.feed.${cat}`
const DISK_TTL = 12 * 3600_000

function readDisk(cat: CatKey): Vod[] {
  try {
    const raw = localStorage.getItem(DISK_KEY(cat))
    if (!raw) return []
    const parsed = JSON.parse(raw) as { at: number; items: Vod[] }
    if (!parsed || !Array.isArray(parsed.items) || !parsed.items.length) return []
    if (Date.now() - parsed.at > DISK_TTL) return []
    return parsed.items
  } catch {
    return []
  }
}

function writeDisk(cat: CatKey, items: Vod[]): void {
  try {
    localStorage.setItem(DISK_KEY(cat), JSON.stringify({ at: Date.now(), items: items.slice(0, 30) }))
  } catch {
    /* 存不进就算了，不挡事 */
  }
}

let warmStarted = false

/** 启动预热：错开一点慢慢取，别把采集站和封面一起打满 */
export function warmCategoryFeeds(): void {
  if (warmStarted) return
  warmStarted = true
  WARM_KEYS.forEach((key, i) => {
    window.setTimeout(() => {
      const hit = FEED_CACHE.get(key)
      if (hit && Date.now() - hit.at < FEED_TTL) return
      void window.api
        .categoryFeed(key as SiteCatKey, 0)
        .then((res) => {
          if (!res.items.length) return
          FEED_CACHE.set(key, { items: res.items, hasMore: res.hasMore, at: Date.now() })
        })
        .catch(() => {
          /* 预热失败无所谓，切过去的时候还会再拉一次 */
        })
    }, 1400 + i * 900)
  })
}

/** 年份取片名后面的四位，取不到当 0 处理 */
function yearOf(v: Vod): number {
  const hit = /(\d{4})/.exec(String(v.year ?? ''))
  return hit ? Number(hit[1]) : 0
}

/**
 * 排序只认豆瓣和烂番茄：豆瓣分优先，没有就按 10 分制折算烂番茄。
 * 片源自带的 score 不参与——各站打分口径混乱，会把莫名其妙的片顶到前排。
 */
function scoreOf(v: Vod, ratings: Record<string, RatingHint>): number {
  const h = ratings[metaKeyOf(v.name, v.year ?? '')]
  if (!h) return -1
  if (typeof h.douban === 'number') return h.douban
  if (typeof h.tomato === 'number') return h.tomato / 10
  return -1
}

export function Categories(): JSX.Element {
  const [cat, setCat] = useState<CatKey>(() => {
    const saved = localStorage.getItem(LAST_KEY)
    return (CHIPS.find((c) => c.key === saved)?.key ?? 'movie') as CatKey
  })
  const [sort, setSort] = useState<SortKey>(() => {
    const saved = localStorage.getItem(SORT_KEY)
    return (SORTS.find((s) => s.key === saved)?.key ?? 'default') as SortKey
  })
  const [items, setItems] = useState<Vod[]>([])
  const [loading, setLoading] = useState(false)
  const [hasMore, setHasMore] = useState(true)
  const [err, setErr] = useState('')
  const ratings = useStore((s) => s.ratings)
  /**
   * 电视这边一次只挂 24 张卡，滚到尾巴再加 24 张。
   * 一口气挂 140 个 <img> + 140 个组件，在这颗弱 SoC 上光版面计算就要几百毫秒，
   * 一次按键都要等——分批之后首屏两三百毫秒就出来了，后面的图反正也不在屏幕上。
   */
  const [limit, setLimit] = useState(PAGE_STEP)

  /**
   * 漫威 / DC 两块片池在 SLIM 里关掉了：它们要现场扫四个站，首屏会明显变慢。
   * 关掉后这里永远不挂载，切分类只走站点分类接口。
   */
  const [ipOn] = useState(false)

  const pageRef = useRef(0)
  const seqRef = useRef(0)
  const busyRef = useRef(false)
  const hasMoreRef = useRef(true)
  const catRef = useRef<CatKey>(cat)
  const sentinel = useRef<HTMLDivElement>(null)

  const load = useCallback(async (target: CatKey, next: number, reset: boolean): Promise<void> => {
    if (isIp(target)) return
    const siteCat = target as SiteCatKey
    // 换分类时新请求直接顶掉旧的；同分类滚动时不允许并发
    if (!reset && busyRef.current) return
    if (!reset && !hasMoreRef.current) return
    // 首屏有内存缓存：先把图铺上，再静默刷新第一页
    if (reset) {
      const hit = FEED_CACHE.get(target)
      if (hit && Date.now() - hit.at < FEED_TTL && hit.items.length) {
        setItems(hit.items)
        hasMoreRef.current = hit.hasMore
        setHasMore(hit.hasMore)
        pageRef.current = 0
      }
    }
    const seq = ++seqRef.current
    busyRef.current = true
    setLoading(true)
    setErr('')
    try {
      const res = await window.api.categoryFeed(siteCat, next)
      if (seq !== seqRef.current) return
      if (reset && res.items.length) {
        FEED_CACHE.set(target, { items: res.items, hasMore: res.hasMore, at: Date.now() })
        writeDisk(target, res.items)
      }
      setItems((prev) => {
        if (reset) {
          /*
           * 刷新第一页时不要把整列表按服务器顺序重排。
           * 首屏现在先铺磁盘缓存、再静默换新，两边顺序经常差几条——直接替换会让
           * 用户刚瞄上的那张卡换人、焦点跟着跳回第一张。
           * 已经有片子时保持原有顺序，新出现的补在后面，用户看到的版面才是稳的。
           */
          if (!prev.length) return res.items
          const key = (v: Vod): string => `${v.siteId}-${v.vodId}`
          const fresh = new Map(res.items.map((v) => [key(v), v]))
          const kept = prev
            .filter((v) => fresh.has(key(v)))
            .map((v) => fresh.get(key(v)) as Vod)
          const known = new Set(kept.map(key))
          for (const v of res.items) {
            if (!known.has(key(v))) {
              kept.push(v)
              known.add(key(v))
            }
          }
          return kept
        }
        const seen = new Set(prev.map((v) => `${v.siteId}-${v.vodId}`))
        return [...prev, ...res.items.filter((v) => !seen.has(`${v.siteId}-${v.vodId}`))]
      })
      pageRef.current = next
      hasMoreRef.current = res.hasMore
      setHasMore(res.hasMore)
      if (!res.items.length && reset) setErr('这个分类暂时没抓到片，换个分类试试')
    } catch (e) {
      if (seq !== seqRef.current) return
      setErr(`加载失败：${(e as Error).message}`)
    } finally {
      if (seq === seqRef.current) {
        busyRef.current = false
        setLoading(false)
      }
    }
  }, [])

  // 换分类：有内存缓存就直接铺上（不闪骨架），没有才清空等新的一页
  useEffect(() => {
    catRef.current = cat
    localStorage.setItem(LAST_KEY, cat)
    hasMoreRef.current = true
    pageRef.current = 0
    const hit = FEED_CACHE.get(cat)
    const fresh = hit && Date.now() - hit.at < FEED_TTL && hit.items.length > 0
    const disk = fresh ? [] : readDisk(cat)
    setItems(fresh ? hit.items : disk)
    setHasMore(fresh ? hit.hasMore : true)
    setErr('')
    setLimit(PAGE_STEP)
    void load(cat, 0, true)
  }, [cat, load])

  /* 排序在本地做：年份直接读片名，不再等豆瓣评分回来 */
  const shown = useMemo(() => {
    if (sort === 'default') return items
    const arr = [...items]
    if (sort === 'rating') {
      arr.sort((a, b) => scoreOf(b, ratings) - scoreOf(a, ratings))
    } else if (sort === 'yearNew') {
      arr.sort((a, b) => yearOf(b) - yearOf(a))
    } else {
      // 年份不知道的沉到最后，别把它顶在第一排
      arr.sort((a, b) => (yearOf(a) || 9999) - (yearOf(b) || 9999))
    }
    return arr
  }, [items, sort, ratings])

  /* 评分这一档里有多少已经查到分了，让「评分」排序的进度看得见 */
  const ratedCount = useMemo(() => {
    if (sort !== 'rating') return 0
    return items.reduce((n, v) => n + (scoreOf(v, ratings) > 0 ? 1 : 0), 0)
  }, [items, sort, ratings])

  // 触底再拉一页
  useEffect(() => {
    if (isIp(cat)) return
    const el = sentinel.current
    if (!el) return
    const root = document.querySelector('.app-content')
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        // 先把已经拿到但没挂的卡放出来，比再等一次请求快得多
        setLimit((l) => l + PAGE_STEP)
        if (!busyRef.current && hasMoreRef.current) {
          void load(catRef.current, pageRef.current + 1, false)
        }
      },
      { root, rootMargin: '600px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [load])

  return (
    <div className="page">
      <div className="cat-bar">
        <div className="chip-row" role="tablist" aria-label="片源分类">
          {CHIPS.map((c) => (
            <button
              key={c.key}
              type="button"
              role="tab"
              aria-selected={cat === c.key}
              className={`chip${cat === c.key ? ' active' : ''}`}
              onClick={() => {
                if (c.key !== cat) setCat(c.key)
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="cat-tools">
          {isIp(cat) ? null : (
            <>
              <span className="cat-sort-label">排序</span>
              <div className="seg seg-sm" role="group" aria-label="排序方式">
                {SORTS.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    title={s.tip}
                    className={sort === s.key ? 'on' : ''}
                    onClick={() => {
                      setSort(s.key)
                      localStorage.setItem(SORT_KEY, s.key)
                    }}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              {items.length ? (
                <span className="cat-count">
                  {sort === 'rating' ? `${items.length} 部 · 已评分 ${ratedCount}` : `${items.length} 部`}
                </span>
              ) : null}
            </>
          )}
        </div>
      </div>

      {ipOn ? <div className="ip-panes" /> : null}

      {!isIp(cat) && items.length ? (
        <div className="home-grid cat-grid">
          {shown.slice(0, limit).map((vod) => (
            <VodCard key={`${vod.siteId}-${vod.vodId}`} vod={vod} />
          ))}
        </div>
      ) : null}

      {!isIp(cat) && !items.length && loading ? (
        <div className="home-grid cat-grid">
          {Array.from({ length: 12 }, (_, i) => (
            <div className="vod-card" key={i}>
              <span className="skeleton sk-poster" />
              <div className="vod-card-body">
                <span className="skeleton sk-line" />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {!isIp(cat) && err ? (
        <div className="cat-empty">
          <Icon name="folder" size={24} />
          <p>{err}</p>
          <button type="button" className="btn btn-sm" onClick={() => void load(cat, 0, true)}>
            <Icon name="refresh" size={13} /> 重试
          </button>
        </div>
      ) : null}

      {isIp(cat) ? null : (
        <>
          <div className="cat-foot">
            {loading && items.length ? <span className="spin" /> : null}
            {!loading && items.length && !hasMore ? <span>到底了</span> : null}
          </div>
          <div ref={sentinel} style={{ height: 1 }} />
        </>
      )}
    </div>
  )
}
