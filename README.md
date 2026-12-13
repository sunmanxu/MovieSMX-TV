# MovieSMX 安卓电视版

从平板版 `E:\Projects\smx-hall-mobile` fork，Capacitor 8 + React 18 + Vite + Artplayer + hls.js。
目标：电视盒子 / Android TV 上的遥控器操作 + 低配性能 + 弹幕。

**当前状态：骨架已完成并已在实机跑通（安装、启动、采集站出数据、桌面 banner 可见）。六项改造尚未开始，下一步从遥控器焦点系统做起。**

## 标识

| 项 | 值 |
| --- | --- |
| 包名 / applicationId / namespace | `cn.sunmanxu.moviesmx.tv` |
| 应用名 | MovieSMX 电视版 |
| 版本 | `1.0.0` / `versionCode 1`（`src/native/version.ts`、`package.json`、`android/app/build.gradle` 三处一致） |
| 签名 | `E:\Projects\_keys\moviesmx-tv.jks`，别名 `moviesmx`，密码 `smx7749`（已备份，与手机/平板签名分开） |
| Java 包目录 | `android/app/src/main/java/cn/sunmanxu/moviesmx/tv/` |

## 实机环境（本机电视实测，写代码按这个来）

| 项 | 值 |
| --- | --- |
| 机型 | MiTV-MFTR0（小米电视），Android 11 |
| 分辨率 / 密度 | 1920×1080 / density 320（xhdpi） |
| CPU ABI | **只有 armeabi-v7a（32 位）** |
| WebView | 83.0.4103.120 |
| 无线调试 | `adb connect 192.168.31.209:5555` |

结论：`abiFilters` 必须带 `armeabi-v7a`，Vite `build.target` 按 `chrome83` 降级。

## 和平板版的差异（fork 时已改）

1. 包名 / 应用名 / 包目录全量改名，`strings.xml` 同步。
2. `AndroidManifest.xml`：加 `android.software.leanback`（required=false）、`android.hardware.touchscreen`（required=false）、
   `android.intent.category.LEANBACK_LAUNCHER`、`android:banner="@drawable/banner"`，屏幕方向固定 `landscape`。
3. `res/drawable-xhdpi/banner.png`：320×180，电视桌面显示的就是这张（已实机确认出现）。
4. **不打包 Node 运行时**：删掉 `@capawesome/capacitor-nodejs` 依赖、`src/renderer/public/nodejs`（36MB）、
   `capacitor.config.json` 的 `plugins.Nodejs`。原因见下节。
5. `abiFilters 'arm64-v8a', 'armeabi-v7a'`；APK 从平板版的 58MB 降到 **9.2MB**。
6. `vite.config.ts` 的 `build.target` 从 `chrome110` 降到 `chrome83`。
7. 弹幕地址顺序反转：先试 PC 局域网 `http://192.168.31.144:9322`，再试本机 `127.0.0.1:9321`。
   `bootstrap.ts` 的开机预热改成探当前生效地址（原来是硬编码探 9321）。

## 弹幕

弹幕功能保留，**运行时不进盒子**：

- 弹幕客户端整套逻辑（多源合并、去重、来源统计、手动搜弹幕）都在 `src/native/danmaku.ts`，一字未改，只调了地址顺序。
- 服务跑在家里 PC 上：danmu-api 监听 `127.0.0.1:9321`，PC 上用 `netsh` 把 9322 转到 9321，防火墙放行 9322。
  本机已验证 `http://192.168.31.144:9322` 返回 200。
- 设置 → 弹幕服务 留空＝自动（先 PC、后本机）；填了地址就只用填的那个。
- 电视盒子上开不了弹幕服务的唯一原因是 32 位：`libnode.so` 只有 arm64，平板版那套 58MB 的内置方案在本机电视上根本装不上。

## 构建（每条命令都要重设环境变量，PowerShell 不保留状态）

