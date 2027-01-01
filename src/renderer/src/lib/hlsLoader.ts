import Hls from 'hls.js'
import { Capacitor } from '@capacitor/core'
import { httpBufferInfo } from '@native/http'

/**
 * hls.js 的默认加载器走 XHR，受 WebView 的 CORS 和防盗链限制。
 * 平板端把它换成 CapacitorHttp（原生 OkHttp）：
 * m3u8、key、ts/mp4 切片全部由原生层取回来，再喂给 hls.js 解析。
 *
 * 注意：hls.js 的 xhrSetup 只对自带 XHR 加载器生效，所以 Referer 必须由这里显式补上。
 */

const isNative = Capacitor.isNativePlatform()

type LoaderContextLike = {
  url: string
  headers?: Record<string, string>
  /** hls.js 用它区分 playlist（文本）和切片（二进制） */
  responseType?: string
}

type LoaderCallbacksLike = {
  onSuccess: (
    response: { url: string; data: ArrayBuffer | string },
    stats: unknown,
    context: unknown
  ) => void
  onError: (error: unknown, context: unknown, networkDetails: unknown, stats: unknown) => void
}

/**
 * hls.js 的 LoadStats 里我们要写的那几个字段。
 * 关键点：hls.js 把 frag.stats 直接指向 loader.stats（也就是这个对象的 this.stats），
 * 不写这里，它的带宽估计就永远停在默认值，既不会降档也不会升档。
 */
type LoaderStatsLike = {
  aborted: boolean
  loaded: number
  total: number
  retry: number
  bwEstimate: number
  chunkCount: number
  loading: { start: number; first: number; end: number }
  parsing: { start: number; end: number }
  buffering: { start: number; first: number; end: number }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const BaseLoader = (Hls.DefaultConfig?.loader ?? class {}) as unknown as new (...args: any[]) => any

function createLoader(
  referer?: string,
  extraHeaders?: Record<string, string>,
  /** 请求期间定时回调：告诉播放器「还在加载」（起播快速换源靠它区分慢源和死源） */
  onActivity?: () => void
): unknown {
  return class NativeHttpLoader extends BaseLoader {
    load(context: LoaderContextLike, config: unknown, callbacks: LoaderCallbacksLike): void {
      const headers: Record<string, string> = {}
      if (context.headers && typeof context.headers === 'object') {
        for (const [k, v] of Object.entries(context.headers)) headers[k] = String(v)
      }
      if (referer) headers.Referer = referer
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) headers[k] = v
      }
      const timeout = (config as { timeout?: number })?.timeout ?? 30000
      const stats = (this as unknown as { stats: LoaderStatsLike | null }).stats
      const startedAt = performance.now()
      if (stats) {
        stats.aborted = false
        stats.loaded = 0
        stats.total = 0
        stats.loading.start = startedAt
        stats.loading.first = 0
        stats.loading.end = 0
      }

      // 原生层整包返回、中途没有字节进度可报：请求还在飞的时候每秒报一次「仍在加载」，
      // 让上层知道播放器最近 3 秒还有加载动静，不会把慢源当成死源切走
      let beat = 0
      const stopBeat = (): void => {
        if (beat) {
          window.clearInterval(beat)
          beat = 0
        }
      }
      if (onActivity) {
        onActivity()
        beat = window.setInterval(onActivity, 1000)
      }

      httpBufferInfo(context.url, { headers, timeout })
        .then(({ data: buf, url: finalUrl }) => {
          stopBeat()
          const endedAt = performance.now()
          const bytes = buf.byteLength
          const elapsedMs = Math.max(1, endedAt - startedAt)
          // 原生层是整包取回，没有中途进度：结束时间即拿到首字节的时间。
          // 这样 hls.js 算带宽时用的就是「真实耗时 + 真实字节数」，不再把每个切片都当成无限带宽。
          const cur = (this as unknown as { stats: LoaderStatsLike | null }).stats
          if (cur) {
            cur.aborted = false
            cur.loaded = bytes
            cur.total = bytes
            cur.chunkCount = 1
            cur.bwEstimate = (bytes * 8) / (elapsedMs / 1000)
            cur.loading.start = startedAt
            cur.loading.first = startedAt
            cur.loading.end = endedAt
            cur.parsing.start = endedAt
            cur.parsing.end = endedAt
            cur.buffering.start = endedAt
            cur.buffering.first = endedAt
            cur.buffering.end = endedAt
          }
          // m3u8 / key 这类请求 hls.js 要字符串，切片才要 ArrayBuffer
          const wantsBinary = context.responseType === 'arraybuffer'
          const data = wantsBinary ? buf : new TextDecoder('utf-8').decode(buf)
          callbacks.onSuccess(
            { url: finalUrl || context.url, data },
            cur ?? {
              aborted: false,
              loaded: bytes,
              total: bytes,
              retry: 0,
              chunkCount: 1,
              bwEstimate: (bytes * 8) / (elapsedMs / 1000),
              loading: { start: startedAt, first: startedAt, end: endedAt },
              parsing: { start: endedAt, end: endedAt },
              buffering: { start: endedAt, first: endedAt, end: endedAt }
            },
            context
          )
        })
        .catch((err) => {
          stopBeat()
          console.error('[hlsLoader] 请求失败', context.url, err)
          const cur = (this as unknown as { stats: LoaderStatsLike | null }).stats
          if (cur) {
            cur.loading.end = performance.now()
          }
          callbacks.onError(
            { code: 0, text: String((err as Error)?.message ?? err) },
            context,
            null,
            cur
          )
        })
    }
  }
}

/** 只有在安卓 App 里才替换；桌面/浏览器返回 undefined，用 hls.js 默认加载器 */
export function makeNativeLoader(
  referer?: string,
  extraHeaders?: Record<string, string>,
  onActivity?: () => void
): typeof Hls.DefaultConfig.loader | undefined {
  if (!isNative) return undefined
  return createLoader(referer, extraHeaders, onActivity) as unknown as typeof Hls.DefaultConfig.loader
}
