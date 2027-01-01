package cn.sunmanxu.moviesmx.phone;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * TV 搜索页的“手机扫码输入”：在局域网开一个临时 HTTP 页，手机扫码后输入片名，
 * 电视端立即收到并搜索（也支持仅同步文字、清空输入框）。
 * 路径带随机 token，默认 10 分钟过期；关闭弹窗或页面销毁时立即停掉服务。
 */
@CapacitorPlugin(name = "TvSearchQr")
public class TvSearchQrPlugin extends Plugin {

    private static final long TTL_MS = 10 * 60 * 1000L;
    private static final int MAX_BODY = 16384;

    private final Object lock = new Object();
    private volatile ServerSocket server;
    private volatile Thread acceptThread;
    private volatile boolean running = false;
    private volatile String token = "";
    private volatile String path = "";
    private volatile int port = 0;
    private volatile long expiresAt = 0;
    private volatile String currentKeyword = "";
    private volatile String pageMode = "search";
    private volatile String currentTmdbKey = "";
    private volatile String currentSubUrl = "";
    private volatile String currentSubName = "";
    private volatile String currentEmbyUrl = "";
    private volatile String currentEmbyUser = "";
    private volatile String currentEmbyPass = "";
    private volatile String currentEmbyKey = "";
    private final List<String> recent = Collections.synchronizedList(new ArrayList<String>());

    @PluginMethod
    public void start(PluginCall call) {
        synchronized (lock) {
            stopInternal();
            try {
                String ip = localIp();
                if (ip == null || ip.isEmpty()) {
                    fail(call, "未检测到局域网连接，请确认设备已连接 Wi-Fi");
                    return;
                }
                currentKeyword = sanitize(call.getString("current", ""));
                recent.clear();
                JSONArray arr = call.getData().optJSONArray("recent");
                if (arr != null) {
                    for (int i = 0; i < arr.length() && recent.size() < 8; i++) {
                        String k = sanitize(arr.optString(i, ""));
                        if (!k.isEmpty() && !recent.contains(k)) recent.add(k);
                    }
                }
                String mode = call.getString("mode", "search");
                pageMode = "settings".equals(mode) ? "settings" : "search";
                currentTmdbKey = "";
                currentSubUrl = "";
                currentSubName = "";
                currentEmbyUrl = "";
                currentEmbyUser = "";
                currentEmbyPass = "";
                currentEmbyKey = "";
                if ("settings".equals(pageMode)) {
                    JSONObject st = call.getData().optJSONObject("settings");
                    if (st != null) {
                        currentTmdbKey = sanitizeSetting(st.optString("tmdbKey", ""), 512);
                        currentSubUrl = sanitizeSetting(st.optString("subUrl", ""), 2048);
                        currentSubName = sanitizeSetting(st.optString("subName", ""), 60);
                        currentEmbyUrl = sanitizeSetting(st.optString("embyUrl", ""), 2048);
                        currentEmbyUser = sanitizeSetting(st.optString("embyUser", ""), 128);
                        currentEmbyPass = sanitizeSetting(st.optString("embyPass", ""), 256);
                        currentEmbyKey = sanitizeSetting(st.optString("embyKey", ""), 512);
                    }
                    currentKeyword = "";
                    recent.clear();
                }
                byte[] rnd = new byte[8];
                new SecureRandom().nextBytes(rnd);
                StringBuilder sb = new StringBuilder(16);
                for (byte b : rnd) sb.append(String.format(Locale.US, "%02x", b & 0xff));
                token = sb.toString();
                path = ("settings".equals(pageMode) ? "/settings/" : "/search/") + token;

                ServerSocket ss = new ServerSocket(0);
                server = ss;
                port = ss.getLocalPort();
                expiresAt = System.currentTimeMillis() + TTL_MS;
                running = true;
                Thread t = new Thread(this::acceptLoop, "mx-tv-search-qr");
                t.setDaemon(true);
                acceptThread = t;
                t.start();

                JSObject r = new JSObject();
                r.put("ok", true);
                r.put("url", "http://" + ip + ":" + port + path);
                r.put("port", port);
                r.put("expiresAt", expiresAt);
                call.resolve(r);
            } catch (Throwable t) {
                stopInternal();
                fail(call, "扫码服务启动失败：" + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
            }
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        synchronized (lock) {
            stopInternal();
        }
        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ok", running && !expired());
        r.put("port", port);
        r.put("expiresAt", expiresAt);
        call.resolve(r);
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (lock) {
            stopInternal();
        }
        super.handleOnDestroy();
    }

    private void stopInternal() {
        running = false;
        ServerSocket ss = server;
        server = null;
        if (ss != null) {
            try {
                ss.close();
            } catch (Throwable ignore) {
            }
        }
        Thread t = acceptThread;
        acceptThread = null;
        if (t != null && t != Thread.currentThread()) {
            try {
                t.interrupt();
            } catch (Throwable ignore) {
            }
        }
        port = 0;
        expiresAt = 0;
    }

    private boolean expired() {
        return !running || System.currentTimeMillis() >= expiresAt;
    }

    private void fail(PluginCall call, String error) {
        JSObject r = new JSObject();
        r.put("ok", false);
        r.put("error", error);
        call.resolve(r);
    }

    private String localIp() {
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            List<String> cands = new ArrayList<String>();
            while (nis != null && nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                if (!ni.isUp() || ni.isLoopback()) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (a instanceof Inet4Address && a.isSiteLocalAddress()) {
                        cands.add(a.getHostAddress());
                    }
                }
            }
            for (String s : cands) if (s.startsWith("192.168.")) return s;
            for (String s : cands) if (s.startsWith("10.")) return s;
            if (!cands.isEmpty()) return cands.get(0);
        } catch (Throwable ignore) {
        }
        return "";
    }

