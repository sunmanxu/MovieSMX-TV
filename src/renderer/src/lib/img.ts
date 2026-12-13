/**
 * 所有远程封面在桌面版都绕一层 smximg:// —— 主进程把图落到 data\covers，
 * 命中就直接读本地文件，重启后封面秒出。
 *
 * 安卓端没有这个协议：电视版直连图床会被卡死，所以封面走家里 PC 的封面中转
 * （`src/native/imgProxy.ts`，PC 上跑 tools/imgproxy/proxy.py）；中转不可用时
 * Poster 的下一级回落到直连原图。平板 / 手机端没配中转，行为不变。
 */
import { viaImgProxy } from '@native/imgProxy'

const IS_ANDROID_APP = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

export function imgUrl(src?: string, referer?: string): string {
  if (!src) return ''
  if (!/^https?:\/\//i.test(src)) return src
  if (IS_ANDROID_APP) return viaImgProxy(src) || src
  const r = referer ? `&r=${encodeURIComponent(referer)}` : ''
  return `smximg://get/?u=${encodeURIComponent(src)}${r}`
}

/** CSS background-image 用，自带 url("...") */
export function imgCss(src?: string, referer?: string): string {
  const u = imgUrl(src, referer)
  return u ? `url("${u.replace(/"/g, '%22')}")` : 'none'
}
