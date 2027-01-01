import { useEffect, useRef, useState } from 'react'
import { nativeImage } from '@native/imgCache'

interface Props {
  src?: string
  name: string
  siteId?: string
  vodId?: string
  /** 占位文字样式，默认卡片首字 */
  fallbackClass?: string
  /** 占位显示文字，默认取片名前两字 */
  fallbackText?: string
  className?: string
  alt?: string
  loading?: 'eager' | 'lazy'
}

const cleanTitle = (s: string): string =>
  s
    .replace(/[\s·・:：\-—()（）[\]【】]/g, '')
    .replace(/(粤语|国语|普通话|原声|中字|中文字幕|双字|hdr|4k|hd|高清|蓝光|tc|ts)+$/gi, '')
    .trim()

function isHttp(u: string): boolean {
  return /^https?:\/\//i.test(u)
}

/**
 * TV 端海报：原图挂了先走原生 CapacitorHttp 把图画回来（绕开 WebView 图床/Cloudflare 限制），
 * 还不行再去同片其它源捞备用海报，最后才退化首字占位；结果模块级缓存减少重复请求。
 */
const resolvedCache = new Map<string, string>()

export function TvPoster({
  src,
  name,
  siteId,
  vodId,
  fallbackClass = 'tv-card-fallback',
  fallbackText,
  className,
  alt = '',
  loading = 'lazy'
}: Props): JSX.Element {
  const cacheKey = `${src || ''}|${name}|${siteId || ''}|${vodId || ''}`
  const cached = resolvedCache.get(cacheKey) || ''
  const [urls, setUrls] = useState<string[]>(() => {
    if (cached) return [cached]
    return src ? [src] : []
  })
  const [idx, setIdx] = useState(0)
  const [blobSrc, setBlobSrc] = useState('')
  const [bad, setBad] = useState(!src && !cached)
  const nativeTried = useRef<Set<string>>(new Set())
  const altsAsked = useRef(false)
  const alive = useRef(true)
  const currentUrl = urls[idx] || ''

  useEffect(() => {
    alive.current = true
    const hit = resolvedCache.get(cacheKey) || ''
    setUrls(hit ? [hit] : src ? [src] : [])
    setIdx(0)
    setBlobSrc('')
    setBad(!src && !hit)
    nativeTried.current = new Set()
    altsAsked.current = false
    return () => {
      alive.current = false
    }
  }, [cacheKey, src])

  async function loadAltPics(): Promise<string[]> {
    const out: string[] = []
    const add = (p?: string): void => {
      const u = (p || '').trim()
      if (!u || u === src || out.includes(u) || urls.includes(u)) return
      out.push(u)
    }
    try {
      if (siteId && vodId) {
        const rows = await window.api.others(siteId, vodId, name)
        for (const v of rows || []) {
          add(v.pic)
          if (out.length >= 4) break
        }
      }
    } catch {
      /* ignore */
    }
    const base = cleanTitle(name)
    if (!out.length && base && base !== name) {
      try {
        if (siteId && vodId) {
          const rows = await window.api.others(siteId, vodId, base)
          for (const v of rows || []) {
            add(v.pic)
            if (out.length >= 4) break
          }
        }
      } catch {
        /* ignore */
      }
    }
    if (!out.length && base) {
      try {
        const search = window.api.quickSearch ?? window.api.search
        const bundles = await search(base)
        for (const b of bundles || []) {
          add((b as { pic?: string }).pic)
          for (const it of b.items || []) {
            add(it.pic)
            if (out.length >= 4) break
          }
          if (out.length >= 4) break
        }
      } catch {
        /* ignore */
      }
    }
    return out.slice(0, 4)
  }

  async function failCurrent(): Promise<void> {
    if (!currentUrl) {
      setBad(true)
      return
    }
    if (isHttp(currentUrl) && !nativeTried.current.has(currentUrl)) {
      nativeTried.current.add(currentUrl)
      try {
        const blob = await nativeImage(currentUrl)
        if (!alive.current) return
        if (blob) {
          resolvedCache.set(cacheKey, currentUrl)
          setBlobSrc(blob)
          setBad(false)
          return
        }
      } catch {
        /* ignore */
      }
      if (!alive.current) return
    }
    if (idx + 1 < urls.length) {
      setIdx(idx + 1)
      setBlobSrc('')
      return
    }
    if (!altsAsked.current) {
      altsAsked.current = true
      const alts = await loadAltPics()
      if (!alive.current) return
      if (alts.length) {
        setUrls((prev) => [...prev, ...alts])
        setIdx(urls.length)
        setBlobSrc('')
        setBad(false)
        return
      }
    }
    setBad(true)
  }

  useEffect(() => {
    if (!currentUrl || blobSrc || bad) return
    const t = window.setTimeout(() => {
      void failCurrent()
    }, 6000)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUrl, blobSrc, bad])

  if (bad || (!blobSrc && !currentUrl)) {
    return <span className={fallbackClass}>{(fallbackText ?? name).slice(0, 2)}</span>
  }
  const shown = blobSrc || currentUrl
  return (
    <img
      className={className}
      src={shown}
      alt={alt}
      loading={loading}
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={() => {
        if (isHttp(currentUrl)) resolvedCache.set(cacheKey, currentUrl)
      }}
      onError={() => {
        if (blobSrc) {
          setBlobSrc('')
          void (async () => {
            if (idx + 1 < urls.length) {
              setIdx(idx + 1)
              return
            }
            if (!altsAsked.current) {
              altsAsked.current = true
              const alts = await loadAltPics()
              if (!alive.current) return
              if (alts.length) {
                setUrls((prev) => [...prev, ...alts])
                setIdx(urls.length)
                return
              }
            }
            setBad(true)
          })()
          return
        }
        void failCurrent()
      }}
    />
  )
}