```powershell
$env:JAVA_HOME="E:\AI相关\工具\jdk-21"
$env:ANDROID_HOME="E:\AndroidSDK\sdk"
$env:ANDROID_NDK_HOME="E:\AndroidSDK\sdk\ndk\27.0.12077973"
$env:Path="$env:JAVA_HOME\bin;E:\AndroidSDK\sdk\build-tools\35.0.0;E:\AndroidSDK\sdk\platform-tools;" + $env:Path

cd E:\Projects\smx-hall-tv
npx tsc --noEmit
npx vite build
npx cap sync android
cd android; .\gradlew.bat assembleRelease

cd ..
zipalign -p -f 4 app-release-unsigned.apk release\aligned.apk
apksigner sign --ks E:\Projects\_keys\moviesmx-tv.jks --ks-pass pass:smx7749 --key-pass pass:smx7749 --ks-key-alias moviesmx --out release\MovieSMX-TV-v1.0.0.apk release\aligned.apk
adb connect 192.168.31.209:5555
adb install -r release\MovieSMX-TV-v1.0.0.apk
```

APK 产物放在 `release\`。`android/local.properties` 已写 `sdk.dir=E\:\\AndroidSDK\\sdk`（走 junction，避开中文路径的 NDK 报错）。

## 已知问题 / 下一步

**待做（按文档第 3 节的六项，顺序不要变）**

1. 遥控器焦点系统（`FocusNav` + `dispatchKeyEvent` + 返回键不退出）——最大工作量，先做。
2. 布局改 10-foot UI：1920×1080 基准、overscan 5%、固定行海报墙、字号 1.4–1.6 倍、去掉 `backdrop-filter`。
3. 播放页按键映射（左右快退快进、OK 暂停、返回退出、`FLAG_KEEP_SCREEN_ON` 已有）。
4. 搜索：拼音首字母或手机扫码推送关键词。

**已实测确认的问题（要先解决，否则电视上等于没封面）**

- 首页海报全空：封面图床 `ok.zuidapic.com` 在电视上 **TLS 连不通**（ping 通、443 握手挂住；
  WebView fetch 超时、原生 OkHttp 报 `failed to connect ... after 8000ms`），PC 上同样是这个域名却返回 200 —— 本机 PC 的流量走 Clash（7890/TUN），电视没有代理。
- 可选解法：①PC 上加一个图片代理（和 danmu-api 同一台机器，App 里把封面 URL 改写到 `http://192.168.31.144:PORT/?u=`）；
  ②电视/路由器上装代理；③继续扩内置封面池（`public/ipcovers`，已有 4MB）。
- `imgCache.ts` 的原生取图是「直连失败一次才切」，图片卡在 pending 时既不出图也不报错，所以不会自愈；
  电视版建议改成「2.5 秒不出图就走原生通道」。

**待确认**

- `version.ts` / 发版：GitHub 仓库要建独立 `MovieSMX-TV`，`src/native/update.ts` 里的 REPO 常量要改。

## 发版口径

- 三处版本号一致，`versionCode` 每次 +1。
- 独立仓库 `MovieSMX-TV`，Release 标题写版本 + 一句话变化，正文写本版改动，附 APK。
- App 启动自动查新版本（`src/native/update.ts`），改 REPO 常量即可复用。

## 封面中转（电视版特有，已实机跑通）

电视盒子上直连采集站图床会卡死，PC 能取到，所以在 PC 上跑一个中转：

- 服务：	ools\imgproxy\proxy.py（Python 3.12，监听 **0.0.0.0:9323**，磁盘缓存 	ools\imgproxy\cache\，7 天）
  接口 GET /?u=<urlencode 原图>、GET /health
- 回源：先直连、失败再走本机 Clash（SMX_IMG_PROXY，默认 http://127.0.0.1:7890）。
  实测 Python 直连会被图床 WAF 重置，必须走代理那一跳。
