package cn.sunmanxu.moviesmx.phone;

import android.content.Context;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.github.catvod.crawler.Spider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import dalvik.system.DexClassLoader;

/**
 * TV 端 TVBox Java Spider（csp_）运行时：
 * 把订阅里的 spider/jar 下载到本地，用 DexClassLoader 加载其中的 classes.dex，
 * 宿主提供 com.github.catvod.crawler.Spider 基类与 OkHttp，直接调用爬虫的
 * home / category / search / detail / playerContent，并转成 MovieSMX 的 JSON 对象。
 */
@CapacitorPlugin(name = "TvSpider")
public class TvSpiderPlugin extends Plugin {

    private static final String TAG = "TvSpider";
    private static final int CONNECT_TIMEOUT = 15000;
    private static final int READ_TIMEOUT = 20000;

    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private final Object cacheLock = new Object();
    private final Map<String, SpiderEntry> entries = new ConcurrentHashMap<String, SpiderEntry>();
    private final Map<String, ClassLoader> loaders = new ConcurrentHashMap<String, ClassLoader>();

    private static final class SpiderEntry {
        final Spider spider;
        final String jarUrl;
        final String ext;

        SpiderEntry(Spider spider, String jarUrl, String ext) {
            this.spider = spider;
            this.jarUrl = jarUrl;
            this.ext = ext;
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("backend", "android-dex");
        call.resolve(r);
    }

    @PluginMethod
    public void request(PluginCall call) {
        call.setKeepAlive(true);
        pool.execute(() -> handleRequest(call));
    }

    private void handleRequest(PluginCall call) {
        try {
            JSONObject data = call.getData();
            String key = data.optString("key", "");
            String action = data.optString("action", "");
            JSONObject config = data.optJSONObject("config");
            JSONObject params = data.optJSONObject("params");
            if (params == null) params = new JSONObject();
            if (config == null) throw new Exception("缺少 Java Spider 运行配置");

            JSONObject site = findSite(config, key);
            if (site == null) throw new Exception("运行配置里找不到站点：" + key);

            SpiderEntry entry = getEntry(key, config, site);
            String raw = invokeAction(entry.spider, action, params);
            JSONObject result = parseResult(raw);

            JSObject out = new JSObject();
            out.put("result", JSObject.fromJSONObject(result));
            call.resolve(out);
        } catch (Throwable t) {
            JSObject out = new JSObject();
            String msg = t.getMessage();
            out.put("error", msg == null || msg.isEmpty() ? t.getClass().getSimpleName() : msg);
            call.resolve(out);
        } finally {
            try {
                call.setKeepAlive(false);
            } catch (Throwable ignore) {
            }
        }
    }

    private JSONObject findSite(JSONObject config, String key) throws Exception {
        JSONArray sites = config.optJSONArray("sites");
        if (sites == null) return null;
        JSONObject first = null;
        for (int i = 0; i < sites.length(); i++) {
            JSONObject s = sites.optJSONObject(i);
            if (s == null) continue;
            if (first == null) first = s;
            if (key != null && !key.isEmpty() && key.equals(s.optString("key", ""))) return s;
        }
        return first;
    }

    private SpiderEntry getEntry(String key, JSONObject config, JSONObject site) throws Exception {
        String api = site.optString("api", "");
        String jarRaw = site.optString("jar", "");
        if (jarRaw == null || jarRaw.isEmpty()) jarRaw = config.optString("spider", "");
        String jarUrl = cleanJarUrl(jarRaw);
        if (jarUrl.isEmpty()) throw new Exception("该站点没有配置 spider/jar 地址");
        String ext = extString(site.opt("ext"));
        String cacheKey = key + "|" + jarUrl + "|" + ext;

        SpiderEntry existing = entries.get(cacheKey);
        if (existing != null) return existing;
        synchronized (cacheLock) {
            existing = entries.get(cacheKey);
            if (existing != null) return existing;

            ClassLoader loader = getClassLoader(jarUrl);
            String className = classNameOf(api);
            Class<?> clazz;
            try {
                clazz = Class.forName(className, true, loader);
            } catch (ClassNotFoundException e) {
                throw new Exception("爬虫 jar 里找不到类 " + className);
            }
            if (!Spider.class.isAssignableFrom(clazz)) {
                throw new Exception("爬虫类没有继承 com.github.catvod.crawler.Spider：" + className);
            }
            try {
                Class<?> initClass = Class.forName("com.github.catvod.spider.Init", true, loader);
                try {
                    java.lang.reflect.Method initMethod = initClass.getMethod("init", Context.class);
                    initMethod.invoke(null, getContext());
                } catch (Throwable ignore) {
                }
            } catch (Throwable ignore) {
            }
            Spider spider;
            try {
                spider = (Spider) clazz.getDeclaredConstructor().newInstance();
            } catch (Throwable t) {
                throw new Exception("创建爬虫实例失败：" + shortMessage(t));
            }
            try {
                spider.siteKey = key;
            } catch (Throwable ignore) {
            }
            try {
                spider.init(getContext(), ext);
            } catch (Throwable t) {
                throw new Exception("初始化爬虫失败：" + shortMessage(t));
            }
            SpiderEntry created = new SpiderEntry(spider, jarUrl, ext);
            entries.put(cacheKey, created);
            return created;
        }
    }

