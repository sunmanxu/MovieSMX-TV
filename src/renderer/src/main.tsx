// 垫片必须在所有组件之前加载：老 WebView 缺 replaceChildren 会直接让播放页崩
import './polyfills'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import './styles/app.css'
import './styles/tablet.css'
import './styles/tv.css'
import { bootstrap } from '@native/bootstrap'

async function start(): Promise<void> {
  // 先把 window.api 填好、三个 JSON 读进内存，再渲染页面
  await bootstrap()
  const root = document.getElementById('root')
  if (root) ReactDOM.createRoot(root).render(<App />)
}

void start()