    private void acceptLoop() {
        while (running) {
            try {
                ServerSocket ss = server;
                if (ss == null) break;
                Socket s = ss.accept();
                Thread t = new Thread(() -> serve(s), "mx-tv-search-qr-req");
                t.setDaemon(true);
                t.start();
            } catch (Throwable e) {
                if (running) {
                    try {
                        Thread.sleep(80);
                    } catch (InterruptedException ignore) {
                    }
                }
            }
        }
    }

    private static byte[] readAll(InputStream in, int len) throws Exception {
        byte[] buf = new byte[len];
        int off = 0;
        while (off < len) {
            int n = in.read(buf, off, len - off);
            if (n < 0) break;
            off += n;
        }
        if (off == len) return buf;
        byte[] out = new byte[off];
        System.arraycopy(buf, 0, out, 0, off);
        return out;
    }

    private void serve(Socket sock) {
        try (Socket s = sock) {
            s.setSoTimeout(12000);
            InputStream in = s.getInputStream();
            OutputStream out = s.getOutputStream();

            if (!isLocalPeer(s.getInetAddress())) {
                reply(out, 403, "application/json", "{\"ok\":false,\"message\":\"Forbidden\"}", false);
                return;
            }

            // 逐字节读请求头，避免把 POST 的正文字节提前吞掉
            ByteArrayOutputStream headBuf = new ByteArrayOutputStream();
            int match = 0;
            byte[] tail = {'\r', '\n', '\r', '\n'};
            while (headBuf.size() < 16384) {
                int b = in.read();
                if (b < 0) break;
                headBuf.write(b);
                if (b == tail[match]) {
                    match++;
                    if (match == 4) break;
                } else {
                    match = b == '\r' ? 1 : 0;
                }
            }
            String headText = new String(headBuf.toByteArray(), StandardCharsets.ISO_8859_1);
            String[] lines = headText.split("\r\n");
            if (lines.length == 0 || lines[0].trim().isEmpty()) return;
            String[] parts = lines[0].split(" ");
            if (parts.length < 2) {
                reply(out, 400, "application/json", "{\"ok\":false,\"message\":\"Bad Request\"}", false);
                return;
            }
            String method = parts[0].toUpperCase(Locale.ROOT);
            String target = parts[1];
            int qIdx = target.indexOf('?');
            String reqPath = qIdx >= 0 ? target.substring(0, qIdx) : target;
            Map<String, String> headers = new HashMap<String, String>();
            for (int i = 1; i < lines.length; i++) {
                int c = lines[i].indexOf(':');
                if (c > 0) headers.put(lines[i].substring(0, c).trim().toLowerCase(Locale.ROOT), lines[i].substring(c + 1).trim());
            }
            if (!hostAllowed(headers.get("host"), s)) {
                reply(out, 403, "application/json", "{\"ok\":false,\"message\":\"Forbidden host\"}", false);
                return;
            }
            if (expired()) {
                reply(out, 410, "text/html; charset=utf-8",
                        "<!doctype html><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
                                + "<body style='margin:0;background:#0e0f14;color:#f5f5f7;font:16px/1.6 sans-serif;padding:40px 24px;text-align:center'>"
                                + "<h2 style='font-size:20px'>二维码已过期</h2><p style='color:#9ea2b0'>请在电视上重新打开扫码页面，再扫一次新的二维码。</p></body>",
                        false);
                return;
            }
            if (!reqPath.equals(path) && !reqPath.equals(path + "/") && !reqPath.equals(path + "/push") && !reqPath.equals(path + "/state")) {
                reply(out, 404, "application/json", "{\"ok\":false,\"message\":\"Not Found\"}", false);
                return;
            }

            if (reqPath.equals(path) || reqPath.equals(path + "/")) {
                if (!"GET".equals(method) && !"HEAD".equals(method)) {
                    reply(out, 405, "application/json", "{\"ok\":false,\"message\":\"Method Not Allowed\"}", false);
                    return;
                }
                reply(out, 200, "text/html; charset=utf-8", renderPage(), "HEAD".equals(method));
                return;
            }

            if (reqPath.equals(path + "/state")) {
                if (!"GET".equals(method)) {
                    reply(out, 405, "application/json", "{\"ok\":false,\"message\":\"Method Not Allowed\"}", false);
                    return;
                }
                reply(out, 200, "application/json", stateJson().toString(), false);
                return;
            }

            // /push
            if (!"POST".equals(method)) {
                reply(out, 405, "application/json", "{\"ok\":false,\"message\":\"Method Not Allowed\"}", false);
                return;
            }
            String ctype = headers.get("content-type");
            if (ctype == null) ctype = "";
            ctype = ctype.toLowerCase(Locale.ROOT);
            int contentLength = 0;
            try {
                String cl = headers.get("content-length");
                if (cl != null) contentLength = Integer.parseInt(cl.trim());
            } catch (Throwable ignore) {
            }
            if (contentLength > MAX_BODY) {
                reply(out, 413, "application/json", "{\"ok\":false,\"message\":\"Payload Too Large\"}", false);
                return;
            }
            byte[] bodyBytes = contentLength > 0 ? readAll(in, contentLength) : new byte[0];
            String bodyText = new String(bodyBytes, StandardCharsets.UTF_8);
            String keyword = "";
            String mode = "search";
            String reqTmdbKey = "";
            String reqSubUrl = "";
            String reqSubName = "";
            String reqEmbyUrl = "";
            String reqEmbyUser = "";
            String reqEmbyPass = "";
            String reqEmbyKey = "";
            boolean hasEmbyFields = false;
            boolean submit = true;
            try {
                if (ctype.contains("application/json")) {
                    JSONObject o = new JSONObject(bodyText);
                    keyword = o.optString("keyword", "");
                    reqTmdbKey = o.optString("tmdbKey", "");
                    reqSubUrl = o.optString("subUrl", "");
                    reqSubName = o.optString("subName", "");
                    reqEmbyUrl = o.optString("embyUrl", "");
                    reqEmbyUser = o.optString("embyUser", "");
                    reqEmbyPass = o.optString("embyPass", "");
                    reqEmbyKey = o.optString("embyKey", "");
                    hasEmbyFields = o.has("embyUrl") || o.has("embyUser") || o.has("embyPass") || o.has("embyKey");
                    mode = o.optString("mode", "search");
                    submit = o.has("submit") ? o.optBoolean("submit", true) : !"sync".equals(mode);

                } else if (ctype.contains("application/x-www-form-urlencoded")) {
                    Map<String, String> form = parseForm(bodyText);
                    keyword = form.containsKey("keyword") ? form.get("keyword") : "";
                    reqTmdbKey = form.containsKey("tmdbKey") ? form.get("tmdbKey") : "";
                    reqSubUrl = form.containsKey("subUrl") ? form.get("subUrl") : "";
                    reqSubName = form.containsKey("subName") ? form.get("subName") : "";
                    reqEmbyUrl = form.containsKey("embyUrl") ? form.get("embyUrl") : "";
                    reqEmbyUser = form.containsKey("embyUser") ? form.get("embyUser") : "";
                    reqEmbyPass = form.containsKey("embyPass") ? form.get("embyPass") : "";
                    reqEmbyKey = form.containsKey("embyKey") ? form.get("embyKey") : "";
                    hasEmbyFields = form.containsKey("embyUrl") || form.containsKey("embyUser") || form.containsKey("embyPass") || form.containsKey("embyKey");
                    mode = form.containsKey("mode") ? form.get("mode") : "search";
                    submit = !"sync".equals(mode) && !"clear".equals(mode);
                } else {
                    reply(out, 415, "application/json", "{\"ok\":false,\"message\":\"Unsupported Media Type\"}", false);
                    return;
                }
            } catch (Throwable t) {
                reply(out, 400, "application/json", "{\"ok\":false,\"message\":\"请求格式不正确\"}", false);
                return;
            }

            if ("settings".equals(pageMode)) {
                String tmdbKey = sanitizeSetting(reqTmdbKey, 512);
                String subUrl = sanitizeSetting(reqSubUrl, 2048);
                String subName = sanitizeSetting(reqSubName, 60);
                if (hasEmbyFields) {
                    currentEmbyUrl = sanitizeSetting(reqEmbyUrl, 2048);
                    currentEmbyUser = sanitizeSetting(reqEmbyUser, 128);
                    currentEmbyPass = sanitizeSetting(reqEmbyPass, 256);
                    currentEmbyKey = sanitizeSetting(reqEmbyKey, 512);
                }
                boolean addedSub = !subUrl.isEmpty();
                boolean embySaved = hasEmbyFields && !currentEmbyUrl.isEmpty();
                boolean embyCleared = hasEmbyFields && currentEmbyUrl.isEmpty();
                currentTmdbKey = tmdbKey;
                currentSubUrl = "";
                currentSubName = "";
                String message;
                if (addedSub) {
                    message = "已保存到电视，并添加订阅" + (subName.isEmpty() ? "" : "：" + subName)
                            + (embySaved ? "；Emby 配置已保存" : "");
                } else if (embySaved) {
                    message = "Emby 配置已保存到电视";
                } else if (embyCleared) {
                    message = "已断开电视上的 Emby 配置";
                } else {
                    message = tmdbKey.isEmpty() ? "已清空电视上的 TMDB Key" : "TMDB Key 已保存到电视";
                }
                JSObject resp = new JSObject();
                resp.put("ok", true);
                resp.put("mode", "settings");
                resp.put("tmdbKey", tmdbKey);
                resp.put("subUrl", subUrl);
                resp.put("subName", subName);
                resp.put("addedSub", addedSub);
                resp.put("embyUrl", hasEmbyFields ? currentEmbyUrl : "");
                resp.put("embyUser", hasEmbyFields ? currentEmbyUser : "");
                resp.put("embyPass", hasEmbyFields ? currentEmbyPass : "");
                resp.put("embyKey", hasEmbyFields ? currentEmbyKey : "");
                resp.put("embySaved", embySaved);
                resp.put("message", message);
                reply(out, 200, "application/json", resp.toString(), false);
                dispatchSettings(tmdbKey, subUrl, subName, addedSub, hasEmbyFields,
                        currentEmbyUrl, currentEmbyUser, currentEmbyPass, currentEmbyKey);
                return;
            }

            String clean = "clear".equals(mode) ? "" : sanitize(keyword);
            String message;
            String action;
            if ("clear".equals(mode)) {
                action = "clear";
                message = "已清空电视搜索框";
            } else if ("sync".equals(mode)) {
                if (clean.isEmpty()) {
                    reply(out, 400, "application/json", "{\"ok\":false,\"message\":\"请先输入片名\"}", false);
                    return;
                }
                action = "sync";
                message = "已同步到电视搜索框：" + clean;
            } else {
                if (clean.isEmpty()) {
                    reply(out, 400, "application/json", "{\"ok\":false,\"message\":\"请先输入片名\"}", false);
                    return;
                }
                action = "search";
                message = "已在电视发起搜索：" + clean;
            }

            currentKeyword = clean;
            if (!clean.isEmpty()) {
                recent.remove(clean);
                recent.add(0, clean);
                while (recent.size() > 8) recent.remove(recent.size() - 1);
            }

            JSObject resp = new JSObject();
            resp.put("ok", true);
            resp.put("keyword", clean);
            resp.put("action", action);
            resp.put("submitted", "search".equals(action) && submit);
            resp.put("message", message);
            reply(out, 200, "application/json", resp.toString(), false);

            dispatchKeyword(clean, action);
        } catch (Throwable ignore) {
        }
    }

