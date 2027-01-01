import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import type { UpdateInfo } from '@shared/types'
import { useStore } from '@/store'
import {
  cancelUpdate,
  dismissDownload,
  dlState,
  installDownloaded,
  lastUpdateInfo,
  openInstallPermission,
  pauseUpdate,
  resumeUpdate,
  retryWithNextLine,
  startUpdateDownload,
  subscribeDl
} from '@native/appUpdate'
import { focusInScope } from './tvFocus'

/**
 * TV 端更新：
 * - 顶栏常驻版本号，启动后静默查 GitHub 最新 Release；有新版本时变成「有新版本」
 * - 点开弹窗后走 App 内多线路下载 + 系统安装器（和手机 / 平板一致）
 * - TV Release 分 32 位 / 64 位两个包：默认下 32 位（armeabi-v7a），装不上再换 64 位（arm64-v8a）
 * - 换过 64 位会记住，下次直接默认 64 位
 */

const ARCH_KEY = 'mx.tv.update.arch64'

/**
 * 当前版本更新内容：不依赖网络，点开顶栏版本号即可查看本机版本改了什么。
 * 发版时同步更新这里的摘要和 RELEASE-NOTES-TV-vX.Y.Z.md。
 */
const TV_CURRENT_NOTES = `- 新增应用内更新：顶栏版本号发现新版本时会变成「有新版本」，点开可看更新内容并直接下载安装（支持暂停 / 换线路 / 换 32·64 位包）
- 播放器接入真实测速：修复带宽估计一直停在默认值的问题；换片源面板标注每个站点的实测速度，自动换源优先切到快源
- 起播换源更耐心：起播还没画面时每 3 秒看一轮，只要最近 3 秒仍有加载进展或已读到元数据就继续等，连续 3 秒毫无进展才换源
- 播放缓冲默认 30 秒调到 60 秒（旧设置自动升级），设置里可选 30 / 60 / 120 / 180 秒，暂停时也会继续往后缓冲
- 顶栏精简：首页 / 分类 / 搜索 / 直播 / 设置，历史、下载、Emby 收进「更多」菜单；版本号移到首页左侧
- 新增「分类」页：地区 / 年份 / 类型筛选与漫威、DC 专区
- 搜索页新增豆瓣实时热门（国内 / 国外），片源搜索合并 Emby 媒体库结果
- 新增 Emby 页面与扫码配置：设置页扫码可一次填好 TMDB Key、订阅地址与 Emby 服务器
- 内置 Python 片源运行时（Chaquopy Python 3.11），Python 规则源可直接使用
- 修复带前缀 id 的脚本源（4K专区、盘搜、玩偶等）点播时 id 前缀丢失、找不到线路的问题
- 下载页支持离线剧集直接在电视上播放；HLS 下载分片改为并发抓取，慢源下得更快
- 播放页：顶部实时信息栏（帧数 / 码率 / 分辨率 / 缓冲 / 网速）、单次快进步长可调（10 秒 / 30 秒 / 1 分钟）、上下键调屏幕亮度、左上角返回回到进入播放前的页面
- 老电视兼容：32 位兼容包关闭 Node 弹幕服务避免闪退；遥控方向键 / 确定键由原生层统一转发，修复播放后方向键失效
- 返回首页 / 详情 / 搜索时恢复上次滚动位置与焦点；新增冷启动与回桌面时的品牌开场，按任意键跳过`

type Arch = '32' | '64'

type ChipState = 'idle' | 'checking' | 'new' | 'latest' | 'fail'
interface ChipSnapshot {
  state: ChipState
  latest: string
}

let chipSnap: ChipSnapshot = { state: 'idle', latest: '' }
const chipSubs = new Set<() => void>()

function setChip(patch: Partial<ChipSnapshot>): void {
  chipSnap = { ...chipSnap, ...patch }
  chipSubs.forEach((fn) => fn())
}

