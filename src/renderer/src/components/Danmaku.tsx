import { useEffect, useRef } from 'react'
import type Artplayer from 'artplayer'
import type { DanmakuItem } from '@shared/types'
import { dmArea, dmTopPct } from '@/lib/danmaku'

interface Props {
  art: Artplayer | null
  items: DanmakuItem[]
  enabled: boolean
  opacity: number
  /** 显示区域：占画面高度的比例，0.1~1 */
  area: number
  /** 起始位置：顶边离画面顶部的百分比（0~40） */
  top?: number
  /** 字号 px */
  fontSize: number
  /** 行间距倍数 */
  lineGap: number
  /** 滚动速度 px / 秒，越大越快 */
  speed: number
  /** 防重叠：一条轨道的上一条尾巴进了画面才接新的，不去糊成一坨 */
  noOverlap: boolean
  /** 同屏最多多少条（0 = 自动按设备上限） */
  maxOnScreen?: number
}

interface Live {
  text: string
  color: string
  /** 当前左缘 x（px，相对弹幕层） */
  x: number
  /** 宽度 */
  w: number
  lane: number
}

/** 没抢到轨道先挂起；挂太久就跟画面脱节了，直接丢 */
const PENDING_TTL = 4000
const PENDING_MAX = 80
/** 首尾之间留一点缝，贴着边也算糊在一起 */
const MIN_GAP = 30

/**
 * 弹幕层（Canvas 单层渲染）。
 *
 * 之前每条弹幕都是一个 DOM span，并且开着 will-change: transform；
 * 老电视的 WebView 上几十条弹幕就是几十个合成层，每个 rAF 都写 transform，
 * 再叠加硬解视频画面，既吃 GPU 又容易文字撕裂。
 *
 * 现在改成一块 canvas 统一画：
 * - 不再为每条弹幕建/删 DOM 节点，也没有几十个合成层；
 * - 位置按整数像素绘制，避免亚像素抖动和文字撕裂；
 * - TV 端限制到约 30fps，并且同屏条数有硬上限；
 * - 不播放时不再重绘，debug 统计也不再每帧写 DOM。
 */
