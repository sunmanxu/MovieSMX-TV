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
  const stageRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<Artplayer | null>(null)
  const hudTimer = useRef(0)

  const flash = (text: string): void => {
    setHud(text)
    window.clearTimeout(hudTimer.current)
    hudTimer.current = window.setTimeout(() => setHud(''), 1800)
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
    }, 20000)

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
                  const hls = new Hls({
                    loader: makeNativeLoader(),
                    maxBufferLength: 20,
                    manifestLoadingTimeOut: 10000,
                    manifestLoadingMaxRetry: 2,
                    fragLoadingTimeOut: 15000,
                    fragLoadingMaxRetry: 3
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
    video?.addEventListener('error', onError)
    return () => {
      dead = true
      window.clearTimeout(timer)
      video?.removeEventListener('playing', onPlaying)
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
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'MediaPlayPause') {
        e.preventDefault()
        if (status === 'error') {
          setReloadTick((n) => n + 1)
          return
        }
      }
      const art = artRef.current
      if (!art) return
      const video = (art as unknown as { video?: HTMLVideoElement }).video
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (!channels.length) return
        e.preventDefault()
        const idx = channels.findIndex((c) => c.url === current.url && c.name === current.name)
        const nextIdx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + channels.length) % channels.length
        const next = channels[nextIdx]
        if (next) {
          setCurrent(next)
          flash(`切换频道：${next.name}`)
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const v = Math.min(1, Math.max(0, (video?.volume ?? 1) + (e.key === 'ArrowRight' ? 0.1 : -0.1)))
        if (video) video.volume = v
        flash(`音量 ${Math.round(v * 100)}%`)
      } else if (e.key === 'Enter' || e.key === ' ' || e.key === 'MediaPlayPause') {
        art.toggle()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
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
      <div className="tv-live-top">
        <button type="button" className="tv-live-back" onClick={goBack} aria-label="返回直播列表">
          <Icon name="chevron-left" size={26} />
        </button>
        <div className="tv-live-title">
          <b>{current.name}</b>
          {state.group ? <span>{state.group}</span> : null}
        </div>
        <div className="tv-live-tip">{channels.length > 1 ? '上下键换台 · 左右键音量 · OK 暂停' : '左右键音量 · OK 暂停'}</div>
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