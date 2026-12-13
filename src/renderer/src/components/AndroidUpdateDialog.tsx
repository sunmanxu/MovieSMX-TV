import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { UpdateInfo } from '@shared/types'
import { apkSources } from '@native/update'
import { focusIntoPanel } from '@/lib/tvnav'
import { Icon } from './Icon'
import {
  canInstall,
  cachedApk,
  cancelDownload,
  downloadApk,
  installApk,
  requestInstallPermission
} from '@native/shell'

type Phase = 'available' | 'downloading' | 'ready' | 'needPerm' | 'error'

/** 10 秒内没下够 200KB 就认为这条线路太慢，自动换下一条 */
const SLOW_MS = 10_000
const SLOW_BYTES = 200_000

/** 平板/手机端：全程在 App 内下载 APK，下完直接拉起系统安装器，不跳浏览器 */
export function AndroidUpdateDialog({
  info,
  onClose
}: {
  info: UpdateInfo
  onClose: () => void
}): JSX.Element {
  const [phase, setPhase] = useState<Phase>('available')
  const [percent, setPercent] = useState(0)
  const [byteText, setByteText] = useState('')
  const [msg, setMsg] = useState('')
  const [srcIdx, setSrcIdx] = useState(0)
  const pathRef = useRef('')
  const cancelled = useRef(false)
  /** 每次换线路 ++，用来作废旧回调 */
  const token = useRef(0)

  const latest = (info.latest ?? '').replace(/^v/i, '')
  const totalMb = info.size ? (info.size / 1024 / 1024).toFixed(1) : '—'
  const fileName = `MovieSMX-v${latest}.apk`
  const sources = useMemo(() => apkSources(info.assetUrl), [info.assetUrl])
  const srcName = sources[srcIdx]?.name ?? '—'

  // 上次下完了：直接认缓存里的包，省流量
  useEffect(() => {
    void (async () => {
      if (!info.assetUrl) return
      const c = await cachedApk()
      if (c.path && c.size > 1000 && (c.name ?? '').includes(`v${latest}`)) {
        pathRef.current = c.path
        setPhase('ready')
        setPercent(100)
        setByteText(`${(c.size / 1024 / 1024).toFixed(1)} MB 已就绪`)
      }
    })()
  }, [info.assetUrl, latest])

  // 弹窗一挂上就把遥控器焦点搬进来（换阶段后按钮会重建，再补一次），
  // 否则方向键还在背后的卡片上跑，看着就是「弹窗盖住了选不了」
  useEffect(() => {
    const t1 = window.setTimeout(focusIntoPanel, 80)
    const t2 = window.setTimeout(focusIntoPanel, 320)
    return () => {
      window.clearTimeout(t1)
      window.clearTimeout(t2)
    }
  }, [phase])

  // 从系统「允许安装未知应用」页回到 App：权限一开就自动装，省一次点击
  useEffect(() => {
    if (phase !== 'needPerm') return
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') return
      void (async () => {
        if (await canInstall()) await startInstall(pathRef.current)
      })()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [phase])

  function fmt(bytes: number): string {
    if (!bytes) return ''
    return bytes > 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`
  }

  async function startInstall(path: string): Promise<void> {
    const granted = await canInstall()
    if (!granted) {
      setPhase('needPerm')
      setMsg('系统要求先允许 MovieSMX 安装应用，点下面的按钮去开启，回来再点安装。')
      return
    }
    try {
      await installApk(path)
      setPhase('ready')
      setMsg('系统安装界面已弹出，点「安装」覆盖即可，装完点「打开」就是新版。')
    } catch (e) {
      setMsg(`拉起安装器失败：${(e as Error).message}`)
      setPhase('error')
    }
  }

  /** 从指定线路开始下载；慢或失败时自动切下一条 */
  async function runDownload(startIdx: number): Promise<void> {
    if (!sources.length) {
      setMsg('这个版本没有可下载的安装包。')
      setPhase('error')
      return
    }
    const my = ++token.current
    cancelled.current = false
    setSrcIdx(startIdx)
    setPhase('downloading')
    setPercent(0)
    setByteText('')
    setMsg('')

    const t0 = Date.now()
    let received = 0
    let switched = false

    // 慢速看门狗：给 10 秒，拿不到 200KB 就换线路
    const watchdog = window.setInterval(() => {
      if (my !== token.current || switched) return
      if (Date.now() - t0 < SLOW_MS) return
      if (received >= SLOW_BYTES) return
      if (startIdx + 1 >= sources.length) return
      switched = true
      window.clearInterval(watchdog)
      void cancelDownload()
      window.setTimeout(() => {
        if (my === token.current) void runDownload(startIdx + 1)
      }, 400)
    }, 1200)

    try {
      const r = await downloadApk(
        sources[startIdx].url,
        fileName,
        (p) => {
          if (my !== token.current) return
          received = p.received
          setPercent(p.percent)
          setByteText(p.total ? `${fmt(p.received)} / ${fmt(p.total)}` : fmt(p.received))
        },
        startIdx > 0
      )
      window.clearInterval(watchdog)
      if (my !== token.current) return
      pathRef.current = r.path
      setPercent(100)
      await startInstall(r.path)
    } catch (e) {
      window.clearInterval(watchdog)
      if (my !== token.current) return
      const m = (e as Error).message ?? '下载失败'
      if (m.includes('已取消') || switched) {
        // 取消是为了换线路，交给上面的定时器接手
        return
      }
      if (startIdx + 1 < sources.length) {
        setMsg(`「${sources[startIdx].name}」不通，换下一条线路…`)
        void runDownload(startIdx + 1)
        return
      }
      setMsg(`下载失败：${m}`)
      setPhase('error')
    }
  }

  async function abort(): Promise<void> {
    token.current += 1
    cancelled.current = true
    await cancelDownload()
    setPhase('available')
    setMsg('已取消下载，下次接着下。')
  }

  const downloading = phase === 'downloading'
  const canSwitch = downloading && sources.length > 1

  return createPortal(
    <div className="upd-mask" onClick={onClose}>
      <div className="upd-panel" onClick={(e) => e.stopPropagation()}>
        <header className="upd-head">
          <h3>发现新版本</h3>
          <button type="button" className="upd-x" aria-label="关闭" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>

        <div className="upd-body">
          <div className="upd-ver">
            <span>
              v{info.current} → <b>v{latest}</b>
            </span>
            <span className="muted">安装包 {totalMb} MB</span>
          </div>
          {info.notes ? <pre className="upd-notes">{info.notes}</pre> : null}

          {downloading ? (
            <>
              <div className="upd-progress">
                <span style={{ width: `${Math.max(2, percent)}%` }} />
              </div>
              <p className="upd-msg muted">
                正在下载 {percent}% {byteText ? `· ${byteText}` : ''}
              </p>
              <p className="upd-tip muted">
                线路 {srcIdx + 1}/{sources.length}：{srcName}
                {canSwitch ? '（太慢会自动换下一条）' : ''}
              </p>
            </>
          ) : null}

          {phase === 'ready' && !msg ? <p className="upd-msg muted">安装包已就绪 {byteText}</p> : null}
          {msg ? <p className="upd-msg muted">{msg}</p> : null}
          {phase === 'needPerm' ? (
            <p className="upd-tip muted">开启后退出设置页，回到这里点「安装」即可。</p>
          ) : null}
          {phase === 'available' && sources.length > 1 ? (
            <p className="upd-tip muted">
              下载会在 {sources.length} 条线路里自动挑，不用挂代理；进度也会显示在通知栏。
            </p>
          ) : null}
        </div>

        <footer className="upd-foot">
          {phase === 'available' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                以后再说
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void runDownload(0)}>
                下载并安装
              </button>
            </>
          ) : null}

          {phase === 'downloading' ? (
            <>
              <button type="button" className="btn" onClick={() => void abort()}>
                取消下载
              </button>
              {sources.length > 1 ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    token.current += 1
                    void cancelDownload()
                    window.setTimeout(() => void runDownload((srcIdx + 1) % sources.length), 400)
                  }}
                >
                  换个线路
                </button>
              ) : null}
            </>
          ) : null}

          {phase === 'ready' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                关闭
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void startInstall(pathRef.current)}
              >
                安装
              </button>
            </>
          ) : null}

          {phase === 'needPerm' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                关闭
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void requestInstallPermission()}
              >
                去开启安装权限
              </button>
            </>
          ) : null}

          {phase === 'error' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                关闭
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void runDownload(0)}>
                重新下载
              </button>
            </>
          ) : null}
        </footer>
      </div>
    </div>,
    document.body
  )
}