function subscribeChip(fn: () => void): () => void {
  chipSubs.add(fn)
  return () => {
    chipSubs.delete(fn)
  }
}

function getChip(): ChipSnapshot {
  return chipSnap
}

let autoCheckStarted = false

function archOfName(name: string): Arch | 'universal' {
  if (/arm64|aarch64|v8a/i.test(name)) return '64'
  if (/armeabi|armv7|v7a/i.test(name)) return '32'
  return 'universal'
}

function archText(info: UpdateInfo | null): string {
  const n = `${info?.assetName ?? ''} ${info?.assetUrl ?? ''}`
  const a = archOfName(n)
  return a === '64' ? '64 位包' : a === '32' ? '32 位包' : '通用包'
}

function hasDistinct64(info: UpdateInfo | null): boolean {
  return Boolean(info?.arch64Url && info.arch64Url !== info.assetUrl)
}

function loadArch64Pref(): boolean {
  try {
    return localStorage.getItem(ARCH_KEY) === '1'
  } catch {
    return false
  }
}

function saveArch64Pref(on: boolean): void {
  try {
    if (on) localStorage.setItem(ARCH_KEY, '1')
    else localStorage.removeItem(ARCH_KEY)
  } catch {
    /* ignore */
  }
}

function pickDefaultArch(info: UpdateInfo | null): Arch {
  if (loadArch64Pref() && hasDistinct64(info)) return '64'
  return '32'
}

function infoForArch(info: UpdateInfo, arch: Arch): UpdateInfo {
  if (arch === '64' && info.arch64Url) {
    return {
      ...info,
      assetName: info.arch64Name,
      assetUrl: info.arch64Url,
      size: info.arch64Size,
      patchName: undefined,
      patchUrl: undefined,
      patchSize: undefined
    }
  }
  if (arch === '32' && info.arch32Url) {
    return {
      ...info,
      assetName: info.arch32Name,
      assetUrl: info.arch32Url,
      size: info.arch32Size,
      patchName: undefined,
      patchUrl: undefined,
      patchSize: undefined
    }
  }
  return info
}

async function checkChip(version: string): Promise<UpdateInfo | null> {
  if (!version) return null
  setChip({ state: 'checking' })
  try {
    const res = (await window.api.update.check(version)) as UpdateInfo
    if (res.hasUpdate) setChip({ state: 'new', latest: res.latest ?? '' })
    else setChip({ state: res.ok ? 'latest' : 'fail', latest: res.latest ?? '' })
    return res
  } catch {
    setChip({ state: 'fail' })
    return null
  }
}

/** 顶栏版本号 / 有新版本按钮 */
export function TvVersionChip(): JSX.Element {
  const info = useStore((s) => s.info)
  const version = info?.version ?? ''
  const chip = useSyncExternalStore(subscribeChip, getChip, getChip)
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)

  // 启动后静默查一次（只查一次，进播放页再回来不重复请求）
  useEffect(() => {
    if (!version || chip.state !== 'idle' || autoCheckStarted) return
    const timer = window.setTimeout(() => {
      autoCheckStarted = true
      void checkChip(version)
    }, 900)
    return () => window.clearTimeout(timer)
  }, [version, chip.state])

  const isNew = chip.state === 'new'
  const isLatest = chip.state === 'latest'
  const label = isNew ? '有新版本' : version ? `v${version}` : 'v…'

  const closeModal = useCallback(() => {
    setOpen(false)
    window.setTimeout(() => btnRef.current?.focus(), 30)
  }, [])

  useEffect(() => {
    if (open && version) void checkChip(version)
  }, [open, version])

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`tv-ver-chip${isNew ? ' is-new' : ''}${isLatest ? ' is-latest' : ''}`}
        data-tv-focus
        aria-label={
          isNew
            ? '有新版本，按确认查看更新'
            : isLatest
              ? `已是最新版本 ${version}，按确认检查更新`
              : `当前版本 ${version}，按确认检查更新`
        }
        title={isNew ? '有新版本' : isLatest ? `已是最新版本 v${version}` : `v${version}`}
        onClick={() => setOpen(true)}
      >
        {isNew ? <span className="tv-ver-dot" aria-hidden="true" /> : null}
        {label}
      </button>
      {open ? <TvUpdateModal currentVersion={version} onClose={closeModal} /> : null}
    </>
  )
}

