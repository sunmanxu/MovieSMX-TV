package com.github.catvod.utils;

import java.net.URL;

/** URL 相对地址解析辅助。 */
public class UriUtil {

    public static String resolve(String base, String relative) {
        if (relative == null) return "";
        if (relative.startsWith("http://") || relative.startsWith("https://")) return relative;
        if (base == null || base.isEmpty()) return relative;
        try {
            return new URL(new URL(base), relative).toString();
        } catch (Throwable ignore) {
            return relative;
        }
    }
}