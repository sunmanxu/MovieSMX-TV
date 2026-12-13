# -*- coding: utf-8 -*-
"""
MovieSMX 封面中转（跑在家里 PC 上）。

为什么要有这层：电视盒子上直连采集站图床，TLS 握手会被卡死（ping 通、443 挂住），
WebView 和原生 OkHttp 都一样，表现就是「有片名、没海报」。PC 能取到这些图，
所以在 PC 上开一个极小的中转，电视端把封面 URL 换成 http://<PC>:9323/?u=<原图>。

用法：
    python proxy.py            默认 0.0.0.0:9323
    python proxy.py 9400       换端口

接口：
    GET /health                        探活，返回 ok
    GET /?u=<urlencode 原图>[&r=<referer>]  取图
    GET /?u=...&t=1                    不读缓存，强制回源

磁盘缓存在本目录 cache/（按 URL 的 sha1 命名），默认 7 天。
"""
import hashlib
import json
import os
import sys
import time
import threading
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 9323
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE_DIR = os.path.join(HERE, "cache")
TTL = 7 * 24 * 3600
TIMEOUT = 15
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)

os.makedirs(CACHE_DIR, exist_ok=True)
_locks = {}
_locks_guard = threading.Lock()


def log(*args):
    print(time.strftime("%H:%M:%S"), *args, flush=True)


def cache_paths(url):
    h = hashlib.sha1(url.encode("utf-8")).hexdigest()
    return os.path.join(CACHE_DIR, h), os.path.join(CACHE_DIR, h + ".json")


def read_cache(url):
    body_path, meta_path = cache_paths(url)
    if not os.path.exists(body_path):
        return None
    try:
        if time.time() - os.path.getmtime(body_path) > TTL:
            return None
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        with open(body_path, "rb") as f:
            return meta.get("type") or "image/jpeg", f.read()
    except Exception:
        return None


def write_cache(url, data, ctype):
    body_path, meta_path = cache_paths(url)
    try:
        with open(body_path, "wb") as f:
            f.write(data)
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump({"u": url, "type": ctype, "at": int(time.time())}, f)
    except Exception as e:
        log("cache write fail", e)


def _openers():
    """两种出口：直连，以及本机代理（Clash 默认 127.0.0.1:7890）。

    实测同一张图直连会被对端 reset（Python 的 TLS 指纹被图床的 WAF 掐），
    走本机代理就正常，所以回源时两个都试。
    环境变量 SMX_IMG_PROXY 设成 none / 空串就只走直连（NAS 上没有 Clash）。
    """
    direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    proxy = (os.environ.get("SMX_IMG_PROXY") or "").strip()
    if proxy.lower() in ("none", "off", "direct"):
        return [direct]
    if not proxy:
        proxy = "http://127.0.0.1:7890"
    proxied = urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": proxy, "https": proxy})
    )
    return [direct, proxied]


OPENERS = _openers()


def fetch_once(url, referer, opener):
    headers = {"User-Agent": UA, "Accept": "image/*,*/*;q=0.8"}
    if referer:
        headers["Referer"] = referer
    req = urllib.request.Request(url, headers=headers)
    with opener.open(req, timeout=TIMEOUT) as r:
        return r.read(), r.headers.get("Content-Type") or "image/jpeg"


def fetch(url, referer=""):
    last = None
    for opener in OPENERS:
        try:
            return fetch_once(url, referer, opener)
        except Exception as e:
            last = e
    raise last


def lock_for(url):
    with _locks_guard:
        lk = _locks.get(url)
        if lk is None:
            lk = threading.Lock()
            _locks[url] = lk
        return lk


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # 关掉默认的每请求一行
        pass

    def _send(self, code, body, ctype, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        if parsed.path == "/health":
            return self._send(200, b"ok", "text/plain; charset=utf-8")

        raw = (qs.get("u") or [""])[0].strip()
        if not raw:
            return self._send(400, b"missing u", "text/plain; charset=utf-8")
        if not raw.lower().startswith(("http://", "https://")):
            return self._send(400, b"bad url", "text/plain; charset=utf-8")

        referer = (qs.get("r") or [""])[0]
        force = (qs.get("t") or [""])[0] == "1"

        if not force:
            hit = read_cache(raw)
            if hit:
                ctype, data = hit
                return self._send(200, data, ctype, {"Cache-Control": "public,max-age=604800", "X-Cache": "HIT"})

        lk = lock_for(raw)
        with lk:
            hit = None if force else read_cache(raw)
            if hit:
                ctype, data = hit
                return self._send(200, data, ctype, {"Cache-Control": "public,max-age=604800", "X-Cache": "HIT"})
            last = None
            for _ in range(2):
                try:
                    data, ctype = fetch(raw, referer)
                    if not data:
                        raise RuntimeError("empty body")
                    if ctype.startswith("image/") or ctype in ("application/octet-stream", "binary/octet-stream"):
                        write_cache(raw, data, ctype)
                    return self._send(
                        200, data, ctype, {"Cache-Control": "public,max-age=604800", "X-Cache": "MISS"}
                    )
                except Exception as e:
                    last = e
            log("fail", raw[:90], "->", last)
            return self._send(502, ("upstream fail: %s" % last).encode("utf-8"), "text/plain; charset=utf-8")


def main():
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    log("MovieSMX 封面中转已启动: http://0.0.0.0:%d  缓存 %s" % (PORT, CACHE_DIR))
    srv.serve_forever()


if __name__ == "__main__":
    main()