export function Danmaku({
  art,
  items,
  enabled,
  opacity,
  area,
  top = 8,
  fontSize,
  lineGap,
  speed,
  noOverlap,
  maxOnScreen = 0
}: Props): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const ptrRef = useRef(0)
  const liveRef = useRef<Live[]>([])
  const pendingRef = useRef<{ item: DanmakuItem; at: number }[]>([])

  useEffect(() => {
    const layer = layerRef.current
    const canvas = canvasRef.current
    if (!layer || !canvas) return
    const ctx = canvas.getContext('2d', { alpha: true })
    if (!ctx) return

    ptrRef.current = 0
    liveRef.current = []
    pendingRef.current = []
    const clearCanvas = (): void => {
      const w = canvas.width
      const h = canvas.height
      if (w > 0 && h > 0) ctx.clearRect(0, 0, w, h)
    }
    if (!art || !enabled || items.length === 0) {
      clearCanvas()
      return
    }

    const tv = document.documentElement.classList.contains('tv-mode')
    /**
     * 电视端不再人为压到 30fps：跳帧会让弹幕每帧步长忽大忽小，看起来一抽一抽的；
     * 单层 canvas 跟着 rAF 逐帧走，位置按实际帧间隔推进，画面更顺。
     */
    const frameMs = tv ? 0 : 14
    /** 电视 WebView 的 CSS 视口只有 960×540、DPR=2，按 1 画再放大字会糊；封顶 2 即可 */
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const laneH = Math.max(14, Math.round(fontSize * lineGap))
    const spd = Math.max(40, speed)
    const fontFamily = getComputedStyle(layer).fontFamily || 'sans-serif'
    const font = `600 ${fontSize}px ${fontFamily}`
    const strokeWidth = Math.max(2, Math.round(fontSize * 0.12))
    /** 顶部留出描边和安全边，避免第一行弹幕的字顶被 canvas 上边缘裁掉一截 */
    const padTop = Math.ceil(strokeWidth / 2) + 1
    /** 0 表示自动：TV 端压到 80 条，其他端 160 条，避免极端刷屏拖垮整个播放页 */
    const screenCap =
      maxOnScreen > 0 ? Math.min(maxOnScreen, tv ? 90 : 180) : tv ? 80 : 160
    const measureCache = new Map<string, number>()

    let cssW = 1
    let cssH = 1
    let raf = 0
    let alive = true
    let lastTs = performance.now()
    let lastStat = 0
    let prevT = -1
    /** 上一帧画布上是否还有弹幕，清空后别每帧白刷一块空画布 */
    let hadLive = false
    /** 每条轨道上一次被用到的时刻，挑轨道时优先最久没用过的 */
    const laneUse: number[] = []

    const clearAll = (): void => {
      liveRef.current = []
      pendingRef.current = []
      laneUse.length = 0
      hadLive = false
      ctx.clearRect(0, 0, cssW, cssH)
    }

    const setupCanvas = (): void => {
      const r = layer.getBoundingClientRect()
      const w = Math.max(1, Math.round(r.width))
      const h = Math.max(1, Math.round(r.height))
      if (w === cssW && h === cssH && canvas.width === Math.max(1, Math.round(w * dpr))) return
      cssW = w
      cssH = h
      canvas.width = Math.max(1, Math.round(w * dpr))
      canvas.height = Math.max(1, Math.round(h * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.font = font
      ctx.textBaseline = 'top'
      ctx.lineJoin = 'round'
    }
    setupCanvas()

    const laneCount = (): number => Math.max(1, Math.floor((cssH - padTop) / laneH))

    const measureWidth = (text: string): number => {
      const hit = measureCache.get(text)
      if (hit !== undefined) return hit
      if (measureCache.size > 2000) measureCache.clear()
      const w = ctx.measureText(text).width
      measureCache.set(text, w)
      return w
    }

    /** 挑轨道：能接的里面挑最久没用过的，让弹幕摊开而不是全挤在前几条 */
    const pickLane = (): number => {
      const n = laneCount()
      const tails = new Array<number>(n).fill(-Infinity)
      for (const l of liveRef.current) {
        if (l.lane >= n) continue
        const tail = l.x + l.w
        if (tail > tails[l.lane]) tails[l.lane] = tail
      }
      let best = -1
      let bestUse = Infinity
      let tightLane = 0
      let tightTail = Infinity
      for (let i = 0; i < n; i++) {
        const tail = tails[i]
        const use = laneUse[i] ?? 0
        if (tail <= cssW - MIN_GAP && use < bestUse) {
          bestUse = use
          best = i
        }
        if (tail < tightTail) {
          tightTail = tail
          tightLane = i
        }
      }
      if (best >= 0) {
        laneUse[best] = performance.now()
        return best
      }
      return noOverlap ? -1 : tightLane
    }

    const spawn = (item: DanmakuItem): boolean => {
      if (liveRef.current.length >= screenCap) return false
      const text = item.text
      if (!text) return false
      const w = measureWidth(text)
      if (w <= 0) return false
      const lane = pickLane()
      if (lane < 0) return false
      liveRef.current.push({
        text,
        color: item.color || '#ffffff',
        x: cssW + 2,
        w,
        lane
      })
      return true
    }

    const advance = (dt: number): void => {
      const live = liveRef.current
      let n = 0
      for (const l of live) {
        l.x -= spd * dt
        if (l.x + l.w >= -8) live[n++] = l
      }
      live.length = n
    }

    const render = (): void => {
      ctx.clearRect(0, 0, cssW, cssH)
      ctx.font = font
      ctx.textBaseline = 'top'
      ctx.lineJoin = 'round'
      ctx.lineWidth = strokeWidth
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.82)'
      for (const l of liveRef.current) {
        // 对齐到物理像素（而非整 CSS 像素）：高 DPR 电视上慢速滚动不会被整像素舍入切成一顿一顿
        const x = Math.round(l.x * dpr) / dpr
        const y = Math.round(padTop + l.lane * laneH)
        ctx.strokeText(l.text, x, y)
        ctx.fillStyle = l.color
        ctx.fillText(l.text, x, y)
      }
    }

    const seekIndex = (t: number): number => {
      let lo = 0
      let hi = items.length - 1
      let res = items.length
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (items[mid].time >= t) {
          res = mid
          hi = mid - 1
        } else lo = mid + 1
      }
      return res
    }

    const tick = (ts: number): void => {
      if (!alive) return
      if (frameMs > 0 && ts - lastTs < frameMs) {
        raf = requestAnimationFrame(tick)
        return
      }
      const dt = Math.min(0.12, Math.max(0, (ts - lastTs) / 1000))
      lastTs = ts

      const v = art.video
      const playing = !v.paused && !v.ended
      const t = v.currentTime

      if (prevT < 0 || t < prevT - 1.5 || t > prevT + 3) {
        // 拖进度：清屏，从新位置往后接
        ptrRef.current = seekIndex(t)
        clearAll()
      } else if (playing) {
        let budget = 3
        while (ptrRef.current < items.length && items[ptrRef.current].time <= t && budget > 0) {
          const item = items[ptrRef.current]
          ptrRef.current++
          if (item.time < t - 1.2) continue // 太旧的不补，避免一进来糊屏
          if (!spawn(item)) {
            if (pendingRef.current.length < PENDING_MAX) {
              pendingRef.current.push({ item, at: ts })
            }
            continue
          }
          budget--
        }
        // 轨道空出来了，把挂起的往外放（保持先后顺序）
        while (pendingRef.current.length > 0 && budget > 0) {
          const head = pendingRef.current[0]
          if (ts - head.at > PENDING_TTL) {
            pendingRef.current.shift()
            continue
          }
          if (!spawn(head.item)) break
          pendingRef.current.shift()
          budget--
        }
        advance(dt)
      }

      if (liveRef.current.length > 0) {
        render()
        hadLive = true
      } else if (hadLive) {
        ctx.clearRect(0, 0, cssW, cssH)
        hadLive = false
      }

      if (ts - lastStat > 600) {
        lastStat = ts
        const stat = `${laneCount()}|${liveRef.current.length}|${pendingRef.current.length}`
        if (layer.dataset.stat !== stat) layer.dataset.stat = stat
      }

      prevT = t
      raf = requestAnimationFrame(tick)
    }

    const onResize = (): void => {
      const oldW = cssW
      const oldH = cssH
      setupCanvas()
      if (oldW !== cssW || oldH !== cssH) {
        if (liveRef.current.length > 0) render()
        else ctx.clearRect(0, 0, cssW, cssH)
      }
    }
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize)
      ro.observe(layer)
    } else {
      window.addEventListener('resize', onResize)
    }

    raf = requestAnimationFrame(tick)
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      ro?.disconnect()
      window.removeEventListener('resize', onResize)
      liveRef.current = []
      pendingRef.current = []
      clearCanvas()
    }
  }, [art, items, enabled, fontSize, lineGap, speed, noOverlap, maxOnScreen])

  return (
    <div
      ref={layerRef}
      className="dm-layer"
      style={{
        opacity,
        top: `${dmTopPct(top)}%`,
        height: `${dmArea(area) * 74}%`
      }}
      data-dm={`${enabled ? 'on' : 'off'}:${items.length}`}
      aria-hidden
    >
      <canvas ref={canvasRef} className="dm-canvas" />
    </div>
  )
}