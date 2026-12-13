/**
 * 所有远程封面在桌面版绕一层 smximg://——主进程把图落到 data\covers，
 * 命中就直接读本地文件，重启后封面秒出。
 *
 * 电视版（安卓）：封面直连图床，没有中转也能自己跑；只有用户手动填了中转才走中转。
 * 另外某些图床在电视这条宽带上被按域名掐断（RST，WebView 和原生通道一样不通），
 * 这种 host 判死之后直接返回空串，让 Poster 立刻画本地方块海报，不干等超时。
 */
import { hostBlocked } from '@native/imgCache'
import { viaImgProxy } from '@native/imgProxy'

const IS_ANDROID_APP = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

export function imgUrl(src?: string, referer?: string): string {
  if (!src) return ''
  if (!/^https?:\/\//i.test(src)) return src
  if (IS_ANDROID_APP) {
    if (hostBlocked(src)) return ''
    return viaImgProxy(src) || src
  }
  const r = referer ? `&r=${encodeURIComponent(referer)}` : ''
  return `smximg://get/?u=${encodeURIComponent(src)}${r}`
}

/** CSS background-image 用，自带 url("...") */
export function imgCss(src?: string, referer?: string): string {
  const u = imgUrl(src, referer)
  return u ? `url("${u.replace(/"/g, '%22')}")` : 'none'
}
