import { lazy, Suspense, useEffect, useRef } from 'react'
import { HashRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '@/store'
import { Icon } from '@/components/Icon'
import logo64 from '@/assets/logo-64.png'
import marvelLogo from '@/assets/marvel-logo.svg'
import dcLogo from '@/assets/dc-logo.svg'
import { useTvRemote } from './tvFocus'
import { TvHome } from './TvHome'
import { TvSearch } from './TvSearch'
import { TvHistory } from './TvHistory'
import { TvLive } from './TvLive'
import { TvLivePlayer } from './TvLivePlayer'
import { TvIpPage } from './TvIpPage'
import { TvDetail } from './TvDetail'
import { TvSettings } from './TvSettings'

const Player = lazy(() => import('@/pages/Player').then((m) => ({ default: m.Player })))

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
  const pathRef = useRef(location.pathname)
  pathRef.current = location.pathname

  useTvRemote()

  // 换页后回到顶部，并把焦点交给页面里的默认按钮
  useEffect(() => {
    window.scrollTo(0, 0)
    const scroller = document.querySelector<HTMLElement>('.tv-scroll')
    if (scroller) scroller.scrollTop = 0
  }, [location.pathname])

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
    <div className={`tv-app${inPlayer ? ' is-player' : ''}${inDetail ? ' is-detail' : ''}`}>
      {!inPlayer && !inDetail ? (
        <header className="tv-header">
          <button type="button" className="tv-brand" data-tv-focus onClick={() => navigate('/')}>
            <img src={logo64} alt="" />
            <span>MovieSMX</span>
            <em>TV</em>
          </button>
          <nav className="tv-nav" aria-label="主导航">
            {NAV.map((item) => {
              const active = item.match(location.pathname)
              return (
                <button
                  key={item.to}
                  type="button"
                  className={`tv-nav-item${active ? ' active' : ''}${item.logo ? ' has-logo' : ''}`}
                  data-tv-focus
                  data-tv-default={item.to === '/' && location.pathname === '/' ? '1' : undefined}
                  aria-label={item.label}
                  title={item.label}
                  onClick={() => navigate(item.to)}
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
            <Route path="/" element={<TvHome />} />
            <Route path="/search" element={<TvSearch />} />
            <Route path="/history" element={<TvHistory />} />
            <Route path="/live" element={<TvLive />} />
            <Route path="/live/play" element={<TvLivePlayer />} />
            <Route path="/marvel" element={<TvIpPage owner="marvel" />} />
            <Route path="/dc" element={<TvIpPage owner="dc" />} />
            <Route path="/detail/:siteId/:vodId" element={<TvDetail />} />
            <Route path="/play/:siteId/:vodId/:line/:ep" element={<Player />} />
            <Route path="/settings" element={<TvSettings />} />
            <Route path="*" element={<TvHome />} />
          </Routes>
        </Suspense>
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