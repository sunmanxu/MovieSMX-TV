<div align="center">
  <img src="src/renderer/src/assets/logo-64.png" width="88" alt="MovieSMX" />
  <h1>MovieSMX TV</h1>
  <p>面向电视大屏与遥控器的影视聚合播放器</p>
</div>

MovieSMX TV 是 MovieSMX 的 Android 电视端，基于 Capacitor + React + TypeScript 构建，针对电视遥控器、大屏 4:3/16:9 布局和老款 Android TV 的 WebView 做了专门优化。

- 包名：`cn.sunmanxu.moviesmx.tv`
- 电视端使用独立安装包与独立签名，可与手机/平板版同时安装
- 本仓库只负责电视端开发与发布，不包含手机/平板版的发布与更新通道

## 功能概览

### 首页

- **Hero 推荐区**：大图轮播推荐，每 9 秒自动切换下一张；底部 1px 播放进度条实时推进，结束后切换背景；切换前预取并预解码下一张横版背景，减少切换闪烁
- **观影泳道**：继续观看、近期新剧、近期电影、热门电影、热门综艺、热门动漫
- **大卡片布局**：放大卡片尺寸、减少单屏卡片数量，降低电视端绘制压力
- **卡片标题与信息**：片名、集数、年份等信息紧贴片名下方并整体内缩，不与焦点框贴边
- **按焦点窗口挂载**：只保留当前视野附近的卡片，画面外的卡片自动回收，切换泳道时按需恢复
- **顶栏导航**：首页、搜索、历史、下载、直播、漫威、DC、设置，整体靠右对齐

### 遥控器与焦点

- 方向键空间导航：左右移动保持同一行，上下移动跨行；快速连续点击不会跳行或误选整行
- 全局单层焦点环：焦点直接瞬移到目标，卡片跨行切换保留平滑滚动，列表滚动使用短缓动
- 返回键优先关闭浮层 / 抽屉，其次返回上一页，最后回到首页再退出
- 详情页和设置页按大屏可视区域固定排布，避免卡片被裁切或穿出屏幕

### 搜索

- 多站点聚合搜索，支持中文片名、拼音和键盘输入
- **手机扫码输入**：电视与手机连接同一 Wi-Fi，扫描电视上的二维码后在手机浏览器输入片名，电视自动开始搜索
- **语音输入**：电视系统支持语音识别服务时可直接语音搜索
- 搜索历史、候选词补全与本地缓存
- 搜索结果支持筛选与排序

### 影片详情

- 展示海报、片名、年份、地区、类型、演员、简介
- 采用紧凑大屏布局，将关键信息和播放入口集中在首屏，减少上下翻页
- 支持多播放线路、多集选择；线路列表展示线路名称、集数以及已看记录

### 播放器

使用 Artplayer + hls.js 播放 HLS / MP4 等常见片源，针对电视端做了以下优化：

- **遥控器操作**：方向键在播放页控制按钮间移动，确定键执行；播放 / 暂停键可直接控制播放
- **闲置沉浸**：播放页约 3.4 秒无操作后，自动收起顶部片名、底部控制条和按钮选择模式，只保留画面；按任意键或操作遥控器后重新唤出
- **弹幕**：单层 Canvas 渲染，避免大量 DOM 节点造成的卡顿和文字撕裂；支持弹幕开关、弹幕设置和本集弹幕数量显示
- **片源选择**：展示全部线路与片源，自动测速并标注可加载 / 速度 / 失败原因；可播放且速度快的排在前面，已看过的片源带「已看过」标签
- **观看进度**：手动或自动换源保持同一集，并按原进度续播
- **下载**：播放页可将当前剧集加入下载队列，顶栏「下载」查看进度和离线剧集

#### 自动换源策略

当起播失败、解析失败或播放卡顿，播放器会从尚未尝试过的候选中实测并切换到可播线路，而不是固定间隔机械轮换：

1. 起播时从「同站其它线路 + 其它站点」去重取前 8 个候选，并发 3 路探测
2. 探测链路：获取详情 → 解析播放地址 → m3u8 首个分片 Range 16KB 或直链 Range 2KB，结果缓存 90 秒
3. 排序规则：绿色可播 → 检测中 / 未检测 → 不可播；绿色源内按分辨率面积大 → 站点健康度高 → 探测耗时短 → 原顺序
4. 起播准备态（未出画面且未报错）超过 3 秒且存在未试过的绿色可播源时，自动切到第一条未试过的绿色源
5. `video:error`、解析失败、12 秒仍无画面（`readyState < 3`）都会触发兜底换源；前 12 个候选并发 5 路实测，谁先通过就切谁
6. 已出过画面的源如果只是分片慢，12 秒后先宽限一轮；正常播放中的短暂缓冲最多宽限 20 秒，避免误杀慢源
7. 播放中 `waiting` / `stalled` 卡顿：若存在未试过的绿色源，最多再宽限 3 秒，3 秒内没恢复才切换
8. 使用 `Set` 记录本轮已尝试的当前路由与目标路由，同一路由最多自动切一次；换路由、换集或手动刷新时重置机会但保留已尝试记录；出画面或报错后清空，下一次卡顿重新允许自动切换
9. 切换后标题提示「已自动切到可播线路「xxx」」；全部候选尝试失败后才显示错误

### 电视直播

- 内置常用央视直播源（CCTV1~17 等）与公开 IPv4 直播列表
- 支持导入 txt / m3u 格式的直播源订阅
- 直播播放页：上下键换台、左右键音量、OK 键暂停 / 继续，自动记住上次停留的直播分类
- 直播列表支持手动刷新，加载失败时给出提示并可直接前往设置添加源

### 订阅源与设置