    private ClassLoader getClassLoader(String jarUrl) throws Exception {
        ClassLoader existing = loaders.get(jarUrl);
        if (existing != null) return existing;
        File jar = downloadJar(jarUrl);
        File dexOut = new File(getContext().getCacheDir(), "tvspider-dex");
        if (!dexOut.exists()) dexOut.mkdirs();
        DexClassLoader loader = new DexClassLoader(
                jar.getAbsolutePath(),
                dexOut.getAbsolutePath(),
                null,
                TvSpiderPlugin.class.getClassLoader());
        ClassLoader prev = loaders.putIfAbsent(jarUrl, loader);
        return prev != null ? prev : loader;
    }

    private File downloadJar(String jarUrl) throws Exception {
        String hash = sha1(jarUrl);
        File dir = new File(getContext().getFilesDir(), "tvspider-jars");
        if (!dir.exists()) dir.mkdirs();
        File out = new File(dir, hash + ".jar");
        if (out.exists() && out.length() > 64) return out;
        File tmp = new File(dir, hash + ".tmp");
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(jarUrl).openConnection();
            conn.setConnectTimeout(CONNECT_TIMEOUT);
            conn.setReadTimeout(READ_TIMEOUT);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0");
            conn.setRequestProperty("Accept-Encoding", "identity");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) throw new Exception("下载蜘蛛 jar 失败（HTTP " + code + "）");
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream fos = new FileOutputStream(tmp)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
            }
            if (tmp.length() <= 64) throw new Exception("下载到的蜘蛛 jar 是空文件");
            if (out.exists()) out.delete();
            if (!tmp.renameTo(out)) {
                try (InputStream in = new BufferedInputStream(new java.io.FileInputStream(tmp));
                     FileOutputStream fos = new FileOutputStream(out)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
                }
                tmp.delete();
            }
            return out;
        } finally {
            if (conn != null) conn.disconnect();
            if (tmp.exists()) tmp.delete();
        }
    }

    private static String cleanJarUrl(String raw) {
        String s = raw == null ? "" : raw.trim();
        int idx = s.indexOf(";md5;");
        if (idx >= 0) s = s.substring(0, idx).trim();
        return s;
    }

    private static String classNameOf(String api) throws Exception {
        String s = api == null ? "" : api.trim();
        if (s.startsWith("csp_")) s = s.substring(4);
        if (s.isEmpty()) throw new Exception("csp_ 站点缺少类名");
        if (s.indexOf('.') >= 0) return s;
        return "com.github.catvod.spider." + s;
    }

    private static String extString(Object ext) {
        if (ext == null) return "";
        if (ext instanceof JSONObject) return ext.toString();
        if (ext instanceof JSONArray) return ext.toString();
        if (ext instanceof String) return (String) ext;
        return String.valueOf(ext);
    }

    private static String invokeAction(Spider spider, String action, JSONObject params) throws Exception {
        String act = action == null ? "" : action.toLowerCase();
        if ("home".equals(act)) {
            return spider.homeContent(false);
        }
        if ("category".equals(act)) {
            String tid = params.optString("id", params.optString("tid", ""));
            String pg = params.optString("page", "1");
            HashMap<String, String> extend = new HashMap<String, String>();
            JSONObject ext = params.optJSONObject("extend");
            if (ext != null) {
                Iterator<String> keys = ext.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    extend.put(k, ext.optString(k, ""));
                }
            }
            return spider.categoryContent(tid, pg, false, extend);
        }
        if ("search".equals(act)) {
            String wd = params.optString("wd", params.optString("key", ""));
            boolean quick = params.optBoolean("quick", false);
            String out = spider.searchContent(wd, quick);
            if (out == null || out.trim().isEmpty()) {
                out = spider.searchContent(wd, quick, "1");
            }
            return out;
        }
        if ("detail".equals(act)) {
            String id = params.optString("id", "");
            return spider.detailContent(Collections.singletonList(id));
        }
        if ("play".equals(act)) {
            String flag = params.optString("flag", params.optString("from", ""));
            String id = params.optString("id", params.optString("url", ""));
            return spider.playerContent(flag, id, new ArrayList<String>());
        }
        throw new Exception("不支持的 Java Spider 动作：" + action);
    }

    private static JSONObject parseResult(String raw) throws Exception {
        if (raw == null) return new JSONObject();
        String s = raw.trim();
        if (s.isEmpty()) return new JSONObject();
        try {
            if (s.startsWith("[")) {
                JSONObject out = new JSONObject();
                out.put("list", new JSONArray(s));
                return out;
            }
            if (s.startsWith("{")) return new JSONObject(s);
        } catch (Throwable t) {
            throw new Exception("爬虫返回的 JSON 解析失败：" + shortMessage(t));
        }
        throw new Exception("爬虫返回的不是 JSON 内容");
    }

    private static String shortMessage(Throwable t) {
        if (t == null) return "未知错误";
        String m = t.getMessage();
        if (m == null || m.isEmpty()) return t.getClass().getSimpleName();
        return m.length() > 240 ? m.substring(0, 240) : m;
    }

    private static String sha1(String text) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] bytes = md.digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(bytes.length * 2);
            for (byte b : bytes) sb.append(String.format("%02x", b & 0xff));
            return sb.toString();
        } catch (Throwable t) {
            return Integer.toHexString(text.hashCode());
        }
    }
}