- 开机自启：%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\MovieSMX-封面中转.vbs
- 防火墙：已放行 TCP 9323（规则名「MovieSMX 封面中转（局域网 9323）」）
- 客户端：src/native/imgProxy.ts —— 没配置时按弹幕地址推断同一台 PC（:9322 → :9323），
  地址是 127.0.0.1 时不当中转（那是电视自己）；localStorage['smx.img.proxy'] 设成空串＝关掉。imgUrl() 在安卓端返回中转地址，Poster 的下一级仍是直连原图，自动回落。

## WebView 83 兼容垫片（踩过才知道）

- **spect-ratio 是 Chrome 88+**，老 WebView 不支持 → 海报容器高度塌成 0，全屏「有片名没图」。
  已加 @supports not (aspect-ratio: 2/3) 垫片（pp.css 末尾），用 padding-top: 150% 撑 2:3、56.25% 撑 16:9。
- **Element.replaceChildren 是 Chrome 86+**，Artplayer 用它重建控制条，缺了播放页直接报
  .replaceChildren is not a function 白屏。已加 src/renderer/src/polyfills.ts（replaceChildren /
  replaceAll / at / Object.hasOwn / structuredClone），在 main.tsx 第一行加载。
- **WebView 的 CSS 视口是 960×540（dpr 2）**，不是 1920×1080。做 10-foot 布局按 960×540 dp 设计，
  设备像素坐标 = CSS 坐标 ×2（db input tap 用的是设备像素，别按 CSS 坐标点）。

## 实机验证过的链路（2026-12-13）

- 安装、冷启动、首页 140 部出数据、封面出图（走中转）
- 详情页、选线路、金鹰资源 线路播放成功（1920 宽、可暂停续播）
- 弹幕服务可达（PC 的 danmu-api 正常应答，冷门片会回「弹幕库里没有这部」）
- 电视桌面 banner 卡片显示正常

## 遗留

- 部分片源线路在电视上连不上（15.zuidazym3u8.c... 这类 CDN 与图床同病），播放页的「换线路」可用；
  若要彻底解决，得让电视的流量整体走 PC（Wi-Fi 代理）或盒子上装代理客户端。
- 播放页出现过「视频已在播 + 仍挂着加载失败提示」的重叠，切线路后状态没清干净，下一轮修。

## 2026-12-13 第二轮：精简 + 遥控器焦点 + 性能

用户这一轮的要求：去掉豆瓣这类冗余功能、把方向键的焦点框做顺眼、首页卡片加载和切换不能卡，
「精简为主，只要看剧 + 弹幕」。

### 精简（总闸 src/renderer/src/lib/slim.ts）
- SLIM 开关：豆瓣评分/短评、豆瓣页、电视直播、漫威 DC 片池全关。
- 侧栏只剩 首页 / 继续观看 / 收藏 / 设置；分类页删掉漫威、DC、评分排序。
- 详情页不再请求豆瓣，不显示评分条、短评按钮、短评区。
- 弹幕保留：danmu-api 仍在 PC 上跑（9321），电视走 9322。

### 遥控器焦点（src/renderer/src/lib/tvnav.ts + MainActivity.dispatchKeyEvent）
WebView 里方向键根本不移动焦点，所以整层自己实现：
- 收集可点元素，按「主轴距离 + 2×副轴偏移」算下一站，斜后方不算；卡片内部的按钮算整卡。
- 焦点环：细白线 + 冷色光晕 + 卡片 scale 1.03，只有按键时画（手指点屏不画）。
- 落点优先级：播放键 → 卡片 → 选集 → 换源 → 侧栏 → 分类 chip；数据异步回来后会补落焦点。
- 版面变化（骨架换真卡、分页追加）导致焦点节点消失时自动重落；弹层出现时焦点自动进弹层
  （换源面板 .sl-card、选集抽屉、弹幕面板）。
- 播放页按键映射：OK 暂停/继续、左右 ±10 秒（长按连续）、上下交给页面。
- 返回键：先 history.back()，退无可退才真的退出 App。
- 软键盘弹出时（insets.ime>0）不抢按键，搜索框能正常打字。