    private void dispatchKeyword(final String keyword, final String action) {
        try {
            if (getActivity() != null) {
                getActivity().runOnUiThread(() -> {
                    JSObject data = new JSObject();
                    data.put("keyword", keyword);
                    data.put("action", action);
                    data.put("submit", "search".equals(action));
                    notifyListeners("keyword", data);
                });
            } else {
                JSObject data = new JSObject();
                data.put("keyword", keyword);
                data.put("action", action);
                data.put("submit", "search".equals(action));
                notifyListeners("keyword", data);
            }
        } catch (Throwable ignore) {
        }
    }

    private void dispatchSettings(final String tmdbKey, final String subUrl, final String subName, final boolean addedSub,
                                  final boolean hasEmby,
                                  final String embyUrl, final String embyUser, final String embyPass, final String embyKey) {
        try {
            Runnable fire = () -> {
                JSObject data = new JSObject();
                data.put("tmdbKey", tmdbKey);
                data.put("subUrl", subUrl);
                data.put("subName", subName);
                data.put("addedSub", addedSub);
                data.put("embyUrl", embyUrl);
                data.put("embyUser", embyUser);
                data.put("embyPass", embyPass);
                data.put("embyKey", embyKey);
                data.put("hasEmby", hasEmby);
                notifyListeners("settings", data);
            };
            if (getActivity() != null) getActivity().runOnUiThread(fire);
            else fire.run();
        } catch (Throwable ignore) {
        }
    }