/** 把 Release 正文里的简单 Markdown（# 标题 / - 列表 / **加粗**）转成 TV 弹窗可读排版 */
function TvNotes({ text }: { text: string }): JSX.Element {
  const inline = (line: string): ReactNode[] =>
    line
      .replace(/`([^`]+)`/g, '$1')
      .split(/(\*\*[^*]+\*\*)/g)
      .map((part, i) =>
        part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
          <strong key={i}>{part.slice(2, -2)}</strong>
        ) : (
          <span key={i}>{part}</span>
        )
      )
  const blocks: JSX.Element[] = []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let list: string[] = []
  const flush = (key: string): void => {
    if (!list.length) return
    blocks.push(
      <ul key={key}>
        {list.map((item, i) => (
          <li key={i}>{inline(item)}</li>
        ))}
      </ul>
    )
    list = []
  }
  lines.forEach((raw, i) => {
    const line = raw.trim()
    if (!line) {
      flush(`ul-${i}`)
      return
    }
    const heading = line.match(/^#{1,4}\s+(.+)$/)
    if (heading) {
      flush(`ul-${i}`)
      blocks.push(<h4 key={`h-${i}`}>{inline(heading[1])}</h4>)
      return
    }
    const bullet = line.match(/^[-*]\s+(.+)$/)
    if (bullet) {
      list.push(bullet[1])
      return
    }
    flush(`ul-${i}`)
    blocks.push(<p key={`p-${i}`}>{inline(line)}</p>)
  })
  flush('ul-end')
  return <div className="tv-upd-notes">{blocks}</div>
}

type LocalPhase = 'checking' | 'latest' | 'available' | 'error'
type Phase = LocalPhase | 'running' | 'paused' | 'done'

function fmtSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function fmtMb(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function fmtSpeed(bps: number): string {
  if (!bps || bps <= 0) return ''
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`
  return `${(bps / 1024 / 1024).toFixed(1)} MB/s`
}

