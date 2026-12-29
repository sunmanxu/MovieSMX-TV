import { useEffect, useRef, useState } from 'react'
import qrcode from 'qrcode-generator'
import { Icon } from '@/components/Icon'
import { addSub, loadSubs, removeSub, syncAll, toast, toggleSub, updateSettings, useStore } from '@/store'
import { focusFirstTv } from './tvFocus'
import {
  onTvSearchQrSettings,
  startTvSettingsQr,
  stopTvSearchQr
} from './tvSearchQr'

export function TvSettings(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const settings = useStore((s) => s.settings)
  const info = useStore((s) => s.info)
  const syncing = useStore((s) => s.syncing)
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [tmdbKey, setTmdbKey] = useState(settings.tmdbKey ?? '')
  const [qrOpen, setQrOpen] = useState(false)
  const [qrStarting, setQrStarting] = useState(false)
  const [qrUrl, setQrUrl] = useState('')
  const [qrImg, setQrImg] = useState('')
  const [qrError, setQrError] = useState('')
  const [qrTip, setQrTip] = useState('')
  const [qrExpired, setQrExpired] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null)
  const [checking, setChecking] = useState(false)
  const [health, setHealth] = useState<import('@shared/types').SiteHealth[] | null>(null)
  const [runtime, setRuntime] = useState<import('@shared/types').RuntimeProbe | null>(null)
  const [healthErr, setHealthErr] = useState('')
  const qrOpenRef = useRef(false)
  const qrRunRef = useRef(0)
  const qrReturnRef = useRef<HTMLElement | null>(null)
  const qrCloseRef = useRef<HTMLButtonElement>(null)
  const qrTimerRef = useRef<number | null>(null)
  const confirmCancelRef = useRef<HTMLButtonElement>(null)
  const confirmReturnRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    void loadSubs()
    focusFirstTv()
  }, [])

  useEffect(() => {
    setTmdbKey(settings.tmdbKey ?? '')
  }, [settings.tmdbKey])

  const openDeleteConfirm = (id: string, label: string): void => {
    confirmReturnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setPendingDelete({ id, name: label })
  }

  const closeDeleteConfirm = (): void => {
    const back = confirmReturnRef.current
    setPendingDelete(null)
    if (back) {
      window.setTimeout(() => {
        if (document.contains(back)) back.focus({ preventScroll: true })
      }, 60)
    }
  }

  const confirmDelete = (): void => {
    const target = pendingDelete
    if (!target) return
    setPendingDelete(null)
    void removeSub(target.id)
  }

  useEffect(() => {
    if (!pendingDelete) return
    const t = window.setTimeout(() => confirmCancelRef.current?.focus({ preventScroll: true }), 80)
    return () => window.clearTimeout(t)
  }, [pendingDelete])

  useEffect(() => {
    if (!pendingDelete) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeDeleteConfirm()
      }
    }
    const onBack = (e: Event): void => {
      e.preventDefault()
      closeDeleteConfirm()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mx:back', onBack)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mx:back', onBack)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingDelete])

  const runHealthCheck = async (): Promise<void> => {
    if (checking) return
    setChecking(true)
    setHealthErr('')
    try {
      const [rows, rt] = await Promise.all([
        window.api.diagnostics.siteHealth(),
        window.api.diagnostics.runtimeStatus()
      ])
      setHealth(rows)
      setRuntime(rt)
    } catch (err) {
      setHealthErr((err as Error)?.message || '体检失败')
    } finally {
      setChecking(false)
    }
  }

  const clearQrTimer = (): void => {
    if (qrTimerRef.current) {
      window.clearTimeout(qrTimerRef.current)
      qrTimerRef.current = null
    }
  }

  const closeQr = (): void => {
    qrRunRef.current += 1
    const back = qrReturnRef.current
    qrOpenRef.current = false
    setQrOpen(false)
    setQrStarting(false)
    setQrImg('')
    setQrError('')
    setQrTip('')
    setQrExpired(false)
    clearQrTimer()
    void stopTvSearchQr()
    if (back) {
      window.setTimeout(() => {
        if (!qrOpenRef.current && document.contains(back)) back.focus({ preventScroll: true })
      }, 60)
    }
  }

  const openQr = async (): Promise<void> => {
    if (qrStarting) return
    const runId = ++qrRunRef.current
    clearQrTimer()
    qrReturnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    qrOpenRef.current = true
    setQrOpen(true)
    setQrStarting(true)
    setQrError('')
    setQrTip('')
    setQrExpired(false)
    setQrUrl('')
    setQrImg('')
    const r = await startTvSettingsQr({
      tmdbKey: tmdbKey.trim(),
      subUrl: url.trim(),
      subName: name.trim()
    })
    if (runId !== qrRunRef.current) return
    if (!qrOpenRef.current) {
      void stopTvSearchQr()
      return
    }
    setQrStarting(false)
    if (!r.ok || !r.url) {
      setQrError(r.error || '扫码服务启动失败')
      return
    }
    setQrUrl(r.url)
    try {
      const q = qrcode(0, 'M')
      q.addData(r.url)
      q.make()
      setQrImg(q.createDataURL(7, 4))
    } catch {
      setQrError('二维码生成失败，请重试')
    }
    const ttl = Math.max(1000, (r.expiresAt ?? Date.now() + 600000) - Date.now())
    qrTimerRef.current = window.setTimeout(() => {
      setQrExpired(true)
      void stopTvSearchQr()
    }, ttl)
  }

  useEffect(() => {
    let disposed = false
    let handle: { remove: () => Promise<void> } | null = null
    void onTvSearchQrSettings((ev) => {
      if (!qrOpenRef.current) return
      const key = String(ev.tmdbKey ?? '').trim()
      const u = String(ev.subUrl ?? '').trim()
      const n = String(ev.subName ?? '').trim()
      updateSettings({ tmdbKey: key })
      setTmdbKey(key)
      if (ev.addedSub && u) {
        setQrTip('已收到订阅，正在添加到电视…')
        void addSub(u, n || undefined)
          .then(() => {
            setUrl('')
            setName('')
            setQrTip(`已保存 TMDB Key，并添加订阅${n ? `：${n}` : ''}`)
            toast(`已添加订阅${n ? `：${n}` : ''}，可点右上角同步片单`)
          })
          .catch((err: Error) => {
            setQrTip(`TMDB Key 已保存，但添加订阅失败：${err.message}`)
            toast(`添加订阅失败：${err.message}`)
          })
      } else {
        setUrl('')
        setName('')
        setQrTip(key ? 'TMDB Key 已保存到电视' : '已清空电视上的 TMDB Key')
        toast(key ? 'TMDB Key 已保存，旧背景缓存会自动重新获取' : '已清空 TMDB Key')
      }
    }).then((h) => {
      if (disposed) void h?.remove()
      else handle = h
    })
    return () => {
      disposed = true
      void handle?.remove()
      clearQrTimer()
      void stopTvSearchQr()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!qrOpen) return
    const t = window.setTimeout(() => qrCloseRef.current?.focus({ preventScroll: true }), 80)
    return () => window.clearTimeout(t)
  }, [qrOpen])

  useEffect(() => {
    if (!qrOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeQr()
      }
    }
    const onBack = (e: Event): void => {
      e.preventDefault()
      closeQr()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mx:back', onBack)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mx:back', onBack)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrOpen])

  return (
    <div className="tv-page tv-settings-page">
      <div className="tv-page-head">
        <div>
          <span className="tv-eyebrow">MovieSMX TV</span>
          <h1>设置</h1>
        </div>
        <div className="tv-head-actions">
          <button type="button" className="tv-btn small" data-tv-focus disabled={syncing} onClick={() => void syncAll()}>
            <Icon name="refresh" size={18} />
            <span>{syncing ? '同步中…' : '同步全部订阅'}</span>
          </button>
          <button type="button" className="tv-btn small" data-tv-focus disabled={checking} onClick={() => void runHealthCheck()}>
            <span>{checking ? '体检中…' : '站点体检'}</span>
          </button>
        </div>
      </div>

      <div className="tv-settings-grid">
        <section className="tv-settings-section tv-settings-play">
          <div className="tv-section-head">
            <span>播放与弹幕</span>
          </div>
          <div className="tv-setting-row">
            <div>
              <b>默认显示弹幕</b>
              <small>播放时自动加载弹幕；关闭后可在播放页重新打开。</small>
            </div>
            <button
              type="button"
              className={`tv-toggle${settings.danmaku ? ' on' : ''}`}
              data-tv-focus
              data-tv-default="1"
              aria-pressed={settings.danmaku}
              onClick={() => updateSettings({ danmaku: !settings.danmaku })}
            >
              {settings.danmaku ? '已开启' : '已关闭'}
            </button>
          </div>
          <div className="tv-setting-row">
            <div>
              <b>选集自动下一集</b>
              <small>播放完当前集后自动进入下一集。</small>
            </div>
            <button
              type="button"
              className={`tv-toggle${settings.autoNext ? ' on' : ''}`}
              data-tv-focus
              aria-pressed={settings.autoNext}
              onClick={() => updateSettings({ autoNext: !settings.autoNext })}
            >
              {settings.autoNext ? '已开启' : '已关闭'}
            </button>
          </div>
        </section>

        <section className="tv-settings-section tv-settings-tmdb">
          <div className="tv-section-head">
            <span>首页高清背景</span>
            <small>与 MarcoMovie 同源：TMDB 原图</small>
          </div>
          <div className="tv-setting-row">
            <div>
              <b>TMDB API Key</b>
              <small>填写后首页 Hero 背景优先取 TMDB 原图（1920 起步，最高 4K）；不填则退回豆瓣/百度等来源。</small>
            </div>
          </div>
          <div className="tv-sub-add tv-sub-add-qr">
            <button
              type="button"
              className={`tv-qr-field tv-qr-field-wide${tmdbKey ? ' has-value' : ''}`}
              data-tv-focus
              onClick={() => void openQr()}
            >
              <span>{tmdbKey ? '已填写 TMDB Key · 点击扫码修改或清空' : '点击手机扫码填写 TMDB API Key'}</span>
              <Icon name="qr" size={17} />
            </button>
            <button type="button" className="tv-btn primary small" data-tv-focus onClick={() => void openQr()}>
              <Icon name="qr" size={16} />
              <span>扫码填写</span>
            </button>
          </div>
        </section>

        <section className="tv-settings-section tv-settings-subs">
          <div className="tv-section-head">
            <span>订阅源</span>
            <small>{subs.length} 个</small>
          </div>
          <div className="tv-sub-add tv-sub-add-qr">
            <button
              type="button"
              className={`tv-qr-field tv-qr-field-wide${url ? ' has-value' : ''}`}
              data-tv-focus
              onClick={() => void openQr()}
            >
              <span>{url || '点击手机扫码填写订阅地址（苹果CMS / M3U / TVBox / 直播源）'}</span>
              <Icon name="qr" size={17} />
            </button>
            <div className="tv-qr-subrow">
              <button
                type="button"
                className={`tv-qr-field tv-qr-field-name${name ? ' has-value' : ''}`}
                data-tv-focus
                onClick={() => void openQr()}
              >
                <span>{name || '名称（可选）· 点击手机扫码填写'}</span>
                <Icon name="qr" size={16} />
              </button>
            </div>
          </div>

          {!subs.length ? (
            <div className="tv-hint">还没有订阅源。点上面的输入框用手机扫码添加，添加后回电视点「同步全部订阅」拉取片单。</div>
          ) : (
            <div className="tv-sub-list">
              {subs.map((s) => {
                const usable = s.sites.filter((x) => x.enabled && !x.disabledReason).length
                const total = s.sites.length
                const skipped = s.sites.filter((x) => x.disabledReason)
                return (
                  <div className="tv-sub-row" key={s.id}>
                    <div className="tv-sub-info">
                      <b>{s.name || s.url}</b>
                      <small>{s.url}</small>
                      <div className="tv-sub-meta">
                        <span className={`tv-sub-kind${s.enabled ? '' : ' off'}`}>
                          {s.sourceType || 'cms'}
                          {s.enabled ? '' : ' · 已停用'}
                        </span>
                        <span className="tv-sub-stats">
                          可用 {usable} / 共 {total} 站点
                          {skipped.length ? ` · 跳过 ${skipped.length}` : ''}
                        </span>
                      </div>
                      {skipped.length ? (
                        <small className="tv-sub-skip">
                          跳过原因：{skipped.map((x) => `${x.name}（${x.disabledReason}）`).join('；')}
                        </small>
                      ) : null}
                      {s.error ? <small className="tv-sub-skip">上次同步失败：{s.error}</small> : null}
                    </div>
                    <div className="tv-sub-actions">
                      <button
                        type="button"
                        className={`tv-toggle${s.enabled ? ' on' : ''}`}
                        data-tv-focus
                        onClick={() => void toggleSub(s.id, !s.enabled)}
                      >
                        {s.enabled ? '已启用' : '已停用'}
                      </button>
                      <button
                        type="button"
                        className="tv-btn small danger"
                        data-tv-focus
                        onClick={() => openDeleteConfirm(s.id, s.name || s.url)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {health || runtime || healthErr || checking ? (
            <div className="tv-health-panel">
              <b>站点体检</b>
              {runtime ? (
                <small>
                  运行时：Java Spider {runtime.java.ok ? `可用 (${runtime.java.backend || 'android'})` : `不可用${runtime.java.error ? `（${runtime.java.error}）` : ''}`}；
                  Python {runtime.python.ok ? '可用' : '不可用'}；JS {runtime.js.ok ? '可用' : '不可用'}
                </small>
              ) : null}
              {health ? (
                <>
                  <small>
                    可用 {health.filter((x) => x.ok).length} / 共 {health.length} 站点（CMS / 网页规则 / Java Spider）
                  </small>
                  {health.map((h) => (
                    <small key={h.id} className={h.ok ? 'ok' : 'bad'}>
                      {h.ok ? '✓' : '✗'} {h.name}
                      {h.kind ? ` · ${h.kind}` : ''} · {h.ms}ms
                      {h.runtime ? ` · ${h.runtime}` : ''}
                      {h.error ? ` · ${h.error}` : ''}
                    </small>
                  ))}
                </>
              ) : null}
              {healthErr ? <small className="bad">{healthErr}</small> : null}
            </div>
          ) : null}

          <div className="tv-sub-guide">
            <div>
              <b>订阅源与设置填写说明</b>
              <p>
                设置页里所有需要打字的输入项（TMDB Key、订阅地址、订阅名称）都改由手机扫码填写：遥控器选中任意输入框或「扫码填写」会弹出二维码，手机在同一页填完并保存，电视自动写入设置并添加订阅。支持苹果 CMS、M3U、TVBox 与直播源；添加后如果首页或搜索没有内容，点右上角「同步全部订阅」再拉一次片单。
              </p>
            </div>
            <div className="tv-sub-guide-steps">
              <span><i>1</i>遥控器选中输入框，弹出二维码</span>
              <span><i>2</i>手机扫码，同页填写全部设置并保存</span>
              <span><i>3</i>回电视点「同步全部订阅」</span>
            </div>
          </div>
        </section>

        <section className="tv-settings-section tv-settings-about tv-about">
          <div className="tv-section-head">
            <span>关于</span>
          </div>
          <div className="tv-about-line">
            <b>MovieSMX TV</b>
            <span>版本 {info?.version || '1.3.5'}</span>
            <span>独立电视端包名：cn.sunmanxu.moviesmx.tv</span>
          </div>
        </section>
      </div>

      {qrOpen ? (
        <div className="tv-modal-mask" onClick={closeQr}>
          <div
            className="tv-modal tv-qr-modal"
            role="dialog"
            aria-modal="true"
            aria-label="手机扫码填写设置"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tv-qr-code">
              {qrStarting ? (
                <div className="tv-qr-loading">二维码生成中…</div>
              ) : qrImg && !qrError && !qrExpired ? (
                <img src={qrImg} alt="手机扫码填写设置二维码" />
              ) : (
                <div className="tv-qr-placeholder">
                  <Icon name="qr" size={72} />
                </div>
              )}
            </div>
            <div className="tv-qr-info">
              <span className="tv-qr-eyebrow">MOVIESMX · 手机扫码填写</span>
              <h2>{qrExpired ? '二维码已过期' : qrError ? '扫码填写不可用' : '手机填写 · 电视设置'}</h2>
              {qrStarting ? (
                <p className="tv-qr-desc">正在准备扫码页面…</p>
              ) : qrError ? (
                <p className="tv-qr-desc error">{qrError}</p>
              ) : qrExpired ? (
                <p className="tv-qr-desc">二维码有效期为 10 分钟，请重新生成后再扫一次。</p>
              ) : (
                <p className="tv-qr-desc">
                  手机连接同一 Wi-Fi，用相机或浏览器扫码；在同一个页面里填写 TMDB Key、订阅地址和名称，点「保存到电视」后会自动保存并添加订阅。
                </p>
              )}
              {qrUrl && !qrError && !qrExpired ? <div className="tv-qr-url">{qrUrl}</div> : null}
              {!qrStarting && !qrError && !qrExpired ? (
                <div className={`tv-qr-status${qrTip ? ' ok' : ''}`}>
                  <i />
                  {qrTip || '等待手机填写并保存…'}
                </div>
              ) : null}
              <div className="tv-qr-actions">
                {qrError || qrExpired ? (
                  <button type="button" className="tv-btn primary" data-tv-focus onClick={() => void openQr()}>
                    重新生成
                  </button>
                ) : null}
                <button
                  ref={qrCloseRef}
                  type="button"
                  className="tv-btn"
                  data-tv-focus
                  data-tv-default="1"
                  onClick={closeQr}
                >
                  {qrError || qrExpired ? '关闭' : '关闭扫码'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {pendingDelete ? (
        <div className="tv-modal-mask" onClick={closeDeleteConfirm}>
          <div
            className="tv-modal tv-confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-label="删除订阅源"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tv-confirm-title">删除订阅源？</div>
            <p className="tv-confirm-desc">
              将从电视移除「{pendingDelete.name}」。需要恢复时重新扫码添加或同步即可。
            </p>
            <div className="tv-confirm-actions">
              <button
                ref={confirmCancelRef}
                type="button"
                className="tv-btn"
                data-tv-focus
                data-tv-default="1"
                onClick={closeDeleteConfirm}
              >
                取消
              </button>
              <button type="button" className="tv-btn danger" data-tv-focus onClick={confirmDelete}>
                删除
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}