import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { imgUrl } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { altPics } from '@/lib/picFix'
import { SLIM } from '@/lib/slim'
import { forgetNativeFail, hostBlocked, nativeImage, nativeImgMode, noteImgFail, setNativeImgMode } from '@native/imgCache'
import { touchRating, useStore } from '@/store'

interface Props {
  src?: string
  name: string
  /** 有年份时匹配更准（同名不同年的片很多） */
  year?: string
  /** 别名：英文原名藏在里面，烂番茄靠它搜 */
  sub?: string
  /** 补图要用的定位（同一部片别的站通常还有图） */
  siteId?: string
  vodId?: string
  className?: string
  /** 关掉就不显示豆瓣/烂番茄角标（播放页里的小图不需要） */
  noBadge?: boolean
}

const isHttp = (u: string): boolean => /^https?:\/\//i.test(u)

/** 片名 → 色相：同一部片每次开机都是同一个颜色，整屏占位才不会一片死灰 */
function hueOf(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 360
  return h
}

/**
 * 海报：图挂了就退化成首字占位，不留一片空白。
 *
 * 这里不用原生 loading="lazy"（它只在快进屏幕时才开始下载，一滚就得等），
 * 改成自己提前 1000px 预取封面 + 评分：滚动到的时候图已经在磁盘缓存里了。
 *
 * 取图是一条链：本地缓存 → 原图直连 → 同片别站的海报 → 首字占位。
 * 加中间那两级是因为主进程偶尔拿不到某张图（图床针对 UA/超时），
 * 而渲染进程直连往往能拿到；实在不行还有别的站的图。
 */