- **内置站点**：预置常用苹果 CMS 资源站，开箱即可搜索和播放
- **订阅导入**：支持苹果 CMS（JSON / XML）、M3U、TVBox、直播源；自动识别并解包 Base64、十六进制、AES 等编码的订阅配置
- **订阅体检**：订阅列表显示「可用 X / 共 Y 站点」「跳过 N」及跳过原因
- **片源兼容**：
  - 苹果 CMS JSON / XML 接口
  - TVBox HTML 规则站
  - Java Spider `csp_` 源（通过 Android 原生 Dex 运行时加载 jar）
  - Python `.py` 规则源识别后自动跳过（不内置 Python 运行时）
  - 暂未实现解析接口、Wex / Guard 等专用 `csp_*` 适配器
- **扫码填写**：电视上所有需要键盘输入的项目（TMDB API Key、订阅地址、订阅名称）都通过手机扫码填写；二维码 10 分钟过期，手机保存后电视自动写入设置或添加订阅
- **TMDB API Key（可选）**：填写后首页 Hero 背景优先取 TMDB 原图（1920 起，最高支持 4K）；不填时回退到豆瓣、百度等图源
- **其他设置**：默认弹幕开关、同步全部订阅、关于与版本信息

## 性能与兼容性设计

- **老设备 WebView 兼容**：CSS 构建目标降到 Chrome 83，并在启动时检测 `flex gap` 能力，不支持时切换到静态兜底样式，避免逐节点 JS 修补
- **焦点环单层化**：悬浮焦点框由一个全局节点跟随，不再给每张卡片叠加 `:focus` 的 `box-shadow` + `scale`
- **卡片虚拟化**：首页与分类页只挂载焦点窗口内的卡片，滚出视野即卸载，减少节点数和重绘范围
- **弹幕 Canvas 化**：弹幕统一绘制在单层 Canvas 上，避免数百个 DOM `span` 反复重排导致卡顿和文字撕裂
- **背景预取**：Hero 切换前提前加载下一张背景，避免切图时整屏闪烁
- **精简渲染**：TV 模式只渲染 TV 页面入口，不渲染手机侧栏与手机专用页面

## 技术栈

- [Capacitor 8](https://capacitorjs.com/) + React 18 + Vite 5 + TypeScript
- [Artplayer](https://artplayer.org/) + [hls.js](https://github.com/video-dev/hls.js/)
- `pinyin-pro`（拼音检索）、`qrcode-generator`（扫码输入）
- Android：Android Gradle Plugin 8.13，`minSdk 24`、`targetSdk 36`，电视版支持 `arm64-v8a` 与 `armeabi-v7a`

## 项目结构

```text
src/
├─ renderer/src/
│  ├─ tv/              # 电视端入口、页面、焦点导航、焦点环、扫码/语音与兼容层
│  ├─ pages/           # 共用页面（含 Player 播放器）
│  ├─ styles/          # tv.css 电视端样式与共用样式
│  └─ main.tsx         # TV / 非 TV 入口判定
├─ native/             # 订阅源、直播源、缓存、播放与 Android 桥接
├─ shared/             # 共用类型与模型
└─ types/
android/               # Capacitor Android 工程（发布目标为 tv flavor）
scripts/               # 构建与维护脚本
tools/                 # 辅助工具
```

TV 入口判定规则（`src/renderer/src/main.tsx`）：

- 原生端 `CapApp.getInfo().id === 'cn.sunmanxu.moviesmx.tv'`
- 或浏览器地址带 `?tv=1`
- 或 `localStorage['smx.tv.force'] === '1'`

## 本地开发与构建

### 环境要求

- Node.js 20+
- JDK 21
- Android SDK Platform 36（含 platform-tools）
- 可选：`adb` 用于连接电视调试

### 开发预览

```bash
npm install
npm run dev
```

浏览器中打开 `http://localhost:5173/?tv=1` 即可预览 TV 布局。

### 类型检查与构建

```bash
npm run typecheck
npm run build
```

### 打电视版 APK

Debug 包（一条命令完成前端构建、Capacitor 同步和 Gradle 打包）：

```bash
npm run apk:tv
```

Release 包：

```bash
npm run build
npx cap sync android
cd android
./gradlew.bat assembleTvRelease
```

产物位于 `android/app/build/outputs/apk/tv/`。

安装到电视：

```bash
adb connect <电视IP>:5555
adb install -r android/app/build/outputs/apk/tv/release/app-tv-release.apk
```

> 说明：电视端使用独立签名，签名凭据放在 `android/keystore.properties`（已加入 `.gitignore`，不会提交到仓库）。覆盖安装旧版本时需使用同一份电视 keystore。
>
> 仓库的 Android 工程当前仍保留共用的 `unified` flavor；电视端构建与发布统一使用 `Tv` 任务（`assembleTvDebug` / `assembleTvRelease`），请勿发布 `Unified` 包。

## 版本与发布

- 电视端版本号定义在 `android/app/build.gradle` 的 `tv` product flavor：`versionName` 与 `versionCode`
- 每次发版同步更新 `RELEASE-NOTES-TV-vX.Y.Z.md`，打 `vX.Y.Z` tag，并在 GitHub Release 中附上电视版 APK
- 当前发布记录见 [Releases](https://github.com/sunmanxu/MovieSMX-TV/releases)

## 已知限制

- Python `.py` 规则源不内置运行时，导入时会自动禁用并计入「跳过」
- 语音搜索依赖电视系统是否提供语音识别服务；不可用时请使用扫码或键盘输入
- 电视直播源与点播源来自公开网络或用户自行订阅，源站可用性会随时间变化，可在设置中刷新或更换订阅
- 暂未实现解析接口及 Wex / Guard 等专用 `csp_*` 适配器