### 性能
- 首页/分类一次只挂 24 张卡，滚到底再加 24（弱 SoC 上一次算 140 张要几百毫秒）。
- 第一页缓存落 localStorage（12 小时），冷启动直接出图，实测 4 秒内满屏封面（之前 15-20 秒）。
- 全局关掉 backdrop-filter（WebView 83 + 无独显，模糊是滚动卡顿主因），顶栏改不透明深色。
- 悬停位移、过渡时长统一收敛到 120ms。
- 修 2:3 海报在详情页顶穿屏幕：老 WebView 的 padding-top:150% 按容器宽度算，
  在整行 flex 里变成 1000+px，详情海报改成固定 190×285。

### 本机服务
- `E:\Program Files\本地服务\MovieSMX电视端服务.vbs`（已进启动目录）：开机检查 9321 弹幕 / 9323 封面中转，
  缺哪个补哪个。
- 随TVBox守护.ps1 改过：TVBox 退出后不再回收弹幕服务（否则电视看着电影弹幕会断）。

### 仍未解决
- 部分片源 CDN 在电视上连不通（首条线路常失败），靠播放页「换片源」扛，或让电视整体走 PC 代理。

## 2026-12-13 第三轮：焦点被抢 + 去角标 + NAS 方案

- **焦点回退修复**：列表刷新（磁盘缓存 → 真数据）会把卡片节点重建，旧焦点节点失效后代码直接
  重落第一张，表现就是「选到第二张自己跳回第一张」。现在给焦点记身份（标签+链接+文案），
  节点没了先按身份找回来，找不回才落第一个；页面稳定期的自动落焦点也只在用户还没动遥控器时执行。
- 列表刷新不再按服务器顺序整表替换：保留原有顺序、新增补后面，版面不跳人。
- 只有真的点一下才退出遥控器模式，鼠标只移动不再让焦点框消失。
- 侧栏左下角「自研版 · 只做搜片 / 播片 / 续播」删掉。
- 弹幕地址支持多台：PC（192.168.31.144:9322）与 NAS（192.168.31.92:9322）同时探活，
  1.8 秒内谁先应答用谁，结果落 localStorage；封面中转跟着弹幕 host 走 9323。

## NAS 部署（PC 关机也能用）

`docs/nas/` 里备好了整套：`docker-compose.yml`（danmu 9322 + imgproxy 9323）、
`danmu-api.zip`（弹幕服务源码 21MB，含 node_modules）、`imgproxy/proxy.py`、`README.md`（fnOS 操作步骤）。

电视盒子自己不跑这两个服务：机身是 armeabi-v7a（32 位），danmu-api 依赖的 libnode 只有 arm64；
WebView 83 也扛不住常驻 Node。NAS（J5005，x86_64，有 Docker）正合适。

## 2026-12-13 第四轮：焦点环裁切 / 往上翻窜到分类标签 / 返回定位

- **焦点环被裁**：分类那一排是 `overflow-x:auto` 的滚动容器，往外撒的光一律被切；卡片贴边时
  1.03 的放大 + 22px 光晕也会撞上 `.app-content` 的 `overflow-x:hidden`。改法：chip / 分段按钮 /
  选集 / 换源 改**内描边**（光在按钮里面，怎么滚都裁不到）；网格里加 8/10px 内衬、页面外衬同步
  减到 16（卡片位置没变），卡片焦点环收到 3px 白 + 4px 冷光，正好落在 20px 行距的间隙里。
- **往上翻窜到分类标签**：分类栏是 sticky 的，物理上就悬在卡片正上方，几何距离常常比上一排海报
  还近。改法：上下移动先按层级筛——海报（2）> 分类 chip / 侧栏 / 按钮（1）> 顶栏搜索框和版本号（0），
  同层之内再比「主轴距离 + 2×副轴偏移」；左右不动这套，按左照样能到侧栏。
