/**
 * 内置采集源清单（公开的苹果CMS v10 接口）。
 * 第一次启动时自动落成一条订阅，之后可以在设置页删掉或换成自己的。
 */

export interface PresetSite {
  key: string
  name: string
  api: string
}

export const PRESET_SITES: PresetSite[] = [
  { key: 'ffzy', name: '非凡资源', api: 'https://api.ffzyapi.com/api.php/provide/vod' },
  { key: 'lzi', name: '量子资源', api: 'https://cj.lziapi.com/api.php/provide/vod' },
  { key: 'dyttzy', name: '电影天堂', api: 'https://caiji.dyttzyapi.com/api.php/provide/vod' },
  { key: 'guangsu', name: '光速资源', api: 'https://api.guangsuapi.com/api.php/provide/vod' },
  { key: 'subo', name: '素博资源', api: 'https://subocaiji.com/api.php/provide/vod' },
  { key: 'ryzy', name: '如意资源', api: 'https://cj.rycjapi.com/api.php/provide/vod' },
  { key: 'hnzy', name: '红牛资源', api: 'https://www.hongniuzy2.com/api.php/provide/vod' },
  { key: 'bfzy', name: '暴风资源', api: 'https://bfzyapi.com/api.php/provide/vod' },
  { key: 'wujin', name: '无尽资源', api: 'https://api.wujinapi.me/api.php/provide/vod' },
  { key: 'jisu', name: '极速资源', api: 'https://jszyapi.com/api.php/provide/vod' },
  { key: 'zuid', name: '最大资源', api: 'https://api.zuidapi.com/api.php/provide/vod' },
  { key: 'jyzy', name: '金鹰资源', api: 'https://jyzyapi.com/api.php/provide/vod' },
  { key: 'mdzy', name: '魔都资源', api: 'https://www.mdzyapi.com/api.php/provide/vod' },
  { key: 'sdtv', name: '闪电资源', api: 'https://sdzyapi.com/api.php/provide/vod' },
  { key: 'bdzy', name: '百度采集', api: 'https://api.apibdzy.com/api.php/provide/vod/' },
  { key: 'sony', name: '索尼资源', api: 'https://suoniapi.com/api.php/provide/vod/' },
  { key: 'huya', name: '虎牙资源', api: 'https://www.huyaapi.com/api.php/provide/vod/from/hym3u8' },
  { key: 'huohu', name: '火狐资源', api: 'https://hhzyapi.com/api.php/provide/vod/' }
]

export const PRESET_LIVE: { name: string; url: string }[] = [
  { name: '公开直播源·IPv4', url: 'https://live.zbds.top/tv/iptv4.txt' }
]

/**
 * 内置央视补充源：上游 txt 清单里只有 CCTV3/8/13/17，缺 CCTV1/2/5/6/7/9~12/14~16。
 * 这里把实测可播的 CCTV 直链固定在包里，断网/上游缺频道时央视分组仍然完整。
 * 放在上游分组前面合并，同名频道优先使用这里的可用线路。
 *
 * 2026-12-29 实测：
 * - shangyan-livod-cdn.cmsrict.com 的 G_CCTV-{1..15,17}-HQ 全部是 H.264 + AAC、当前时段直播，
 *   播放列表 10~160ms，单个 10 秒切片约 4~5MB、0.1~0.2s 下完，TV 端 hls.js 可直接播。
 * - 219.147.245.238:25480 的 newlive 频道表里 hls/6 = CCTV5+（H.264 + AAC），TV 实测可播。
 * - shangyan 的 G_CCTV-16-HQ 上游当前没有切片；38.75 的 cctv16hd 会 302 到慢速 CDN 且切片频繁 404，
 *   暂时找不到稳定可播的 CCTV16 源，先不内置该频道。
 * - 旧的 114.241.110.52:85 已 502 失效，不再使用。
 */
const SHANGYAN_CCTV_BASE = 'http://shangyan-livod-cdn.cmsrict.com/gitv_live'
const XINLIVE_HLS_BASE = 'http://219.147.245.238:25480/newlive/live/hls'

export const PRESET_CCTV: { name: string; url: string }[] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17].map((n) => ({
    name: `CCTV${n}`,
    url: `${SHANGYAN_CCTV_BASE}/G_CCTV-${n}-HQ/G_CCTV-${n}-HQ.m3u8`
  })),
  { name: 'CCTV5+', url: `${XINLIVE_HLS_BASE}/6/live.m3u8` }
]