    private boolean isLocalPeer(InetAddress peer) {
        if (peer == null) return false;
        try {
            if (peer.isLoopbackAddress() || peer.isSiteLocalAddress()) return true;
            // 部分路由/热点网段不属于 site-local，但同一局域网可直接连接；拒绝明显的公网地址
            return peer.isAnyLocalAddress();
        } catch (Throwable ignore) {
            return false;
        }
    }

    private boolean hostAllowed(String hostHeader, Socket s) {
        if (hostHeader == null || hostHeader.isEmpty()) return true;
        String host = hostHeader;
        if (host.startsWith("[")) {
            int end = host.indexOf(']');
            if (end > 0) host = host.substring(1, end);
        } else {
            int c = host.indexOf(':');
            if (c >= 0) host = host.substring(0, c);
        }
        host = host.trim().toLowerCase(Locale.ROOT);
        if (host.equals("localhost") || host.equals("127.0.0.1")) return true;
        try {
            InetAddress local = s.getLocalAddress();
            if (local != null && host.equals(local.getHostAddress())) return true;
        } catch (Throwable ignore) {
        }
        return host.equals(localIp());
    }

    private static Map<String, String> parseForm(String body) throws Exception {
        Map<String, String> map = new HashMap<String, String>();
        for (String pair : body.split("&")) {
            if (pair.isEmpty()) continue;
            int eq = pair.indexOf('=');
            String k = eq >= 0 ? pair.substring(0, eq) : pair;
            String v = eq >= 0 ? pair.substring(eq + 1) : "";
            map.put(URLDecoder.decode(k, "UTF-8"), URLDecoder.decode(v, "UTF-8"));
        }
        return map;
    }

