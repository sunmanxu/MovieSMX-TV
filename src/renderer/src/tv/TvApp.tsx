import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { HashRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '@/store'
import { Icon } from '@/components/Icon'
import logo64 from '@/assets/logo-64.png'
import marvelLogo from '@/assets/marvel-logo.svg'
import dcLogo from '@/assets/dc-logo.svg'
import { useTvRemote } from './tvFocus'
import { installTvFocusRing } from './tvFocusRing'
import { TvHome } from './TvHome'
import { TvSearch } from './TvSearch'
import { TvHistory } from './TvHistory'
import { TvLive } from './TvLive'
import { TvLivePlayer } from './TvLivePlayer'
import { TvIpPage } from './TvIpPage'
import { TvDetail } from './TvDetail'
import { TvSettings } from './TvSettings'

const Player = lazy(() => import('@/pages/Player').then((m) => ({ default: m.Player })))
const Downloads = lazy(() => import('@/pages/Downloads').then((m) => ({ default: m.Downloads })))

const NAV: {
  to: string
  label: string
  icon?: string
  logo?: 'marvel' | 'dc'
  match: (p: string) => boolean
}[] = [
  { to: '/', label: '首页', icon: 'home', match: (p) => p === '/' },
  { to: '/search', label: '搜索', icon: 'search', match: (p) => p.startsWith('/search') },
  { to: '/history', label: '历史', icon: 'clock', match: (p) => p.startsWith('/history') },
  { to: '/downloads', label: '下载', icon: 'download', match: (p) => p.startsWith('/downloads') },
  { to: '/live', label: '直播', icon: 'broadcast', match: (p) => p.startsWith('/live') },
  { to: '/marvel', label: '漫威', logo: 'marvel', match: (p) => p === '/marvel' },
  { to: '/dc', label: 'DC', logo: 'dc', match: (p) => p === '/dc' },
  { to: '/settings', label: '设置', icon: 'settings', match: (p) => p === '/settings' }
]

function TvLayout(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const toastText = useStore((s) => s.toast)
  const inPlayer = /^\/(play\/|live\/play)/.test(location.pathname)
  const inDetail = location.pathname.startsWith('/detail/')
  const isHome = location.pathname === '/'
  const pathRef = useRef(location.pathname)
  pathRef.current = location.pathname
  const [lite, setLite] = useState<boolean>(() => {
    try {
      return localStorage.getItem('moviesmx.tv.lite') === '1'
    } catch {
      return false
    }
  })
  const toggleLite = (): void => {
    setLite((v) => {
      const next = !v
      try {
        localStorage.setItem('moviesmx.tv.lite', next ? '1' : '0')
      } catch {
        /* 隐私模式下无法持久化也不影响当前切换 */
      }
      return next
    })
  }

  useTvRemote()
  // 全局单层悬浮焦点框：跟随当前焦点元素，替代每个元素自己 :focus 上的 box-shadow + scale
  useEffect(() => installTvFocusRing(), [])

  // 换页后回到顶部，并把焦点交给页面里的默认按钮
  useEffect(() => {
    window.scrollTo(0, 0)
    const main = document.querySelector<HTMLElement>('.tv-main')
    if (main) main.scrollTop = 0
    const scroller = document.querySelector<HTMLElement>('.tv-scroll')
    if (scroller) scroller.scrollTop = 0
  }, [location.pathname])

  // 已在首页时再次选中顶栏「首页」：直接把整页拉回最顶，保留 Hero 完整可读
  const onNavClick = (to: string): void => {
    if (location.pathname === to) {
      const main = document.querySelector<HTMLElement>('.tv-main')
      if (main) main.scrollTop = 0
      return
    }
    navigate(to)
  }

  useEffect(() => {
    const back = (): string => {
      const ev = new CustomEvent('mx:back', { cancelable: true })
      window.dispatchEvent(ev)
      if (ev.defaultPrevented) return '1'
      const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
      if (idx > 0) {
        navigate(-1)
        return '1'
      }
      if (pathRef.current !== '/') {
        navigate('/', { replace: true })
        return '1'
      }
      return '0'
    }
    ;(window as unknown as { __mxBack?: () => string }).__mxBack = back
    return () => {
      delete (window as unknown as { __mxBack?: () => string }).__mxBack
    }
  }, [navigate])

  return (
    <div className={`tv-app${inPlayer ? ' is-player' : ''}${inDetail ? ' is-detail' : ''}${lite ? ' tv-lite' : ''}`}>
      {!inPlayer && !inDetail ? (
        <header className="tv-header">
          <div className="tv-brand" aria-hidden="true">
            <img src={logo64} alt="" />
            <span>MovieSMX</span>
            <em>TV</em>
          </div>
          {isHome ? (
            <button
              type="button"
              className={`tv-lite-toggle${lite ? ' active' : ''}`}
              data-tv-focus
              aria-pressed={lite}
              title="精简模式：关闭首页大图背景、自动轮播与后台海报预加载"
              onClick={toggleLite}
            >
              <Icon name="sparkle" size={18} />
              <span>{lite ? '精简模式 · 开' : '精简模式'}</span>
            </button>
          ) : null}
          <nav className="tv-nav" aria-label="主导航">
            {NAV.map((item) => {
              const active = item.match(location.pathname)
              return (
                <button
                  key={item.to}
                  type="button"
                  className={`tv-nav-item${active ? ' active' : ''}${item.logo ? ' has-logo' : ''}`}
                  data-tv-focus
                  aria-label={item.label}
                  title={item.label}
                  onClick={() => onNavClick(item.to)}
                >
                  {item.logo === 'marvel' ? (
                    <span className="tv-nav-logo is-marvel">
                      <img src={marvelLogo} alt="" />
                    </span>
                  ) : item.logo === 'dc' ? (
                    <span className="tv-nav-logo is-dc">
                      <img src={dcLogo} alt="" />
                    </span>
                  ) : (
                    <Icon name={item.icon ?? 'home'} size={18} />
                  )}
                  {item.logo ? null : <span>{item.label}</span>}
                </button>
              )
            })}
          </nav>
        </header>
      ) : null}

      <main className="tv-main">
        <Suspense fallback={<div className="tv-loading"><span className="spin" /></div>}>
          <Routes>
            <Route path="/" element={<TvHome lite={lite} />} />
            <Route path="/search" element={<TvSearch />} />
            <Route path="/history" element={<TvHistory />} />
            <Route path="/downloads" element={<Downloads />} />
            <Route path="/live" element={<TvLive />} />
            <Route path="/live/play" element={<TvLivePlayer />} />
            <Route path="/marvel" element={<TvIpPage owner="marvel" />} />
            <Route path="/dc" element={<TvIpPage owner="dc" />} />
            <Route path="/detail/:siteId/:vodId" element={<TvDetail />} />
            <Route path="/play/:siteId/:vodId/:line/:ep" element={<Player />} />
            <Route path="/settings" element={<TvSettings />} />
            <Route path="*" element={<TvHome lite={lite} />} />
          </Routes>
        </Suspense>
        {/* 焦点环挂载层：放在 .tv-main 滚动内容里，页面滚动时环跟着内容一起移动 */}
        <div className="tv-focus-ring-host" aria-hidden="true" />
      </main>
      {toastText ? <div className="toast tv-toast">{toastText}</div> : null}
    </div>
  )
}

export function TvApp(): JSX.Element {
  return (
    <HashRouter>
      <TvLayout />
    </HashRouter>
  )
}