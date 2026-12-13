# MovieSMX 电视版：两个本机服务搬到 NAS

电视盒子（MiTV-MFTR0，32 位，WebView 83）自己不合适跑这两个服务，所以它们原来挂在 PC 上：
PC 一关机，弹幕和封面就没了。搬到 NAS 上，电视就完全不依赖 PC。

两个服务各一个容器，都很小：

| 服务 | 作用 | 端口（宿主） | 镜像 |
| --- | --- | --- | --- |
| `danmu` | 弹幕库（danmu-api） | 9322 | node:18-alpine |
| `imgproxy` | 封面中转（TV 连不上图床） | 9323 | python:3.12-alpine |

## 一、准备目录（fnOS 文件管理里建，或用 SSH）

```
/vol1/docker/moviesmx/
├── docker-compose.yml
├── danmu-api/            ← 把 PC 上 E:\Program Files\本地服务\danmu-api 整个拷进来（含 node_modules）
└── imgproxy/
    ├── proxy.py          ← 本目录的 imgproxy/proxy.py
    └── cache/            ← 空目录，缓存自动写
```

> `danmu-api` 目录约 30–60MB，主要是 node_modules；直接整拷最省事（纯 JS，不需要重新编译）。

## 二、启动

fnOS 的 Docker 应用里选「项目 / Compose → 新建」，把 `docker-compose.yml` 粘进去，路径按上面填，
启动即可。两个容器都设了 `restart: unless-stopped`，NAS 重启会自动起来。

## 三、验证

浏览器打开（NAS 的 IP 换成你自己的，本例是 192.168.31.92）：

- `http://192.168.31.92:9322/api/v2/search/anime?keyword=流浪地球` → 应该有 JSON，`animes` 有 20 多条
- `http://192.168.31.92:9323/health` → 返回 `ok`

## 四、电视端

不用改任何设置：App 开机时会同时探 PC（192.168.31.144:9322）和 NAS（192.168.31.92:9322），
谁先应答就用谁，并把这个地址记到本地；下次开机直接用它。封面中转会跟着弹幕服务的 host 走
（同一台 NAS 的 9323），所以两个服务必须在同一台机器上。

PC 关机 → 自动落到 NAS；NAS 和 PC 都开着 → 优先 PC（先配的）。
