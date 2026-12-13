import { NavLink, useLocation } from 'react-router-dom'
import { useStore } from '@/store'
import { SLIM } from '@/lib/slim'
import { Icon } from './Icon'
import logo64 from '@/assets/logo-64.png'
import logo128 from '@/assets/logo-128.png'

/** 电视版只留四件事：首页找片、继续观看、收藏、设置。直播和豆瓣在 SLIM 里关掉了 */
const NAV = [
  { to: '/', label: '首页', icon: 'home' as const, end: true },
  { to: '/continue', label: '继续观看', icon: 'continue' as const },
  { to: '/live', label: '电视直播', icon: 'live' as const, on: SLIM.live },
  { to: '/library', label: '收藏', icon: 'star' as const, on: true },
  { to: '/douban', label: '豆瓣', icon: 'douban' as const, on: SLIM.doubanPage },
  { to: '/settings', label: '设置', icon: 'settings' as const, on: true }
].filter((i) => i.on !== false)

/** 详情页、搜索结果算「首页」那一路，导航别丢了选中态 */
const AS_HOME = [/^\/detail\//, /^\/search/, /^\/play\//, /^\/categories/]

/** 平板端自己的仓库，不是桌面版的 MovieSMX */
const REPO = 'https://github.com/sunmanxu/MovieSMX-Android-HD'

export function Sidebar(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const favorites = useStore((s) => s.favorites)
  const path = useLocation().pathname
  const siteCount = subs.filter((s) => s.enabled).reduce((n, s) => n + s.sites.length, 0)

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <button
          type="button"
          className="logo-btn"
          title="在浏览器里打开平板版 GitHub 仓库"
          aria-label="打开 MovieSMX 平板版的 GitHub 仓库"
          onClick={() => void window.api.openExternal(REPO)}
        >
          <img src={logo64} srcSet={`${logo64} 1x, ${logo128} 2x`} alt="MovieSMX" draggable={false} />
        </button>
        <div className="brand-text">
          <div className="brand-name">MovieSMX</div>
          <div className="brand-sub">{siteCount} 个站点在线</div>
        </div>
      </div>

      <nav className="sidebar-nav">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => {
              const hit = isActive || (item.to === '/' && AS_HOME.some((re) => re.test(path)))
              return `nav-item${hit ? ' active' : ''}`
            }}
          >
            <Icon name={item.icon} size={17} />
            <span>{item.label}</span>
            {item.to === '/library' && favorites.length ? (
              <span className="nav-count">{favorites.length}</span>
            ) : null}
          </NavLink>
        ))}
      </nav>

      <div className="sidebar-foot">自研版 · 只做搜片 / 播片 / 续播</div>
    </aside>
  )
}
