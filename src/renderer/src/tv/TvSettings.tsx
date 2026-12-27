import { useEffect, useState } from 'react'
import { Icon } from '@/components/Icon'
import { addSub, loadSubs, removeSub, syncAll, toast, toggleSub, updateSettings, useStore } from '@/store'
import { focusFirstTv } from './tvFocus'

export function TvSettings(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const settings = useStore((s) => s.settings)
  const info = useStore((s) => s.info)
  const syncing = useStore((s) => s.syncing)
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [tmdbKey, setTmdbKey] = useState(settings.tmdbKey ?? '')

  useEffect(() => {
    void loadSubs()
    focusFirstTv()
  }, [])

  useEffect(() => {
    setTmdbKey(settings.tmdbKey ?? '')
  }, [settings.tmdbKey])

  const submit = async (): Promise<void> => {
    const u = url.trim()
    if (!u || busy) return
    setBusy(true)
    try {
      await addSub(u, name.trim() || undefined)
      setUrl('')
      setName('')
    } catch (err) {
      toast(`添加失败：${(err as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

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
        <div className="tv-sub-add">
          <input
            data-tv-focus
            value={tmdbKey}
            placeholder="粘贴 TMDB v3 API Key 或 v4 Read Access Token"
            onChange={(e) => setTmdbKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                updateSettings({ tmdbKey: tmdbKey.trim() })
                toast(tmdbKey.trim() ? 'TMDB Key 已保存，旧背景缓存会自动重新获取' : '已清空 TMDB Key')
              }
            }}
          />
          <button
            type="button"
            className="tv-btn primary small"
            data-tv-focus
            onClick={() => {
              updateSettings({ tmdbKey: tmdbKey.trim() })
              toast(tmdbKey.trim() ? 'TMDB Key 已保存，旧背景缓存会自动重新获取' : '已清空 TMDB Key')
            }}
          >
            保存
          </button>
        </div>
      </section>

      <section className="tv-settings-section tv-settings-subs">
        <div className="tv-section-head">
          <span>订阅源</span>
          <small>{subs.length} 个</small>
        </div>
        <div className="tv-sub-add">
          <input
            data-tv-focus
            data-tv-default="1"
            value={url}
            placeholder="粘贴订阅地址（苹果CMS / M3U / TVBox / 直播源）"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit()
            }}
          />
          <input
            data-tv-focus
            value={name}
            placeholder="名称（可选）"
            onChange={(e) => setName(e.target.value)}
          />
          <button type="button" className="tv-btn primary small" data-tv-focus disabled={busy || !url.trim()} onClick={() => void submit()}>
            {busy ? '添加中…' : '添加订阅'}
          </button>
        </div>

        {!subs.length ? (
          <div className="tv-hint">还没有订阅源。添加后会自动同步片单，首页和搜索才能出内容。</div>
        ) : (
          <div className="tv-sub-list">
            {subs.map((s) => (
              <div className="tv-sub-row" key={s.id}>
                <div className="tv-sub-info">
                  <b>{s.name || s.url}</b>
                  <small>{s.url}</small>
                  <span className={`tv-sub-kind${s.enabled ? '' : ' off'}`}>{s.sourceType || 'cms'}{s.enabled ? '' : ' · 已停用'}</span>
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
                  <button type="button" className="tv-btn small danger" data-tv-focus onClick={() => void removeSub(s.id)}>
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="tv-sub-guide">
          <div>
            <b>订阅源使用说明</b>
            <p>支持苹果 CMS、M3U、TVBox 与直播源。添加后会按订阅地址自动拉取片单；如果首页或搜索没有内容，点右上角「同步全部订阅」再试一次。</p>
          </div>
          <div className="tv-sub-guide-steps">
            <span><i>1</i>粘贴订阅地址</span>
            <span><i>2</i>点击添加订阅</span>
            <span><i>3</i>同步全部订阅</span>
          </div>
        </div>
      </section>

      <section className="tv-settings-section tv-settings-about tv-about">
        <div className="tv-section-head">
          <span>关于</span>
        </div>
        <div className="tv-about-line">
          <b>MovieSMX TV</b>
          <span>版本 {info?.version || '0.1.0'}</span>
          <span>独立电视端包名：cn.sunmanxu.moviesmx.tv</span>
        </div>
      </section>
      </div>
    </div>
  )
}