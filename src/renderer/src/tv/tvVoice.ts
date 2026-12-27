import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

interface TvVoiceResult {
  ok: boolean
  text?: string
  error?: string
  cancelled?: boolean
}

interface TvVoiceLevelEvent {
  level: number
  rms?: number
}

interface TvVoicePlugin {
  listen: () => Promise<TvVoiceResult>
  cancel: () => Promise<void>
  addListener: (eventName: 'level', listenerFunc: (event: TvVoiceLevelEvent) => void) => Promise<PluginListenerHandle>
}

const NativeTvVoice = registerPlugin<TvVoicePlugin>('TvVoice')

export interface TvVoiceListenOptions {
  onLevel?: (level: number) => void
}

function clampLevel(v: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0))
}

/** 主动取消正在进行的语音输入（返回键 / 取消按钮） */
export async function cancelTvVoice(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await NativeTvVoice.cancel()
  } catch {
    /* 没有进行中的监听时忽略 */
  }
}

/** TV 搜索页语音输入：原生走应用内 SpeechRecognizer 并实时回传音量，浏览器环境退回 Web Speech API */
export async function listenTvVoice(options?: TvVoiceListenOptions): Promise<TvVoiceResult> {
  if (Capacitor.isNativePlatform()) {
    let handle: PluginListenerHandle | null = null
    try {
      if (options?.onLevel) {
        try {
          handle = await NativeTvVoice.addListener('level', (ev) => {
            options.onLevel?.(clampLevel(ev?.level ?? 0))
          })
        } catch {
          /* 没有音量事件时前端仍显示静态声波 */
        }
      }
      return await NativeTvVoice.listen()
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '语音输入不可用' }
    } finally {
      try {
        await handle?.remove()
      } catch {
        /* ignore */
      }
    }
  }
  const SR =
    (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any })
      .SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition
  if (!SR) return { ok: false, error: '当前环境不支持语音输入' }
  return new Promise((resolve) => {
    let timer: number | undefined
    if (options?.onLevel) {
      const started = performance.now()
      timer = window.setInterval(() => {
        const t = (performance.now() - started) / 1000
        options.onLevel?.(clampLevel(0.28 + Math.sin(t * 5.2) * 0.16 + Math.sin(t * 11.7) * 0.07))
      }, 70)
    }
    const finish = (r: TvVoiceResult): void => {
      if (timer) window.clearInterval(timer)
      resolve(r)
    }
    try {
      const rec = new SR()
      rec.lang = 'zh-CN'
      rec.interimResults = false
      rec.maxAlternatives = 1
      rec.onresult = (e: { results?: ArrayLike<ArrayLike<{ transcript?: string }>> }): void => {
        const text = String(e.results?.[0]?.[0]?.transcript ?? '').trim()
        finish(text ? { ok: true, text } : { ok: false, error: '没有听清，请再试一次' })
      }
      rec.onerror = (): void => finish({ ok: false, error: '语音识别失败，请再试一次' })
      rec.onend = (): void => finish({ ok: false, error: '没有听清，请再试一次' })
      rec.start()
    } catch (err) {
      finish({ ok: false, error: err instanceof Error ? err.message : '语音输入不可用' })
    }
  })
}