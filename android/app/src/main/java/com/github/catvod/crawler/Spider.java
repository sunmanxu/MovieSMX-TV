package com.github.catvod.crawler;

import android.app.Activity;
import android.content.Context;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import okhttp3.Dns;

/**
 * TVBox / CatVod 爬虫基类（Android 端最小宿主实现）。
 *
 * 第三方 csp_ 爬虫 jar 里的类继承自这个包名和类名；应用把它打进自己的 dex，
 * 由 DexClassLoader 加载爬虫 jar 时父加载器优先命中这里，和 TVBox 宿主的做法一致。
 */
public class Spider {

    public String siteKey;

    public void init(Context context) throws Exception {
    }

    public void init(Context context, String extend) throws Exception {
        init(context);
        try {
            Class<?> initClass = Class.forName("com.github.catvod.spider.Init");
            Method get = initClass.getMethod("get");
            Object instance = get.invoke(null);
            Field c = initClass.getDeclaredField("c");
            c.setAccessible(true);
            if (c.get(instance) == null) {
                c.set(instance, context.getApplicationContext() != null ? context.getApplicationContext() : context);
            }
        } catch (Throwable ignore) {
        }
    }

    public String homeContent(boolean filter) throws Exception {
        return "";
    }

    public String homeVideoContent() throws Exception {
        return "";
    }

    public String categoryContent(String tid, String pg, boolean filter, HashMap<String, String> extend)
            throws Exception {
        return "";
    }

    public String detailContent(List<String> ids) throws Exception {
        return "";
    }

    public String searchContent(String key, boolean quick) throws Exception {
        return "";
    }

    public String searchContent(String key, boolean quick, String pg) throws Exception {
        return "";
    }

    public String playerContent(String flag, String id, List<String> vipFlags) throws Exception {
        return "";
    }

    public String liveContent(String url) throws Exception {
        return "";
    }

    public boolean manualVideoCheck() throws Exception {
        return false;
    }

    public boolean isVideoFormat(String url) throws Exception {
        return false;
    }

    public String action(String action) throws Exception {
        return "";
    }

    public void destroy() {
    }

    public static Dns safeDns() {
        return Dns.SYSTEM;
    }

    public Activity getActivity() {
        return null;
    }

    public String getProxyUrl() {
        return "";
    }

    public String getProxyUrl(Map<String, String> params) {
        return "";
    }

    public Object[] proxy(Map<String, String> params) throws Exception {
        return null;
    }
}