import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import type { LiveChannel } from '@shared/types'
import { Icon } from '@/components/Icon'
import { makeNativeLoader } from '@/lib/hlsLoader'
import { focusFirstTv } from './tvFocus'

interface LiveState {
  channel?: LiveChannel
  channels?: LiveChannel[]
  group?: string
}

function queryChannel(): LiveChannel {
  const p = new URLSearchParams(window.location.hash.split('?')[1] || '')
  return { name: p.get('name') || '直播', url: p.get('url') || '' }
}

export function TvLivePlayer(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const state = (location.state || {}) as LiveState
  const channels = state.channels?.length ? state.channels : []
  const initial = state.channel || queryChannel()
  const [current, setCurrent] = useState<LiveChannel>(initial)
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading')
  const [error, setError] = useState('')
  const [hud, setHud] = useState('')
  const [reloadTick, setReloadTick] = useState(0)
  const [chromeShown, setChromeShown] = useState(true)
  const stageRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<Artplayer | null>(null)
  const hudTimer = useRef(0)
  const chromeTimer = useRef(0)
  const brightnessRef = useRef(1)

  const flash = (text: string): void => {
    setHud(text)
    window.clearTimeout(hudTimer.current)
    hudTimer.current = window.setTimeout(() => setHud(''), 1800)
  }

  const bumpChrome = (): void => {
    setChromeShown(true)
    window.clearTimeout(chromeTimer.current)
    chromeTimer.current = window.setTimeout(() => setChromeShown(false), 3200)
  }

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem('smx.brightness'))
      if (Number.isFinite(saved) && saved >= 0.05 && saved <= 1) brightnessRef.current = saved
    } catch {
      /* ignore */
    }
    try {
      const hasNative = typeof window.api.media?.getScreenBrightness === 'function'
      if (hasNative) {
        void window.api.media
          .getScreenBrightness?.()
          .then((n) => {
            if (typeof n === 'number' && Number.isFinite(n) && n > 0) {
              brightnessRef.current = Math.min(1, Math.max(0.05, n))
            }
          })
          .catch(() => undefined)
      }
    } catch {
      /* ignore */
    }
    bumpChrome()
    return () => {
      window.clearTimeout(chromeTimer.current)
      window.clearTimeout(hudTimer.current)
      try {
        void window.api.media?.resetScreenBrightness?.()
      } catch {
        /* ignore */
      }
    }
  }, [])

  useEffect(() => {
    if (status === 'ok') bumpChrome()
    else setChromeShown(true)
  }, [status, current.url])

  const adjustBrightness = (delta: number): void => {
    const next = Math.round(Math.min(1, Math.max(0.05, brightnessRef.current + delta)) * 100) / 100
    brightnessRef.current = next
    let native = false
    try {
      native = typeof window.api.media?.setScreenBrightness === 'function'
    } catch {
      native = false
    }
    if (native) {
      try {
        void window.api.media.setScreenBrightness?.(next)
      } catch {
        /* ignore */
      }
    }
    const video = stageRef.current?.querySelector<HTMLVideoElement>('video')
    if (video) {
      if (native) video.style.filter = ''
      else video.style.filter = `brightness(${(0.35 + next * 0.65).toFixed(3)})`
    }
    try {
      localStorage.setItem('smx.brightness', String(next))
    } catch {
      /* ignore */
    }
    flash(`屏幕亮度 ${Math.round(next * 100)}%`)
  }

  useEffect(() => {
    if (!current.url) {
      setStatus('error')
      setError('没有拿到直播地址')
      return
    }
    const stage = stageRef.current
    if (!stage) return
    let dead = false
    setStatus('loading')
    setError('')
    const isHls = !/\.(mp4|flv|mkv|webm|mov)(\?|$)/i.test(current.url)
    const timer = window.setTimeout(() => {
      if (!dead) {
        setStatus('error')
        setError('直播源响应超时，可能已失效')
      }
    }, 35000)

    const art = new Artplayer({
      container: stage,
      url: current.url,
      ...(isHls
        ? {
            type: 'm3u8' as const,
            customType: {
              m3u8: (video: HTMLVideoElement, url: string, instance: Artplayer): void => {
                if (!Hls.isSupported()) {
                  video.src = url
                  return
                }
                try {
                  // 原生加载器是整段缓冲完才回调，hls.js 的默认「首字节 10 秒」会把慢速源误判超时
                  const hls = new Hls({
                    loader: makeNativeLoader(),
                    maxBufferLength: 20,
                    manifestLoadPolicy: {
                      default: {
                        maxTimeToFirstByteMs: 20000,
                        maxLoadTimeMs: 30000,
                        timeoutRetry: { maxNumRetry: 3, retryDelayMs: 0, maxRetryDelayMs: 0 },
                        errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 }
                      }
                    },
                    playlistLoadPolicy: {
                      default: {
                        maxTimeToFirstByteMs: 20000,
                        maxLoadTimeMs: 30000,
                        timeoutRetry: { maxNumRetry: 3, retryDelayMs: 0, maxRetryDelayMs: 0 },
                        errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 }
                      }
                    },
                    fragLoadPolicy: {
                      default: {
                        maxTimeToFirstByteMs: 30000,
                        maxLoadTimeMs: 60000,
                        timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 },
                        errorRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 }
                      }
                    }
                  })
                  hls.on(Hls.Events.MANIFEST_PARSED, () => {
                    void video.play().catch(() => undefined)
                  })
                  hls.on(Hls.Events.ERROR, (_e, data) => {
                    if (!data.fatal || dead) return
                    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                      hls.recoverMediaError()
                      return
                    }
                    setStatus('error')
                    setError(data.type === Hls.ErrorTypes.NETWORK_ERROR ? '直播源连接失败，可能已失效' : '播放器初始化失败')
                    try {
                      hls.destroy()
                    } catch {
                      /* ignore */
                    }
                  })
                  hls.loadSource(url)
                  hls.attachMedia(video)
                  instance.on('destroy', () => hls.destroy())
                } catch (err) {
                  if (!dead) {
                    setStatus('error')
                    setError('播放器初始化失败：' + String((err as Error)?.message ?? err))
                  }
                }
              }
            }
          }
        : {}),
      autoplay: true,
      fullscreen: true,
      fullscreenWeb: true,
      setting: true,
      hotkey: true,
      playbackRate: false,
      theme: '#3b82f6',
      lang: 'zh-CN'
    })
    artRef.current = art
    const video = (art as unknown as { video?: HTMLVideoElement }).video
    const onPlaying = (): void => {
      if (dead) return
      window.clearTimeout(timer)
      setStatus('ok')
      setError('')
    }
    const onError = (): void => {
      if (dead) return
      window.clearTimeout(timer)
      setStatus('error')
      setError('直播源播放失败，可能已失效')
    }
    video?.addEventListener('playing', onPlaying)
    // HLS 的起播失败由 hls.js 的 fatal 事件负责；video 在 MSE 挂载前可能先抛一次 error，
    // 监听它会误显示“直播源播放失败”，其实几百毫秒后就正常出画了
    if (!isHls) video?.addEventListener('error', onError)
    return () => {
      dead = true
      window.clearTimeout(timer)
      video?.removeEventListener('playing', onPlaying)
      if (!isHls) video?.removeEventListener('error', onError)
      video?.removeEventListener('error', onError)
      try {
        art.destroy(false)
      } catch {
        /* ignore */
      }
      artRef.current = null
    }
  }, [current.url, reloadTick])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return
      if (e.key === 'Enter') {
        e.preventDefault()
        bumpChrome()
        if (status === 'error') {
          setReloadTick((n) => n + 1)
          return
        }
      } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        bumpChrome()
      }
      const art = artRef.current
      if (!art) return
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        adjustBrightness(e.key === 'ArrowUp' ? 0.05 : -0.05)
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        if (!channels.length) return
        const idx = channels.findIndex((c) => c.url === current.url && c.name === current.name)
        const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : -1) + channels.length) % channels.length
        const next = channels[nextIdx]
        if (next) {
          try {
            sessionStorage.setItem('mx.tv.liveReturnChannel', next.name)
          } catch {
            /* ignore */
          }
          setCurrent(next)
          flash(`切换频道：${next.name}`)
        }
      } else if (e.key === 'Enter') {
        art.toggle()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels, current, status])

  const goBack = (): void => {
    const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
    if (idx > 0) navigate(-1)
    else navigate('/live', { replace: true })
  }

  useEffect(() => {
    if (status === 'error') focusFirstTv()
  }, [status])

  return (
    <div className="tv-live-player">
      <div className="tv-live-stage" ref={stageRef} />
      <div className={`tv-live-top${status === 'ok' && !chromeShown ? ' hidden' : ''}`}>
        <button type="button" className="tv-live-back" onClick={goBack} aria-label="返回直播列表">
          <Icon name="chevron-left" size={26} />
        </button>
        <div className="tv-live-title">
          <b>{current.name}</b>
          {state.group ? <span>{state.group}</span> : null}
        </div>
        <div className="tv-live-tip">
          {channels.length > 1 ? '左右键换台 · 上下键亮度 · OK 暂停' : '上下键亮度 · OK 暂停'}
        </div>
      </div>
      {status === 'loading' ? (
        <div className="tv-live-status">
          <span className="spin" />
          <span>正在连接直播源…</span>
        </div>
      ) : null}
      {status === 'error' ? (
        <div className="tv-live-status error">
          <span>{error || '直播播放失败'}</span>
          <button
            type="button"
            className="tv-btn small"
            data-tv-focus
            data-tv-default="1"
            onClick={() => setReloadTick((n) => n + 1)}
          >
            重试
          </button>
        </div>
      ) : null}
      {hud ? <div className="tv-player-hud">{hud}</div> : null}
    </div>
  )
}