export function TvUpdateModal({
  currentVersion,
  onClose
}: {
  currentVersion: string
  onClose: () => void
}): JSX.Element {
  const modalRef = useRef<HTMLDivElement>(null)
  const [localPhase, setLocalPhase] = useState<LocalPhase>('checking')
  // 关掉弹窗再点时沿用上次更新信息，避免重开先闪一下「通用包」或重新查网络
  const [info, setInfo] = useState<UpdateInfo | null>(() => lastUpdateInfo())
  const [arch, setArch] = useState<Arch>('32')
  const [msg, setMsg] = useState('')
  const [acting, setActing] = useState(false)
  const actingRef = useRef(false)
  const focusKeyRef = useRef('')
  const dl = useSyncExternalStore(subscribeDl, dlState, dlState)
  const dlRef = useRef(dl)
  dlRef.current = dl

  async function runAction(fn: () => Promise<void>): Promise<void> {
    if (actingRef.current) return
    actingRef.current = true
    setActing(true)
    try {
      await fn()
    } finally {
      actingRef.current = false
      setActing(false)
    }
  }

  const phase: Phase =
    dl.phase === 'running' || dl.phase === 'paused' || dl.phase === 'done' || dl.phase === 'error'
      ? dl.phase
      : localPhase

  async function check(): Promise<void> {
    // 上次下载失败（dl.phase==='error'）时先清掉失败态：否则「重新检查」成功了界面也还停在旧错误上
    if (dlState().phase === 'error') dismissDownload()
    const busy = (p: string): boolean => p === 'running' || p === 'paused' || p === 'done'
    if (!busy(dlState().phase)) {
      setLocalPhase('checking')
    }
    setMsg('')
    const cached = lastUpdateInfo()
    if (busy(dlState().phase)) {
      if (cached?.assetUrl) {
        setInfo(cached)
        return
      }
    }
    try {
      const res = (await window.api.update.check(currentVersion)) as UpdateInfo
      setInfo(res)
      if (busy(dlState().phase)) {
        if (res.ok && res.hasUpdate) setChip({ state: 'new', latest: res.latest ?? '' })
        else if (res.ok) setChip({ state: 'latest' })
        return
      }
      if (!res.ok) {
        setMsg(res.error ?? '检查失败')
        setLocalPhase('error')
        setChip({ state: 'fail' })
      } else if (res.hasUpdate) {
        setLocalPhase('available')
        setArch(pickDefaultArch(res))
        setChip({ state: 'new', latest: res.latest ?? '' })
      } else {
        setLocalPhase('latest')
        setChip({ state: 'latest' })
      }
    } catch (err) {
      if (busy(dlState().phase)) {
        return
      }
      setMsg((err as Error)?.message ?? '检查失败')
      setLocalPhase('error')
      setChip({ state: 'fail' })
    }
  }

  useEffect(() => {
    void check()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 遥控器返回键先关弹窗，不返回上一页
  useEffect(() => {
    const w = window as unknown as { __mxBack?: () => string }
    const prev = w.__mxBack
    const back = (): string => {
      onClose()
      return '1'
    }
    w.__mxBack = back
    return () => {
      if (w.__mxBack === back) w.__mxBack = prev
    }
  }, [onClose])

  // 阶段切换 / 按钮恢复可用后把焦点送回弹窗：优先保持刚才操作的那个按钮，否则回到默认主按钮；
  // 动作执行期间按钮会短暂 disabled，不能在 disabled 时把焦点丢掉到 BODY
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const root = modalRef.current
      if (!root || acting) return
      const active = document.activeElement as HTMLElement | null
      if (
        active &&
        root.contains(active) &&
        active.hasAttribute('data-tv-focus') &&
        !active.hasAttribute('disabled')
      ) {
        return
      }
      const key = focusKeyRef.current
      if (key) {
        const same = root.querySelector<HTMLElement>(`[data-tv-key="${key}"]`)
        if (same && !same.hasAttribute('disabled')) {
          same.focus({ preventScroll: true })
          return
        }
      }
      focusInScope(root, '[data-tv-focus]', '[data-tv-default]')
    }, 60)
    return () => window.clearTimeout(timer)
  }, [phase, localPhase, info, acting])

  useEffect(() => {
    if (dl.phase === 'error' && dl.error) setMsg(dl.error)
  }, [dl.phase, dl.error])

  async function download(): Promise<void> {
    if (!info || actingRef.current) return
    const target = infoForArch(info, arch)
    if (!target.assetUrl) {
      setMsg('这个版本没挂 APK，请到 GitHub Release 页面查看')
      setLocalPhase('error')
      return
    }
    setMsg('')
    await runAction(async () => {
      await startUpdateDownload(target)
    })
  }

  async function install(): Promise<void> {
    if (actingRef.current) return
    actingRef.current = true
    setActing(true)
    try {
      // 每次都先直接试装：用户可能已经在系统设置里允许过「安装未知应用」，上次的 needPermission 已经过期
      const err = await installDownloaded()
      if (!err) {
        setMsg('系统安装界面已经弹出，按遥控器确认安装即可；装完重新打开就是新版本。')
        return
      }
      if (dlState().needPermission) {
        const opened = await openInstallPermission()
        setMsg(
          opened
            ? '去系统设置里允许 MovieSMX 安装应用，回来再点一次「立即安装」。'
            : '这台电视没有系统的安装授权页面，请到电视系统设置里允许 MovieSMX 安装未知应用，回来再点一次「立即安装」。'
        )
        return
      }
      setMsg(err)
    } finally {
      actingRef.current = false
      setActing(false)
    }
  }

  async function switchArch(target: Arch): Promise<void> {
    if (!info || actingRef.current) return
    setMsg('')
    await runAction(async () => {
      saveArch64Pref(target === '64')
      setArch(target)
      const next = infoForArch(info, target)
      if (!next.assetUrl) {
        setMsg('这个版本没有对应架构的安装包')
        return
      }
      if (dlRef.current.phase === 'running' || dlRef.current.phase === 'paused') {
        await cancelUpdate()
      }
      if (dlRef.current.phase === 'done') {
        dismissDownload()
      }
      await startUpdateDownload(next)
    })
  }

  async function pause(): Promise<void> {
    await runAction(async () => {
      await pauseUpdate()
    })
  }

  async function resume(): Promise<void> {
    setMsg('')
    await runAction(async () => {
      await resumeUpdate()
    })
  }

  async function retry(): Promise<void> {
    if (actingRef.current) return
    setMsg('')
    await runAction(async () => {
      await retryWithNextLine()
    })
  }

  const latestVer = (dl.version || info?.latest || '').replace(/^v/i, '')
  const currentVer = info?.current || currentVersion || ''
  const selectedInfo = info ? infoForArch(info, arch) : null
  const mb = fmtSize(selectedInfo?.size ?? info?.size)
  const downloaded = fmtMb(dl.received)
  const totalMb = fmtMb(dl.total || selectedInfo?.size || info?.size || 0)
  const pct = dl.phase === 'done' ? 100 : dl.percent
  const speed = fmtSpeed(dl.speed)
  const showVersionBody = Boolean(info || dl.version)

  const doneArch = archOfName(`${dl.path || ''} ${info?.assetName || ''}`)
  const has32 = Boolean(info?.arch32Url)
  const altArch: Arch | null =
    doneArch === '64'
      ? has32
        ? '32'
        : null
      : doneArch === '32' && hasDistinct64(info)
        ? '64'
        : null
  const altLabel = altArch === '64' ? '安装失败？换 64 位包' : '换 32 位包'

  const footer = ((): JSX.Element[] => {
    const btns: JSX.Element[] = []
    const add = (
      key: string,
      label: string,
      onClick: () => void,
      opts?: { primary?: boolean; default?: boolean; disabled?: boolean }
    ): void => {
      btns.push(
        <button
          key={key}
          type="button"
          className={`tv-btn${opts?.primary ? ' primary' : ''}`}
          data-tv-focus
          data-tv-key={key}
          {...(opts?.default ? { 'data-tv-default': '1' } : {})}
          {...(opts?.disabled || acting ? { disabled: true } : {})}
          onClick={() => {
            focusKeyRef.current = key
            onClick()
          }}
        >
          {label}
        </button>
      )
    }

    if (phase === 'available') {
      add('later', '以后再说', onClose)
      add(
        'go',
        acting
          ? '正在开始…'
          : `立即更新（${archText(selectedInfo)}${mb ? ` ${mb}` : ''}）`,
        () => void download(),
        { primary: true, default: true }
      )
    } else if (phase === 'running') {
      add('pause', '暂停', () => void pause())
      add('line', '换线路', () => void retry())
      add('bg', '后台下载', onClose, { primary: true, default: true })
    } else if (phase === 'paused') {
      add('close', '关闭', onClose)
      add('resume', '继续更新', () => void resume(), { primary: true, default: true })
    } else if (phase === 'done') {
      add('later', '稍后', () => {
        dismissDownload()
        onClose()
      })
      if (altArch) add('alt', altLabel, () => void switchArch(altArch))
      add('install', dl.needPermission ? '去允许安装' : '立即安装', () => void install(), {
        primary: true,
        default: true
      })
    } else if (phase === 'error') {
      add('close', '关闭', onClose)
      add('recheck', '重新检查', () => void check(), { primary: true, default: true })
    } else {
      add('close', '关闭', onClose, { primary: true, default: true })
    }
    return btns
  })()

  return createPortal(
    <div className="tv-modal-mask" onClick={onClose}>
      <div
        ref={modalRef}
        className="tv-modal tv-upd-modal"
        role="dialog"
        aria-modal="true"
        aria-label="软件更新"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tv-upd-head">
          <h3>软件更新</h3>
          <button type="button" className="tv-upd-x" data-tv-focus aria-label="关闭" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="tv-upd-body">
          {phase === 'checking' ? (
            <div className="tv-upd-center is-compact">
              <span className="spin" />
              <p>正在查最新版本…</p>
            </div>
          ) : null}

          {phase === 'latest' ? (
            <div className="tv-upd-center is-compact">
              <p>已经是最新版本 v{currentVer}。</p>
            </div>
          ) : null}

          {phase === 'available' && showVersionBody ? (
            <>
              <div className="tv-upd-ver">
                <b>
                  {currentVer ? `v${currentVer} → ` : ''}v{latestVer}
                </b>
                <span>
                  {archText(selectedInfo)}
                  {mb ? ` · ${mb}` : ''}
                </span>
              </div>
              {info?.notes ? <TvNotes text={info.notes} /> : null}
              <p className="tv-upd-tip">
                默认下载 32 位包，电视和盒子基本都能装；如果系统提示装不上，在下载完成后点「换 64 位包」再试。
              </p>
            </>
          ) : null}

          {phase === 'running' || phase === 'paused' ? (
            <>
              <div className="tv-upd-ver">
                <b>{latestVer ? `下载 v${latestVer}` : '正在下载'}</b>
                <span>{archText(selectedInfo)}</span>
              </div>
              <div className={`tv-upd-progress${phase === 'paused' ? ' is-paused' : ''}`}>
                <span style={{ width: `${Math.max(2, pct)}%` }} />
              </div>
              <div className="tv-upd-row">
                <span>{phase === 'paused' ? `已暂停 ${pct}%` : pct > 0 ? `${pct}%` : '连接中…'}</span>
                <span>
                  {downloaded}
                  {totalMb ? ` / ${totalMb}` : ''}
                  {phase === 'running' && speed ? ` · ${speed}` : ''}
                </span>
              </div>
              <div className="tv-upd-row tv-upd-muted">
                <span>线路：{dl.lineName || '—'}</span>
                <span>{phase === 'paused' ? '进度已保留' : '慢了自己换线路'}</span>
              </div>
              {dl.fallbackNote ? <p className="tv-upd-tip">{dl.fallbackNote}</p> : null}
            </>
          ) : null}

          {phase === 'done' ? (
            <>
              <div className="tv-upd-ver">
                <b>下载完成 {totalMb}</b>
                <span>{archText(selectedInfo)}</span>
              </div>
              <div className="tv-upd-progress">
                <span style={{ width: '100%' }} />
              </div>
              <div className="tv-upd-row tv-upd-muted">
                <span>线路：{dl.lineName || '—'}</span>
                <span>下载完成</span>
              </div>
              {altArch ? (
                <p className="tv-upd-tip">
                  如果系统安装器提示解析失败 / 应用未安装，说明这台设备需要另一个架构的包，点「{altLabel}」重新下载即可。
                </p>
              ) : null}
            </>
          ) : null}

          {phase === 'error' ? (
            <div className="tv-upd-center">
              <p>{msg || '检查失败'}</p>
            </div>
          ) : null}

          {phase === 'checking' || phase === 'latest' || phase === 'available' || phase === 'error' ? (
            <div className="tv-upd-current">
              <div className="tv-upd-section">当前版本 v{currentVer} 更新内容</div>
              <TvNotes text={TV_CURRENT_NOTES} />
            </div>
          ) : null}

          {msg && phase !== 'error' ? <p className="tv-upd-msg">{msg}</p> : null}
        </div>

        <div className="tv-upd-actions">{footer}</div>
      </div>
    </div>,
    document.body
  )
}