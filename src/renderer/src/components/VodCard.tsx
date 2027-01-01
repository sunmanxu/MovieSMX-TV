import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { Vod, VodBundle, VodDetail } from '@shared/types'
import { toast } from '@/store'
import { Poster } from './Poster'
import { useLongPress } from './DoubanMarkMenu'

const norm = (s: string): string => s.replace(/[\s·・:：\-—()（）.]/g, '').toLowerCase()

function CardBody({ vod }: { vod: Vod }): JSX.Element {
  return (
    <div className="vod-card-body">
      <div className="vod-card-name">{vod.name}</div>
      <div className="vod-card-sub">{[vod.remarks, vod.year].filter(Boolean).join(' · ') || vod.siteName}</div>
    </div>
  )
}

const staticResolveCache = new Map<string, { at: number; hit: Vod | null }>()
const staticResolveInflight = new Map<string, Promise<Vod | null>>()

/** 内置卡片按片名去各站搜一个能直接进详情的真条目（快速搜索 + 校验可用源 + 去重/短缓存，避免连点堆叠） */
export function resolveStaticVod(vod: Vod): Promise<Vod | null> {
  const key = `${norm(vod.name)}|${vod.year ?? ''}`
  const now = Date.now()
  const cached = staticResolveCache.get(key)
  if (cached?.hit && now - cached.at < 10 * 60_000) return Promise.resolve(cached.hit)
  const running = staticResolveInflight.get(key)
  if (running) return running
  const job = (async (): Promise<Vod | null> => {
    const search = window.api.quickSearch ?? window.api.search
    const all = (await search(vod.name)) as VodBundle[]
    const flat = all.flatMap((b) => b.items ?? [])
    const t = norm(vod.name)
    const exact = flat.filter((v) => norm(v.name) === t)
    const sameYear = vod.year ? flat.filter((v) => (v.year || '').startsWith(vod.year)) : []
    const ordered: Vod[] = []
    const seen = new Set<string>()
    for (const v of [
      ...exact,
      ...sameYear.filter((v) => norm(v.name) === t),
      ...sameYear,
      ...flat.filter((v) => {
        const n = norm(v.name)
        return n.length > 2 && (n.includes(t) || t.includes(n))
      })
    ]) {
      const k = `${v.siteId}|${v.vodId}`
      if (seen.has(k)) continue
      seen.add(k)
      ordered.push(v)
      if (ordered.length >= 4) break
    }
    if (!ordered.length) return null
    // 快速搜索只保证“搜到了”，不等于详情接口能返回可播线路；
    // 选源前用短超时并行验一下，避免挑中卡死站后详情页等十几秒才报 timeout。
    const probe = (v: Vod): Promise<Vod | null> =>
      new Promise((resolve) => {
        let done = false
        const finish = (out: Vod | null): void => {
          if (done) return
          done = true
          window.clearTimeout(timer)
          resolve(out)
        }
        const timer = window.setTimeout(() => finish(null), 5000)
        window.api
          .detail(v.siteId, v.vodId)
          .then((d: VodDetail | null) => {
            const ok = !!d?.lines?.some((l) => l.episodes?.length)
            finish(ok ? v : null)
          })
          .catch(() => finish(null))
      })
    const hit = await new Promise<Vod | null>((resolve) => {
      let left = ordered.length
      let done = false
      const finish = (v: Vod | null): void => {
        if (done) return
        done = true
        resolve(v)
      }
      for (const v of ordered) {
        probe(v)
          .then((ok) => {
            if (ok) finish(ok)
          })
          .finally(() => {
            left -= 1
            if (left <= 0) finish(null)
          })
      }
      window.setTimeout(() => finish(null), 5400)
    })
    if (hit) {
      if (staticResolveCache.size > 120) staticResolveCache.delete(staticResolveCache.keys().next().value as string)
      staticResolveCache.set(key, { at: Date.now(), hit })
    }
    return hit
  })().finally(() => staticResolveInflight.delete(key))
  staticResolveInflight.set(key, job)
  return job
}

/**
 * 内置片单里的卡（siteId === 'ipstatic'）没有真片源 id，点下去不能直接进详情，
 * 先拿片名去各站搜一遍：搜到就跳真卡片，搜不到就明说。
 */
function StaticCard({ vod }: { vod: Vod }): JSX.Element {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const press = useLongPress({ name: vod.name, year: vod.year, sub: vod.sub, doubanId: (vod as Vod & { doubanId?: string }).doubanId })

  async function open(): Promise<void> {
    if (busy) return
    setBusy(true)
    toast(`正在站内找《${vod.name}》…`)
    try {
      const hit = await resolveStaticVod(vod)
      if (!hit) {
        toast('站里暂时没搜到这部，等片源更新再点一次')
        return
      }
      navigate(`/detail/${encodeURIComponent(hit.siteId)}/${encodeURIComponent(hit.vodId)}`, {
        state: hit
      })
    } catch {
      toast('搜索出错了，稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <a
      className="vod-card vod-card-static"
      role="button"
      tabIndex={0}
      title={vod.name}
      aria-busy={busy}
      {...press}
      onClick={() => void open()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          void open()
        }
      }}
    >
      <Poster
        src={vod.pic}
        name={vod.name}
        year={vod.year}
        sub={vod.sub}
        siteId={vod.siteId}
        vodId={vod.vodId}
      />
      <CardBody vod={vod} />
    </a>
  )
}

export function VodCard({ vod, eager }: { vod: Vod; eager?: boolean }): JSX.Element {
  const press = useLongPress({ name: vod.name, year: vod.year, sub: vod.sub, doubanId: (vod as Vod & { doubanId?: string }).doubanId })
  if (vod.siteId === 'ipstatic') return <StaticCard vod={vod} />
  const to = `/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`
  // 顺带把这张卡的资料带到详情页，先铺版面再去补简介/选集
  return (
    <Link className="vod-card" to={to} state={vod} title={vod.name} {...press}>
      <Poster
        src={vod.pic}
        name={vod.name}
        year={vod.year}
        sub={vod.sub}
        siteId={vod.siteId}
        vodId={vod.vodId}
        eager={eager}
      />
      <CardBody vod={vod} />
    </Link>
  )
}
