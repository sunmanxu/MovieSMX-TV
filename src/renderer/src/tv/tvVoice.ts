import { Capacitor, registerPlugin } from '@capacitor/core'

interface TvVoiceResult {
  ok: boolean
  text?: string
  error?: string
}

interface TvVoicePlugin {
  listen: () => Promise<TvVoiceResult>
}

const NativeTvVoice = registerPlugin<TvVoicePlugin>('TvVoice')

/** TV 搜索页语音输入：原生走系统语音识别界面，浏览器环境退回 Web Speech API */
export async function listenTvVoice(): Promise<TvVoiceResult> {
  if (Capacitor.isNativePlatform()) {
    try {
      return await NativeTvVoice.listen()
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '语音输入不可用' }
    }
  }
  const SR =
    (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any })
      .SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition
  if (!SR) return { ok: false, error: '当前环境不支持语音输入' }
  return new Promise((resolve) => {
    try {
      const rec = new SR()
      rec.lang = 'zh-CN'
      rec.interimResults = false
      rec.maxAlternatives = 1
      rec.onresult = (e: { results?: ArrayLike<ArrayLike<{ transcript?: string }>> }): void => {
        const text = String(e.results?.[0]?.[0]?.transcript ?? '').trim()
        resolve(text ? { ok: true, text } : { ok: false, error: '没有听清，请再试一次' })
      }
      rec.onerror = (): void => resolve({ ok: false, error: '语音识别失败，请再试一次' })
      rec.onend = (): void => resolve({ ok: false, error: '没有听清，请再试一次' })
      rec.start()
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : '语音输入不可用' })
    }
  })
}