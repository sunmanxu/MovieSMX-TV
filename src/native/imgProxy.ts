import { danmakuBase } from './danmaku'

/**
 * 封面中转（TV 版专用）。
 *
 * 电视盒子上直连采集站图床会卡死（本机电视实测：ping 通、443 握手挂住，WebView 和原生
 * OkHttp 都超时），而家里 PC 能取到。所以 PC 上跑 `tools/imgproxy/proxy.py`（默认 9323），
 * 渲染层把封面地址换成 http://<PC>:9323/?u=<原图>。
 *
 * 没配置时按弹幕服务的地址推断同一台 PC，零配置；填空串＝关闭中转（走直连）。
 */
const KEY = 'smx.img.proxy'
const FALLBACK = 'http://192.168.31.144:9323'
const PORT = 9323

function fromDanmaku(): string {
  try {
    const u = new URL(danmakuBase())
    const host = u.hostname
    // 127.0.0.1 / localhost 指的是电视自己，不是 PC，别拿来当中转地址
    if (host && !/^(127\.|localhost$|::1$)/i.test(host)) return `http://${host}:${PORT}`
  } catch {
    /* 地址不合法就用兜底 */
  }
  return FALLBACK
}

/** 当前生效的中转地址；空串表示不走中转 */
export function imgProxyBase(): string {
  try {
    const v = localStorage.getItem(KEY)
    if (v !== null) return v.trim().replace(/\/+$/, '')
  } catch {
    /* localStorage 不可用按默认 */
  }
  return fromDanmaku()
}

export function setImgProxyBase(v: string): void {
  try {
    const clean = v.trim().replace(/\/+$/, '')
    if (clean) localStorage.setItem(KEY, clean)
    else localStorage.setItem(KEY, '')
  } catch {
    /* 存不进去就这次生效 */
  }
}

/** 把原图地址换成中转地址；不该转的返回空串，调用方自己回落直连 */
export function viaImgProxy(url: string): string {
  if (!/^https?:\/\//i.test(url)) return ''
  const base = imgProxyBase()
  if (!base) return ''
  if (url.startsWith(base)) return ''
  const sep = base.includes('?') ? '&' : '?'
  return `${base}${sep}u=${encodeURIComponent(url)}`
}
