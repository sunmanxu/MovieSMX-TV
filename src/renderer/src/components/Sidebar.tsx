import { NavLink, useLocation } from 'react-router-dom'
import { useStore } from '@/store'
import { SLIM } from '@/lib/slim'
import { Icon } from './Icon'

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

export function Sidebar(): JSX.Element {
  const favorites = useStore((s) => s.favorites)
  const path = useLocation().pathname

  return (
    <aside className="sidebar">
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
            <Icon name={item.icon} size={16} />
            <span>{item.label}</span>
            {item.to === '/library' && favorites.length ? (
              <span className="nav-count">{favorites.length}</span>
            ) : null}
          </NavLink>
        ))}
      </nav>
    </aside>
  )
}