- **滚动不再跟 sticky 栏打架**：自己算差值，上边留 82px 避开吸顶分类栏；`.app-content` 的
  `scroll-behavior` 改回 auto（平滑滚动在弱 SoC 上让「按一下→框动」隔半秒，也会和换页回顶打架）。
- **换页回顶**：直接写 `scrollTop = 0`，不再用会被 smooth 动画带偏的 `scrollTo`。
- **进详情页焦点自动落到「立即播放」**：之前卡片还没渲染，第一落点停在侧栏「首页」，得先按一下右键。
  现在换页后 4 秒窗口内允许按身份接回上一页的元素（force 只对「停在侧栏」生效，用户自己按到
  chip 上不会被定时器拽走）。
- **返回列表回到原来那张片**：按身份找回时不再过 `visible()` 过滤——列表已滚回顶部，原来那张卡在
  屏幕外会被筛掉，于是只能落回第一张。改成全量找、找到再滚进视野。
- **继续观看封面空白**：外壳 `.continue-poster` 和里面那层 `.poster` 都吃到了「没有 aspect-ratio」的
  垫片（各自 height:0 + padding-top:150%），里面的图被顶到卡片下方裁掉了。外壳留 padding 撑高，
  里层改绝对定位铺满。

## 2026-12-13 第五轮：更新弹窗层级 / 分类挪左侧竖栏 / 焦点环只贴海报 / 删漫威DC / 再压启动量

- **更新弹窗「盖在上面又选不了」**：`.upd-mask` 原来是 z-index:80，toast(200)、右键菜单(300)、
  确认框(260) 都比它高；更要命的是 `tvnav` 的弹层名单 `PANEL_SEL` 里没有 `.upd-mask`，
  方向键根本进不去，框还在背后卡片上跑。改法：mask 提到 340、panel 341；
  `PANEL_SEL` 补 `.upd-mask`；弹窗挂载/换阶段时主动调 `focusIntoPanel()`，
  优先落在 `.btn-primary`（「下载并安装」）；焦点在弹层里时 `moveFocus` 的候选只在弹层内取，
  方向键再也不会把框带到背后。tick 700ms → 400ms，弹层出现更快接住焦点。
- **分类按钮搬到左侧竖栏**：分类页从「顶部 sticky 横条 + 网格」换成「左侧 `aside.cat-rail`
  （104px，粘顶）+ 右侧网格」。竖排 5 个分类、排序三档也竖排、部数在下面。
  这样上下键永远只在海报之间走；同排 chip 的纵向位移约等于 0，天然不会进 up 候选。
  第一排再往上才走到顶栏（搜索 / 更新按钮），交互仍然完整。
- **焦点环压字**：环从整张 `.vod-card` 移到 `.poster` / `.continue-poster` 上，
  3px 白 + 6px 冷光 + 14px 光晕，下沿落在海报与片名之间那 10px 缝里；卡片仍保留 1.02 微放大。
  顺手把通用 `.tv-focus` 的环在卡片上关掉（`box-shadow:none`），不然两圈环重叠。
- **删掉漫威 / DC**：`CHIPS` 里那两项和 `SLIM.ipPools` 过滤一起删除，`ipOn` 状态、`isIp` 分支、
  `.ip-panes` 占位全部清掉。分类只剩 电影 / 剧集 / 综艺 / 动漫 / 纪录片。
- **再精简 / 不卡**：
  - 播放页 `React.lazy` 单独切 chunk：主包 1057KB → **286KB**，artplayer + hls.js 的 771KB
    等到点开片子再加载（32 位 WebView 启动少解析 600KB，首屏明显快）。
  - 删掉 `Douban` / `Live` 的静态 import 与路由（SLIM 关着也照样进主包，纯浪费）。
  - `PAGE_STEP` 24 → 16，一屏少挂 8 个 `<img>`。
  - 开机预热分类 5 个 → 2 个（movie / tv），间隔 1400/2300ms → 2400/3600ms，且页面不可见时跳过。
  - 网格卡片宽度改 `width:100%`（原来固定 152px，在 4 列 143 的轨道里会横向溢出被裁）。