export function Poster({ src, name, year, sub, siteId, vodId, className, noBadge }: Props): JSX.Element {
  const [broken, setBroken] = useState(false)
  const [near, setNear] = useState(false)
  const [loaded, setLoaded] = useState(false)
  /** 同片别站的海报，原图彻底废了才用 */
  const [alts, setAlts] = useState<string[]>([])
  /** 当前试到链路第几级 */
  const [idx, setIdx] = useState(0)
  /** 第几次原地重试：只是给 URL 换个小尾巴，绕开浏览器对 404 的临时缓存 */
  const [retry, setRetry] = useState(0)
  const retryRef = useRef(0)
  const askedAlt = useRef(false)
  /** 原生通道取回来的 blob 地址：WebView 直连失败后用它顶上 */
  const [blobSrc, setBlobSrc] = useState('')
  const nativeTried = useRef(false)
  /** 全局模式：一旦某张图直连失败，后面整屏都改走原生通道，不再一张张等超时 */
  const [nativeOn, setNativeOn] = useState(nativeImgMode())
  const box = useRef<HTMLDivElement>(null)
  const key = year !== undefined ? metaKeyOf(name, year) : ''
  const rating = useStore((s) => (key ? s.ratings[key] : undefined))

  useEffect(() => {
    const el = box.current
    if (!el || near) return
    // 老环境没有 IntersectionObserver 就直接加载，不至于白屏
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true)
          io.disconnect()
        }
      },
      { rootMargin: '600px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [near])

  // 滚进预取范围再去问评分，别一上来就把几百个片名砸给豆瓣
  useEffect(() => {
    if (!SLIM.douban) return
    if (!near || noBadge) return
    void touchRating(name, year ?? '', sub ?? '')
  }, [near, noBadge, name, year, sub])

  // 链路：缓存版原图 → 直连原图 → 别站海报（走缓存）
  // 已经判死不通的图床不再往链上塞，否则每张图都要等一轮 WebView 超时
  const chain: string[] = []
  if (src) {
    const direct = imgUrl(src)
    if (direct) chain.push(direct)
    if (isHttp(src) && direct !== src && !hostBlocked(src)) chain.push(src)
  }
  for (const a of alts) chain.push(imgUrl(a))
  const finalSrc = chain[idx] ?? ''

  /** 全链都走不通：最后试一次原生通道取图；连它也失败才认输给首字占位 */
  const giveUp = useCallback((): void => {
    if (!nativeTried.current && src && isHttp(src)) {
      nativeTried.current = true
      void nativeImage(src).then((u) => {
        if (u) {
          setBlobSrc(u)
          setBroken(false)
          // 这张能救活，说明这台设备的 WebView 走不通图床，整屏都切原生
          setNativeImgMode(true)
          setNativeOn(true)
        } else {
          setBroken(true)
        }
      })
      return
    }
    setBroken(true)
  }, [src])

  /** 往下退一级：链走完了再去捞别站海报，最后才认输显示首字 */
  const stepDown = useCallback((): void => {
    setLoaded(false)
    retryRef.current = 0
    if (idx + 1 < chain.length) {
      setIdx(idx + 1)
      return
    }
    if (!askedAlt.current && siteId && vodId) {
      askedAlt.current = true
      void altPics(name, siteId, vodId).then((list) => {
        if (list.length) setAlts(list)
        else giveUp()
      })
      return
    }
    giveUp()
  }, [idx, chain.length, name, siteId, vodId, giveUp])

  // 已经切到原生模式：滚进视野就直接走原生通道，不再先等 WebView 失败一轮
  useEffect(() => {
    if (!near || !nativeOn || blobSrc || !src || !isHttp(src)) return
    let alive = true
    void nativeImage(src).then((u) => {
      if (!alive) return
      if (u) {
        setBlobSrc(u)
        setBroken(false)
      }
    })
    return () => {
      alive = false
    }
  }, [near, nativeOn, src, blobSrc])

  /**
   * 图挂了先原地重试两次再说。
   * 主进程那边封面是「同一张图只下一次」，切分类那一瞬间一批图同时进场时偶尔会超时，
   * 几秒后重试基本就出来了——直接判死反而会让整屏封面缺一块。
   */
  const retryLater = (): boolean => {
    const n = retryRef.current
    if (n >= 1) return false
    retryRef.current = n + 1
    setLoaded(false)
    window.setTimeout(() => setRetry((v) => v + 1), 1200)
    return true
  }

  // 图床整条链路都不通（host 已判死）：不再干等，直接去试别站海报，再不行画本地海报
  const kickEmpty = useRef(false)
  useEffect(() => {
    if (!near || !src || chain.length > 0 || kickEmpty.current) return
    kickEmpty.current = true
    stepDown()
  }, [near, src, chain.length, stepDown])

  // 地址有时候既不 load 也不 error（图床把请求挂住），光靠 onError 会留一块空白。
  // 给 8 秒再不出图就先原地重试，重试用完才往下退一级。
  useEffect(() => {
    if (!near || loaded || broken || blobSrc || !finalSrc) return
    const t = window.setTimeout(() => {
      if (!retryLater()) stepDown()
    }, 8000)
    return () => window.clearTimeout(t)
  }, [near, loaded, broken, blobSrc, finalSrc, retry, stepDown])

  /**
   * 认输之后别钉死。开机那一瞬间几百张图一起进场，图床稍微慢半拍就会有一批判死，
   * 而漫威 / DC 现在两块常驻不卸载，判死的卡再也不会重新挂载——就永久钉在首字占位上。
   * 所以全链失败后再给三轮机会：20 秒冷却一次，窗口重新可见也立刻试一次。
   */
  const heals = useRef(0)
  useEffect(() => {
    if (!broken || heals.current >= 3) return
    const revive = (): void => {
      if (heals.current >= 3) return
      heals.current += 1
      askedAlt.current = false
      retryRef.current = 0
      nativeTried.current = false
      if (src) forgetNativeFail(src)
      setBlobSrc('')
      setAlts([])
      setIdx(0)
      setRetry(0)
      setBroken(false)
    }
    const t = window.setTimeout(revive, 20_000)
    const onShow = (): void => {
      if (document.visibilityState === 'visible') revive()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => {
      window.clearTimeout(t)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [broken])

  const show = !broken && Boolean(blobSrc || finalSrc)
  // 重试时给 URL 挂个小尾巴：换一次浏览器缓存键，免得又拿到刚才那个 404
  const imgSrc = retry > 0 ? `${finalSrc}${finalSrc.includes('?') ? '&' : '?'}rt=${retry}` : finalSrc
  /** 原生通道取回的 blob 优先，WebView 直连地址兜底 */
  const shownSrc = blobSrc || imgSrc
  return (
    <div className={`poster${className ? ` ${className}` : ''}`} ref={box}>
      {/* 占位常驻在最底层：图没到位时它顶着，图淡入后自然盖住 */}
      <span className="poster-ph" style={{ ['--ph-h']: `${hueOf(name)}` } as CSSProperties}>
        {name.slice(0, 1)}
      </span>
      {show && near ? (
        <img
          key={blobSrc || retry}
          className={loaded ? 'in' : ''}
          src={shownSrc}
          alt={name}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => {
            retryRef.current = 0
            setLoaded(true)
          }}
          onError={() => {
            // 已经在画原生取回的 blob：这时报错说明 blob 本身废了，直接认输，别重试
            if (blobSrc) {
              setBroken(true)
              return
            }
            // 已切到原生模式：直连失败是预期内的，等原生那边结果，不做原地重试
            if (nativeOn) {
              giveUp()
              return
            }
            // 这个图床短时间内连着挂两次：判定这台电视到不了它，直接画本地海报
            if (src && isHttp(src) && noteImgFail(src)) {
              setBroken(true)
              return
            }
            if (!retryLater()) stepDown()
          }}
        />
      ) : null}
      {!noBadge && SLIM.douban && rating?.douban ? (
        <span className="badge-douban" title={`豆瓣 ${rating.douban} 分`}>
          <span className="bd-num">{rating.douban.toFixed(1)}</span>
          <span className="bd-tag">豆瓣</span>
        </span>
      ) : null}
      {!noBadge && SLIM.douban && rating?.tomato ? (
        <span className="badge-tomato" title={`烂番茄新鲜度 ${rating.tomato}%`}>
          🍅 {rating.tomato}%
        </span>
      ) : null}
    </div>
  )
}
