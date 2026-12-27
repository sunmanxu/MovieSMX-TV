package com.github.catvod.crawler;

import android.util.Log;

/** 爬虫日志入口，部分合并版 TVBox 爬虫会直接调用。 */
public class SpiderDebug {

    private static final String TAG = "TvSpider";

    public static void log(String msg) {
        try {
            if (msg != null && msg.length() > 0) Log.d(TAG, msg.length() > 2000 ? msg.substring(0, 2000) : msg);
        } catch (Throwable ignore) {
        }
    }

    public static void log(Throwable t) {
        try {
            if (t != null) Log.w(TAG, t.toString());
        } catch (Throwable ignore) {
        }
    }

    public static void log(String msg, Throwable t) {
        log(msg);
        log(t);
    }
}