## 2026-12-13 第六轮：收窄两栏 / 上下键同层优先

- **去掉左上角 logo 和软件名**：`sidebar-brand`（logo 按钮 + MovieSMX + 站点数）整块删掉，
  `Sidebar` 里对应的 import、REPO 常量、`subs` 统计一起清掉。左侧栏只剩四个导航项。
- **两栏收窄**：侧栏 176 → **104**，分类竖栏 104 → **86**（chip 高 34、字号 13，排序按钮竖排 24 高）。
  网格列宽下限 132 → 148，4 列从每张 143 宽涨到 **167 宽**（海报 250 高），中间那块基本都还给海报了。
- **上下键改为「同层优先」**：以前从「电影」按下，按几何最近的是右边第一排海报，于是一按就窜进网格。
  现在先按当前焦点所在的层级取候选（chip 层先走 chip、海报层先走海报），这一层走空了才让给下一层：
  电影 → 剧集 → 综艺 → 动漫 → 纪录片 → 默认排序，一列走完；纪录片再往下进排序，往下不出东西。
- **第一排往上只认顶栏**：分类栏收窄后离第一排海报更近，松一点就又会"往上按窜到分类"。
  现在顶部只允许走到搜索框 / 更新按钮，切分类统一走左键进竖栏，两条路径分开。
- **顶栏往下回网格**：焦点在搜索框/更新按钮时按下，直接回第一排海报，不先落进分类竖栏。
- 实测路径（CDP 逐键核对）：海报上→顶栏搜索→下→第一排海报；右→下一列；左→竖栏最近的那个 chip；
  竖栏内上下逐项切换；chip 右→第一排海报。

## 2026-12-13 第七轮：独立运行（不依赖 PC / NAS）

- **封面不再默认走 PC 中转**。以前 `imgProxy` 会从弹幕地址反推家里 PC 的 `:9323`，
  PC 一关，每张封面都先往一个连不通的地址撞一轮（原生 12 秒超时 + 两次重试），整屏卡着不出图。
  现在默认空＝直连；设置页「封面」段可以手填中转地址（家里 PC 跑 `tools/imgproxy/proxy.py` 时用）。
- **图床按 host 判死**（`imgCache.noteImgFail` / `hostBlocked`）。实测 `ok.zuidapic.com` 在电视这条宽带上
  被按域名掐断（https / http / IP+Host 都是 RST，WebView 和 OkHttp 一样），本机做中转、换 UA、重试都救不回来。
  同一主机短时间内连挂两次 → 拉黑 6 小时（`localStorage.smx.img.blocked`），命中就**直接画本地海报**，
  一张图都不再等超时。设置里「重试取封面」可清空黑名单（换网络时用）。
- **取图链路提速**：原生超时 12s → 6s，重试 2 次 → 1 次；`altPics` 补图并发压到 3，避免整屏同时打几个站。
- **本地海报**：占位从「灰底一个字」升级成按片名取色相的渐变块 + 大字首字 + 内描边（`.poster-ph`，`--ph-h`），
  同一部片颜色固定，整屏都是占位也不死灰。取得到的站（`image.jinyingimg.com`）照旧显示真封面。
- **顶栏去掉「检查更新」**：它查的是平板版仓库，永远显示"有更新版本"、点了也装不上，还每次开机发一个 GitHub 请求。
  电视版只留版本号。
- **弹幕文案与实际行为对齐**：设置里如实写「填一个地址就有弹幕；不填不影响看片」。
- 实测：冷启动 14 秒内 140 部出齐；剧集分类 16 张全是本地海报（该分类封面全在被封图床）；
  详情页真封面正常（金鹰图床可达）；播放失败自动换源成功（`v15.zuidazym3u8` 连不通 → 自动切到可用源）。
