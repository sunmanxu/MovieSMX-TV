import { Suspense, lazy, useEffect } from 'react'
import { HashRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { Sidebar } from '@/components/Sidebar'
import { TopBar } from '@/components/TopBar'
import { WinBar } from '@/components/WinBar'
import { CloseConfirm } from '@/components/CloseConfirm'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { Detail } from '@/pages/Detail'
import { Categories, warmCategoryFeeds } from '@/pages/Categories'
import { Continue } from '@/pages/Continue'
import { Library } from '@/pages/Library'
import { Search } from '@/pages/Search'
import { Settings } from '@/pages/Settings'
import { armFocusRestore, focusFirstIfWeak, initTvNav, invalidateFocusCache } from '@/lib/tvnav'
import { init, useStore } from '@/store'

/*
 * 播放页单独切一个 chunk。
 * artplayer + hls.js 一起占了主包六成，而它只在点开片子以后才用得到；
 * 32 位 WebView 上启动时少解析这 600KB，首页出来的时间差不多能砍一半。
 */
const Player = lazy(() => import('@/pages/Player').then((m) => ({ default: m.Player })))

function Layout(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const toastText = useStore((s) => s.toast)
  const inPlayer = /^\/play\//.test(location.pathname)

  // 遥控器焦点：接管原生按键，切页面后把焦点落到第一个可点元素上
  useEffect(() => initTvNav(), [])
  useEffect(() => {
    invalidateFocusCache()
    /*
     * 换页先回顶：不然从列表深处点进来，详情页会停在半截，标题和海报全在屏幕外。
     * 必须直接写 scrollTop——.app-content 上有 scroll-behavior:smooth，
     * scrollTo 是「一动画就往回滚」，跟随后 ensureVisible 的微调打架，
     * 最后会停在离顶一百多像素的地方，标题正好被顶栏切掉。
     */
    const scroller = document.querySelector<HTMLElement>('.app-content')
    if (scroller) scroller.scrollTop = 0
    // 换页后的 4 秒内允许按身份把上一页那张卡/按钮接回来（返回列表时不跳回第一张）
    armFocusRestore()
    const timers = [240, 1000, 2000, 3400].map((ms) =>
      window.setTimeout(() => {
        invalidateFocusCache()
        focusFirstIfWeak(true)
      }, ms)
    )
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [location.pathname])

  // 开机就把五个分类的首屏摸进内存，切过去不用等
  useEffect(() => {
    warmCategoryFeeds()
  }, [])

  // 鼠标侧键：上侧键后退、下侧键前进。
  // 首页时 history.state.idx 是 0，后退直接忽略，不会退到空白页；
  // 已经最新时前进是 no-op（history 库自己处理越界）。
  useEffect(() => {
    return window.api.win.onMouseNav((dir) => {
      const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
      if (dir === 'back') {
        if (idx > 0) navigate(-1)
        return
      }
      navigate(1)
    })
  }, [navigate])

  return (
    <div className={`app${inPlayer ? ' app-player' : ''}`}>
      {!inPlayer ? <Sidebar /> : null}
      <main className="app-main">
        {!inPlayer ? <TopBar /> : null}
        <div className="app-content">
          <ErrorBoundary resetKey={location.pathname + location.search}>
            <Suspense fallback={<div className="page" />}>
              <Routes>
                <Route path="/" element={<Categories />} />
                <Route path="/categories" element={<Categories />} />
                <Route path="/continue" element={<Continue />} />
                <Route path="/search" element={<Search />} />
                <Route path="/detail/:siteId/:vodId" element={<Detail />} />
                <Route path="/play/:siteId/:vodId/:line/:ep" element={<Player />} />
                <Route path="/library" element={<Library />} />
                <Route path="/settings" element={<Settings />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      <WinBar />
      <CloseConfirm />
      {toastText ? <div className="toast">{toastText}</div> : null}
    </div>
  )
}

export function App(): JSX.Element {
  useEffect(() => {
    void init()
  }, [])

  return (
    <HashRouter>
      <Layout />
    </HashRouter>
  )
}
