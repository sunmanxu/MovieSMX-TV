import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { HashRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { init, useStore } from '@/store'
import { restoreDownloaded, restorePartial } from '@native/appUpdate'
import { Icon } from '@/components/Icon'
import logo64 from '@/assets/logo-64.png'
import { cancelTvScrollAnimations, focusFirstTv, focusInScope, focusTvElement, useTvRemote } from './tvFocus'
import { installTvFocusRing } from './tvFocusRing'
import {
  captureViewSnapshot,
  claimRestore,
  findFocusTarget,
  getViewSnapshot,
  noteFocus,
  setActiveViewKey
} from './tvViewMemory'
import {
  consumePlayerExitTarget,
  isPlayerPath,
  rememberNonPlayerPath
} from './tvReturn'
import { TvHome } from './TvHome'
import { TvCategory } from './TvCategory'
import { TvSearch } from './TvSearch'
import { TvEmby } from './TvEmby'
import { TvHistory } from './TvHistory'
import { TvLive } from './TvLive'
import { TvLivePlayer } from './TvLivePlayer'
import { TvIpPage } from './TvIpPage'
import { TvDetail } from './TvDetail'
import { TvSettings } from './TvSettings'
import { TvVersionChip } from './TvUpdate'

const Player = lazy(() => import('@/pages/Player').then((m) => ({ default: m.Player })))
const Downloads = lazy(() => import('@/pages/Downloads').then((m) => ({ default: m.Downloads })))
const DirectPlayer = lazy(() => import('@/pages/DirectPlayer').then((m) => ({ default: m.DirectPlayer })))

const NAV: {
  to: string
  label: string
  icon?: string
  match: (p: string) => boolean
}[] = [
  { to: '/', label: '首页', icon: 'home', match: (p) => p === '/' },
  { to: '/categories', label: '分类', icon: 'grid', match: (p) => p.startsWith('/categories') },
  { to: '/search', label: '搜索', icon: 'search', match: (p) => p.startsWith('/search') },
  { to: '/live', label: '直播', icon: 'broadcast', match: (p) => p.startsWith('/live') },
  { to: '/settings', label: '设置', icon: 'settings', match: (p) => p === '/settings' }
]

const MORE_LINKS: {
  to: string
  label: string
  icon?: string
  match: (p: string) => boolean
}[] = [
  { to: '/history', label: '历史', icon: 'clock', match: (p) => p.startsWith('/history') },
  { to: '/downloads', label: '下载', icon: 'download', match: (p) => p.startsWith('/downloads') },
  { to: '/emby', label: 'Emby', icon: 'play-circle', match: (p) => p.startsWith('/emby') }
]

function TvLayout(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const toastText = useStore((s) => s.toast)
  const inPlayer = /^\/(play\/|local-play\/|live\/play|direct$)/.test(location.pathname)
  const inDetail = location.pathname.startsWith('/detail/')
  // 播放页返回兜底：记住进入播放页前最后停留的页面
  if (!isPlayerPath(location.pathname)) rememberNonPlayerPath(location.pathname + location.search)
  const pathRef = useRef(location.pathname)
  pathRef.current = location.pathname
  const [scrolled, setScrolled] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const moreBtnRef = useRef<HTMLButtonElement>(null)
  const morePanelRef = useRef<HTMLDivElement>(null)
  const locationKeyRef = useRef(location.key)
  locationKeyRef.current = location.key
  // 渲染阶段同步当前路由 key：焦点/点击快照要归属到正确的历史记录
  setActiveViewKey(location.key)
  const moreActive = MORE_LINKS.some((item) => item.match(location.pathname))

  useTvRemote()
  // TV 端也要初始化 store：版本号、设置、订阅等页面都读这里
  useEffect(() => {
    void init()
  }, [])
  // 上次下载完成/暂停的更新状态在冷启动后挂回来（TV 版独立于手机端 App.tsx）
  useEffect(() => {
    void restoreDownloaded().then(() => restorePartial())
  }, [])
  // 全局单层悬浮焦点框：跟随当前焦点元素，替代每个元素自己 :focus 上的 box-shadow + scale
  useEffect(() => installTvFocusRing(), [])

  // 离开任一页面前（点击按钮 / 按返回）拍一份视图快照：滚动位置 + 泳道横向位置 + 焦点项
  useEffect(() => {
    const onClick = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (!target) return
      const actionable = target.closest<HTMLElement>('button, a, [role="menuitem"]')
      if (!actionable) return
      captureViewSnapshot(locationKeyRef.current, actionable)
    }
    const onFocusIn = (e: FocusEvent): void => {
      noteFocus(e.target instanceof HTMLElement ? e.target : null)
    }
    document.addEventListener('click', onClick, true)
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('focusin', onFocusIn, true)
    }
  }, [])

  // 换页后：新页面回到顶部并收起「更多」菜单；若是从历史返回（有视图快照），保留内容滚动位置交给恢复逻辑
  useEffect(() => {
    setMoreOpen(false)
    cancelTvScrollAnimations()
    const snap = getViewSnapshot(location.key)
    if (!snap) {
      window.scrollTo(0, 0)
      const main = document.querySelector<HTMLElement>('.tv-main')
      if (main) main.scrollTop = 0
      const scroller = document.querySelector<HTMLElement>('.tv-scroll')
      if (scroller) scroller.scrollTop = 0
      setScrolled(false)
    }
  }, [location.pathname, location.search, location.key])

  // 非首页页面返回时：恢复主内容滚动位置与之前的焦点（首页由 TvHome 等泳道挂载后自行恢复）
  useEffect(() => {
    const snap = getViewSnapshot(location.key)
    if (!snap) return
    if (location.pathname === '/') return
    const main = document.querySelector<HTMLElement>('.tv-main')
    const applyScroll = (): void => {
      if (location.pathname === '/' || !main) return
      main.scrollTop = snap.mainTop
      setScrolled(main.scrollTop > 24)
    }
    const raf = window.requestAnimationFrame(() => {
      applyScroll()
      window.requestAnimationFrame(applyScroll)
    })
    let tries = 0
    let timer = 0
    if (!snap.focus) {
      claimRestore(location.key)
      const t = window.setTimeout(applyScroll, 80)
      return () => {
        window.cancelAnimationFrame(raf)
        window.clearTimeout(t)
      }
    }
    const tryRestore = (): void => {
      const el = findFocusTarget(snap.focus)
      if (el) {
        claimRestore(location.key)
        applyScroll()
        focusTvElement(el)
        return
      }
      tries++
      if (tries < 10) {
        timer = window.setTimeout(tryRestore, 70)
        return
      }
      claimRestore(location.key)
      focusFirstTv()
      applyScroll()
    }
    timer = window.setTimeout(tryRestore, 70)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [location.key, location.pathname])

  // 打开「更多」后把焦点送进面板第一项；关闭后由返回键/选中项逻辑决定焦点落点
  useEffect(() => {
    if (!moreOpen) return
    const timer = window.setTimeout(() => {
      const panel = morePanelRef.current
      if (panel) focusInScope(panel, '[data-tv-focus]', '[data-tv-default]')
    }, 30)
    return () => window.clearTimeout(timer)
  }, [moreOpen])

  // 播放页点左上角返回后，若历史退回的并非进入播放页前的页面（例如旧播放记录/其他片子），
  // 立即替换回真正的来源页，保证用户看到的就是进入播放前的界面
  useEffect(() => {
    if (inPlayer) return
    const target = consumePlayerExitTarget()
    if (!target) return
    const current = location.pathname + location.search
    if (current !== target) navigate(target, { replace: true })
  }, [inPlayer, location.pathname, location.search, navigate])

  // 首页等内容向下滚动后给顶栏加实色背景，避免海报/按钮从透明顶栏下面透出来
  useEffect(() => {
    const main = document.querySelector<HTMLElement>('.tv-main')
    if (!main) return
    const onScroll = (): void => setScrolled(main.scrollTop > 24)
    onScroll()
    main.addEventListener('scroll', onScroll, { passive: true })
    return () => main.removeEventListener('scroll', onScroll)
  }, [])

  // 已在首页时再次选中顶栏「首页」：直接把整页拉回最顶，保留 Hero 完整可读
  const onNavClick = (to: string): void => {
    setMoreOpen(false)
    if (location.pathname === to) {
      cancelTvScrollAnimations()
      const main = document.querySelector<HTMLElement>('.tv-main')
      if (main) main.scrollTop = 0
      return
    }
    navigate(to)
  }

  const onMoreClick = (): void => {
    setMoreOpen((v) => !v)
  }

  const onMoreNav = (to: string): void => {
    setMoreOpen(false)
    if (location.pathname === to) {
      cancelTvScrollAnimations()
      const main = document.querySelector<HTMLElement>('.tv-main')
      if (main) main.scrollTop = 0
      window.setTimeout(() => moreBtnRef.current?.focus(), 30)
      return
    }
    navigate(to)
  }

  useEffect(() => {
    const back = (): string => {
      // 冷启动品牌开场还在播：返回键只跳过开场，不退出 App
      if (document.documentElement.classList.contains('tv-intro-on')) {
        window.dispatchEvent(new Event('mx:tv-intro-skip'))
        return '1'
      }
      if (moreOpen) {
        setMoreOpen(false)
        window.setTimeout(() => moreBtnRef.current?.focus(), 30)
        return '1'
      }
      const ev = new CustomEvent('mx:back', { cancelable: true })
      window.dispatchEvent(ev)
      if (ev.defaultPrevented) return '1'
      const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
      if (idx > 0) {
        captureViewSnapshot(locationKeyRef.current)
        navigate(-1)
        return '1'
      }
      if (pathRef.current !== '/') {
        captureViewSnapshot(locationKeyRef.current)
        navigate('/', { replace: true })
        return '1'
      }
      return '0'
    }
    ;(window as unknown as { __mxBack?: () => string }).__mxBack = back
    return () => {
      delete (window as unknown as { __mxBack?: () => string }).__mxBack
    }
  }, [navigate, moreOpen])

  return (
    <div className={`tv-app${inPlayer ? ' is-player' : ''}${inDetail ? ' is-detail' : ''}`}>
      {!inPlayer && !inDetail ? (
        <header className={`tv-header${scrolled ? ' is-scrolled' : ''}`}>
          <div className="tv-brand" aria-hidden="true">
            <img src={logo64} alt="" />
            <span>MovieSMX</span>
            <em>TV</em>
          </div>
          <div className="tv-header-right">
            <TvVersionChip />
            <nav className="tv-nav" aria-label="主导航">
              {NAV.map((item) => {
                const active = item.match(location.pathname)
                return (
                  <button
                    key={item.to}
                    type="button"
                    className={`tv-nav-item${active ? ' active' : ''}`}
                    data-tv-focus
                    data-tv-remember={`nav:${item.to}`}
                    aria-label={item.label}
                    title={item.label}
                    onClick={() => onNavClick(item.to)}
                  >
                    <Icon name={item.icon ?? 'home'} size={18} />
                    <span>{item.label}</span>
                  </button>
                )
              })}
              <button
                ref={moreBtnRef}
                type="button"
                className={`tv-nav-item tv-more-trigger${moreOpen || moreActive ? ' active' : ''}`}
                data-tv-focus
                data-tv-remember="nav:more"
                aria-label="更多"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                title="更多"
                onClick={onMoreClick}
              >
                <Icon name="more" size={18} />
                <span>更多</span>
              </button>
            </nav>
          </div>
          {moreOpen ? (
            <div
              ref={morePanelRef}
              className="tv-more-panel"
              role="menu"
              aria-label="更多功能"
            >
              <div className="tv-more-grid">
                {MORE_LINKS.map((item, i) => {
                  const active = item.match(location.pathname)
                  return (
                    <button
                      key={item.to}
                      type="button"
                      role="menuitem"
                      className={`tv-more-item${active ? ' active' : ''}`}
                      data-tv-focus
                      {...(i === 0 ? { 'data-tv-default': '1' } : {})}
                      onClick={() => onMoreNav(item.to)}
                    >
                      <Icon name={item.icon ?? 'grid'} size={17} />
                      <span>{item.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}
        </header>
      ) : null}

      <main className="tv-main">
        <Suspense fallback={<div className="tv-loading"><span className="spin" /></div>}>
          <Routes>
            <Route path="/" element={<TvHome />} />
            <Route path="/categories" element={<TvCategory />} />
            <Route path="/search" element={<TvSearch />} />
            <Route path="/emby" element={<TvEmby />} />
            <Route path="/history" element={<TvHistory />} />
            <Route path="/downloads" element={<Downloads />} />
            <Route path="/live" element={<TvLive />} />
            <Route path="/live/play" element={<TvLivePlayer />} />
            <Route path="/marvel" element={<TvIpPage owner="marvel" />} />
            <Route path="/dc" element={<TvIpPage owner="dc" />} />
            <Route path="/detail/:siteId/:vodId" element={<TvDetail />} />
            <Route path="/play/:siteId/:vodId/:line/:ep" element={<Player />} />
            <Route path="/local-play/:ep" element={<Player />} />
            <Route path="/direct" element={<DirectPlayer />} />
            <Route path="/settings" element={<TvSettings />} />
            <Route path="*" element={<TvHome />} />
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