/**
 * 封面中转（TV 版专用，可选，默认关）。
 *
 * 电视版的目标是「自己就能跑」：封面直连，取不到就本地画一张，不指望任何外部机器。
 * 所以这里默认不指向任何地址——以前的版本默认推家里 PC 的 9323，PC 一关机，
 * 每张封面都先往一个连不通的地址上撞一轮，白等好几秒。现在默认空＝直连。
 *
 * 只有用户在设置里手动填了地址（比如家里有台常开的机器跑 tools/imgproxy/proxy.py），
 * 才会把 `<base>?u=<原图>` 顶上。
 */
const KEY = 'smx.img.proxy'

/** 当前生效的中转地址；空串表示不走中转（默认） */
export function imgProxyBase(): string {
  try {
    return (localStorage.getItem(KEY) ?? '').trim().replace(/\/+$/, '')
  } catch {
    return ''
  }
}

export function setImgProxyBase(v: string): void {
  try {
    localStorage.setItem(KEY, v.trim().replace(/\/+$/, ''))
  } catch {
    /* 存不进去就这次生效 */
  }
}

/** 把原图地址换成中转地址；不该转的返回空串，调用方自己直连 */
export function viaImgProxy(url: string): string {
  if (!/^https?:\/\//i.test(url)) return ''
  const base = imgProxyBase()
  if (!base) return ''
  if (url.startsWith(base)) return ''
  const sep = base.includes('?') ? '&' : '?'
  return `${base}${sep}u=${encodeURIComponent(url)}`
}
