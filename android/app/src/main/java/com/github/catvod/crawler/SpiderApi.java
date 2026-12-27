package com.github.catvod.crawler;

/** 少量爬虫会调用的日志辅助入口。 */
public class SpiderApi {

    public static void log(String msg) {
        SpiderDebug.log(msg);
    }
}