    /** 清理手机发来的关键词：控制字符转空格，去掉 DEL，裁剪空白，最多 80 个码点 */
    public static String sanitize(String raw) {
        if (raw == null) return "";
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == '\r' || c == '\n' || c == '\t') sb.append(' ');
            else if (c >= 32 && c != 127) sb.append(c);
        }
        String out = sb.toString().trim();
        if (out.isEmpty()) return "";
        int cps = out.codePointCount(0, out.length());
        if (cps > 80) out = out.substring(0, out.offsetByCodePoints(0, 80)).trim();
        return out;
    }

    /** 清理设置页输入：去掉控制字符、压掉换行和首尾空白，并按字段限制长度 */
    private static String sanitizeSetting(String raw, int maxCp) {
        if (raw == null) return "";
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == '\r' || c == '\n' || c == '\t') sb.append(' ');
            else if (c >= 32 && c != 127) sb.append(c);
        }
        String out = sb.toString().replaceAll("\\s+", " ").trim();
        if (out.isEmpty()) return "";
        int cps = out.codePointCount(0, out.length());
        if (cps > maxCp) out = out.substring(0, out.offsetByCodePoints(0, maxCp)).trim();
        return out;
    }

    private static String escapeHtml(String raw) {
        if (raw == null) return "";
        StringBuilder sb = new StringBuilder(raw.length() + 16);
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == '&') sb.append("&amp;");
            else if (c == '<') sb.append("&lt;");
            else if (c == '>') sb.append("&gt;");
            else if (c == '"') sb.append("&quot;");
            else if (c == '\'') sb.append("&#39;");
            else sb.append(c);
        }
        return sb.toString();
    }

    private static String escapeJs(String raw) {
        if (raw == null) return "";
        return raw.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ").replace("\r", " ");
    }

    private JSONObject stateJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("mode", pageMode);
            o.put("current", currentKeyword);
            o.put("recent", new JSONArray(recent));
            o.put("tmdbKey", currentTmdbKey);
            o.put("subUrl", currentSubUrl);
            o.put("subName", currentSubName);
            o.put("embyUrl", currentEmbyUrl);
            o.put("embyUser", currentEmbyUser);
            o.put("embyPass", currentEmbyPass);
            o.put("embyKey", currentEmbyKey);
            o.put("expiresAt", expiresAt);
            return o;
        } catch (Throwable t) {
            return new JSONObject();
        }
    }

    private String renderPage() {
        return "settings".equals(pageMode) ? renderSettingsPage() : renderSearchPage();
    }

    private String renderSettingsPage() {
        String key = escapeHtml(currentTmdbKey);
        String subUrl = escapeHtml(currentSubUrl);
        String subName = escapeHtml(currentSubName);
        String embyUrl = escapeHtml(currentEmbyUrl);
        String embyUser = escapeHtml(currentEmbyUser);
        String embyPass = escapeHtml(currentEmbyPass);
        String embyKey = escapeHtml(currentEmbyKey);
        String pushUrl = escapeHtml(path + "/push");
        return "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover'>"
                + "<meta name='theme-color' content='#0e0f14'>"
                + "<title>MovieSMX 电视设置填写</title><style>"
                + "*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}"
                + "body{margin:0;background:#0e0f14;color:#f5f5f7;font:16px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;padding:18px 14px 32px}"
                + "main{max-width:480px;margin:1.5vh auto;background:#191b23;border:1px solid rgba(255,255,255,.09);border-radius:20px;padding:20px 18px;box-shadow:0 18px 48px rgba(0,0,0,.45)}"
                + ".eyebrow{font-size:12px;letter-spacing:.12em;color:#7cb8ff;font-weight:600}"
                + "h1{margin:6px 0 6px;font-size:22px}p.sub{margin:0 0 14px;color:#9ea2b0;font-size:13.5px;line-height:1.6}"
                + ".field{display:block;margin-top:14px}.field>span{display:block;margin-bottom:6px;font-size:13px;font-weight:600;color:#dfe3ec}"
                + ".field>small{display:block;margin:0 0 6px;color:#8f94a3;font-size:12px;line-height:1.5}"
                + ".sep{margin:20px 0 2px;padding-top:16px;border-top:1px solid rgba(255,255,255,.08);font-size:13px;font-weight:700;color:#7cb8ff;letter-spacing:.04em}"
                + "input[type=text],input[type=password],textarea{display:block;width:100%;padding:13px 14px;font-size:16px;color:#fff;background:#252834;border:1px solid rgba(255,255,255,.14);border-radius:13px;outline:none;font-family:inherit;line-height:1.45}"
                + "textarea{min-height:80px;resize:vertical;word-break:break-all}"
                + "input[type=text]:focus,input[type=password]:focus,textarea:focus{border-color:#5ac8fa;background:#2a2e3d}"
                + "button{margin-top:16px;width:100%;padding:14px;font-size:16px;font-weight:700;border-radius:14px;border:0;cursor:pointer;font-family:inherit;background:#f5f5f7;color:#101013}"
                + "button:active{transform:scale(.985)}button[disabled]{opacity:.55}"
                + ".msg{margin-top:14px;padding:11px 14px;border-radius:12px;background:rgba(90,200,250,.14);color:#b7e6ff;font-size:14px;display:none;word-break:break-word}"
                + ".foot{margin-top:14px;color:#6f7482;font-size:12.5px;line-height:1.6}"
                + "</style></head><body><main>"
                + "<div class='eyebrow'>MOVIESMX · TV SETTINGS</div>"
                + "<h1>手机填写 · 电视设置</h1>"
                + "<p class='sub'>设置页里所有需要打字的内容都在这里。填完点一次保存，电视上会自动保存并添加订阅。</p>"
                + "<form id='f' method='post' action='" + escapeHtml(path) + "'>"
                + "<label class='field'><span>TMDB API Key</span><small>用于首页高清背景；留空保存即清空电视上的 Key。</small>"
                + "<input id='tmdb' name='tmdbKey' type='text' maxlength='512' autocomplete='off' autocapitalize='off' spellcheck='false' placeholder='粘贴 TMDB v3 API Key 或 v4 Read Access Token' value=\"" + key + "\"></label>"
                + "<label class='field'><span>订阅地址</span><small>支持苹果 CMS、M3U、TVBox 与直播源；留空则只保存其他设置。</small>"
                + "<textarea id='subUrl' name='subUrl' maxlength='2048' autocomplete='off' autocapitalize='off' spellcheck='false' enterkeyhint='next' placeholder='粘贴订阅地址，例如：https://example.com/api.php/provide/vod/'>" + subUrl + "</textarea></label>"
                + "<label class='field'><span>名称（可选）</span>"
                + "<input id='subName' name='subName' type='text' maxlength='60' autocomplete='off' placeholder='例如：主力影视源' value=\"" + subName + "\"></label>"
                + "<div class='sep'>Emby 媒体库（电视顶部「Emby」页）</div>"
                + "<label class='field'><span>Emby 服务器地址</span><small>例如 http://192.168.1.10:8096；留空保存即断开电视上的 Emby 配置。</small>"
                + "<input id='embyUrl' name='embyUrl' type='text' maxlength='2048' autocomplete='off' autocapitalize='off' spellcheck='false' enterkeyhint='next' placeholder='http://192.168.1.10:8096' value=\"" + embyUrl + "\"></label>"
                + "<label class='field'><span>用户名（可选）</span><small>没有 API Key 时填 Emby 账号密码登录。</small>"
                + "<input id='embyUser' name='embyUser' type='text' maxlength='128' autocomplete='off' autocapitalize='off' spellcheck='false' placeholder='Emby 用户名' value=\"" + embyUser + "\"></label>"
                + "<label class='field'><span>密码（可选）</span>"
                + "<input id='embyPass' name='embyPass' type='password' maxlength='256' autocomplete='off' placeholder='Emby 密码' value=\"" + embyPass + "\"></label>"
                + "<label class='field'><span>API Key（可选）</span><small>可以直接填 Emby 后台生成的 API Key；填了它可不填账号密码。</small>"
                + "<input id='embyKey' name='embyKey' type='text' maxlength='512' autocomplete='off' autocapitalize='off' spellcheck='false' placeholder='Emby API Key' value=\"" + embyKey + "\"></label>"
                + "<button id='save' type='submit'>保存到电视</button>"
                + "</form>"
                + "<div id='msg' class='msg'></div>"
                + "<div class='foot'>请保持手机与电视连接同一个 Wi-Fi。保存后电视会立即写入设置；添加订阅后可回到电视点「同步全部订阅」，Emby 填好后可直接打开顶部「Emby」页。</div>"
                + "</main><script>(function(){"
                + "var f=document.getElementById('f'),tmdb=document.getElementById('tmdb'),url=document.getElementById('subUrl'),nm=document.getElementById('subName'),eu=document.getElementById('embyUrl'),euser=document.getElementById('embyUser'),epass=document.getElementById('embyPass'),ekey=document.getElementById('embyKey'),msg=document.getElementById('msg'),btn=document.getElementById('save');"
                + "function show(t,err){msg.style.display='block';msg.style.background=err?'rgba(255,99,99,.16)':'rgba(90,200,250,.14)';msg.style.color=err?'#ffb8b8':'#b7e6ff';msg.textContent=t;}"
                + "f.addEventListener('submit',function(e){"
                + "if(!window.fetch)return;e.preventDefault();btn.disabled=true;"
                + "fetch('" + pushUrl + "',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({tmdbKey:tmdb.value.trim(),subUrl:url.value.trim(),subName:nm.value.trim(),embyUrl:eu.value.trim(),embyUser:euser.value.trim(),embyPass:epass.value,embyKey:ekey.value.trim()})})"
                + ".then(function(r){return r.json().then(function(j){return{status:r.status,body:j};});})"
                + ".then(function(x){btn.disabled=false;show(x.body.message||(x.body.ok?'已保存到电视':'保存失败'),!x.body.ok);"
                + "if(x.body.ok){if(x.body.addedSub){url.value='';nm.value='';}if(typeof x.body.tmdbKey==='string')tmdb.value=x.body.tmdbKey;if(typeof x.body.embyUrl==='string')eu.value=x.body.embyUrl;if(typeof x.body.embyUser==='string')euser.value=x.body.embyUser;if(typeof x.body.embyPass==='string')epass.value=x.body.embyPass;if(typeof x.body.embyKey==='string')ekey.value=x.body.embyKey;}})"
                + ".catch(function(){btn.disabled=false;show('无法连接电视，请确认电视上的扫码窗口仍然打开',true);});"
                + "});"
                + "})();</script></body></html>";
    }

    private String renderSearchPage() {
        String kw = escapeHtml(currentKeyword);
        String pushUrl = escapeHtml(path + "/push");
        StringBuilder chips = new StringBuilder();
        List<String> snap;
        synchronized (recent) {
            snap = new ArrayList<String>(recent);
        }
        if (!snap.isEmpty()) {
            chips.append("<div class='sec'><div class='lbl'>最近搜索</div><div class='chips'>");
            for (String k : snap) {
                chips.append("<button type='button' class='chip' data-kw='")
                        .append(escapeHtml(k))
                        .append("'>")
                        .append(escapeHtml(k))
                        .append("</button>");
            }
            chips.append("</div></div>");
        }

        return "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover'>"
                + "<meta name='theme-color' content='#0e0f14'>"
                + "<title>MovieSMX 电视搜索输入</title><style>"
                + "*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}"
                + "body{margin:0;background:#0e0f14;color:#f5f5f7;font:16px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;padding:20px 16px 32px}"
                + "main{max-width:480px;margin:2vh auto;background:#191b23;border:1px solid rgba(255,255,255,.09);border-radius:20px;padding:22px;box-shadow:0 18px 48px rgba(0,0,0,.45)}"
                + ".eyebrow{font-size:12px;letter-spacing:.12em;color:#7cb8ff;font-weight:600}"
                + "h1{margin:6px 0 8px;font-size:22px}p.sub{margin:0 0 16px;color:#9ea2b0;font-size:14px}"
                + "input[type=text]{width:100%;padding:14px 16px;font-size:17px;color:#fff;background:#252834;border:1px solid rgba(255,255,255,.14);border-radius:14px;outline:none}"
                + "input[type=text]:focus{border-color:#5ac8fa;background:#2a2e3d}"
                + ".actions{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}"
                + "button{padding:13px 14px;font-size:15px;font-weight:600;border-radius:13px;border:0;cursor:pointer;font-family:inherit}"
                + ".primary{grid-column:1/-1;background:#f5f5f7;color:#101013;font-size:16px}"
                + ".secondary{background:#282c3a;color:#e7e9f0;border:1px solid rgba(255,255,255,.1)}"
                + "button:active{transform:scale(.985)}"
                + ".msg{margin-top:14px;padding:11px 14px;border-radius:12px;background:rgba(90,200,250,.14);color:#b7e6ff;font-size:14px;display:none;word-break:break-word}"
                + ".sec{margin-top:18px;padding-top:14px;border-top:1px solid rgba(255,255,255,.08)}"
                + ".lbl{font-size:12.5px;color:#9ea2b0;margin-bottom:8px}"
                + ".chips{display:flex;flex-wrap:wrap;gap:8px}"
                + ".chip{padding:7px 13px;font-size:13.5px;font-weight:500;border-radius:999px;background:#262936;color:#dfe2ec;border:1px solid rgba(255,255,255,.09)}"
                + ".foot{margin-top:16px;color:#6f7482;font-size:12.5px;line-height:1.6}"
                + "</style></head><body><main>"
                + "<div class='eyebrow'>MOVIESMX · TV SEARCH</div>"
                + "<h1>手机输入 · 电视搜片</h1>"
                + "<p class='sub'>输入中文片名、演员或拼音，点击搜索即可同步到电视全站搜索。</p>"
                + "<form id='f' method='post' action='" + escapeHtml(path) + "'>"
                + "<input id='kw' name='keyword' type='text' maxlength='80' autocomplete='off' autocapitalize='off' spellcheck='false' enterkeyhint='search' placeholder='输入片名，例如：复仇者联盟5 / 三体…' value=\"" + kw + "\" autofocus>"
                + "<input id='mode' name='mode' type='hidden' value='search'>"
                + "<div class='actions'>"
                + "<button type='submit' class='primary' data-mode='search'>立即在电视上搜索</button>"
                + "<button type='submit' class='secondary' data-mode='sync'>仅同步文字</button>"
                + "<button type='submit' class='secondary' data-mode='clear'>清空输入框</button>"
                + "</div></form>"
                + "<div id='msg' class='msg'></div>"
                + chips
                + "<div class='foot'>请保持手机与电视连接同一个 Wi-Fi，页面打开期间可连续输入。</div>"
                + "</main><script>(function(){"
                + "var f=document.getElementById('f'),kw=document.getElementById('kw'),md=document.getElementById('mode'),msg=document.getElementById('msg');"
                + "function show(t,err){msg.style.display='block';msg.style.background=err?'rgba(255,99,99,.16)':'rgba(90,200,250,.14)';msg.style.color=err?'#ffb8b8':'#b7e6ff';msg.textContent=t;}"
                + "function send(mode){md.value=mode;var val=mode==='clear'?'':kw.value.trim();if(mode==='clear')kw.value='';"
                + "fetch('" + pushUrl + "',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({keyword:val,mode:mode,submit:mode==='search'})})"
                + ".then(function(r){return r.json().then(function(j){return{status:r.status,body:j};});})"
                + ".then(function(x){show(x.body.message||(x.body.ok?'已发送':'发送失败'),!x.body.ok);if(x.body.ok&&mode==='search'){kw.blur();}})"
                + ".catch(function(){show('无法连接电视，请确认电视上的扫码窗口仍然打开',true);});}"
                + "var btns=f.querySelectorAll('button[data-mode]');for(var i=0;i<btns.length;i++){(function(b){b.addEventListener('click',function(e){if(window.fetch){e.preventDefault();send(b.getAttribute('data-mode'));}});})(btns[i]);}"
                + "f.addEventListener('submit',function(e){if(window.fetch){e.preventDefault();send(md.value||'search');}});"
                + "var chips=document.querySelectorAll('.chip');for(var j=0;j<chips.length;j++){(function(c){c.addEventListener('click',function(){kw.value=c.getAttribute('data-kw')||'';send('search');});})(chips[j]);}"
                + "})();</script></body></html>";
    }

    private void reply(OutputStream rawOut, int code, String contentType, String body, boolean headOnly) {
        try {
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            String reason;
            switch (code) {
                case 200: reason = "OK"; break;
                case 400: reason = "Bad Request"; break;
                case 403: reason = "Forbidden"; break;
                case 404: reason = "Not Found"; break;
                case 405: reason = "Method Not Allowed"; break;
                case 410: reason = "Gone"; break;
                case 413: reason = "Payload Too Large"; break;
                case 415: reason = "Unsupported Media Type"; break;
                default: reason = "Error"; break;
            }
            String head = "HTTP/1.1 " + code + " " + reason + "\r\n"
                    + "Content-Type: " + contentType + "\r\n"
                    + "Content-Length: " + bytes.length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "X-Content-Type-Options: nosniff\r\n"
                    + "X-Frame-Options: DENY\r\n"
                    + "Referrer-Policy: no-referrer\r\n"
                    + "Connection: close\r\n\r\n";
            rawOut.write(head.getBytes(StandardCharsets.US_ASCII));
            if (!headOnly) rawOut.write(bytes);
            rawOut.flush();
        } catch (Throwable ignore) {
        }
    }
}