package cn.sunmanxu.moviesmx.tv;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.NotificationCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

/** 极小的系统壳层插件：播放页沉浸全屏 + App 内更新（下载 APK、通知栏进度、拉起系统安装器） */
@CapacitorPlugin(name = "Shell")
public class ShellPlugin extends Plugin {

    private static final String CH_ID = "smx_update";
    private static final int NID = 7701;

    private Thread dlThread;
    private volatile boolean dlCancel;

    @PluginMethod
    public void setImmersive(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        if (getActivity() instanceof MainActivity) {
            ((MainActivity) getActivity()).setImmersive(on);
        }
        call.resolve();
    }

    /** 是否允许本应用安装 APK（Android 8+ 需要用户授权一次） */
    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject r = new JSObject();
        boolean ok = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ok = getContext().getPackageManager().canRequestPackageInstalls();
        }
        r.put("granted", ok);
        call.resolve(r);
    }

    /** 跳系统「安装未知应用」授权页 */
    @PluginMethod
    public void requestInstallPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            } catch (Exception e) {
                Intent i2 = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getContext().getPackageName()));
                i2.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i2);
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        dlCancel = true;
        cancelNotice();
        call.resolve();
    }

    /**
     * 在 App 内下载 APK 到私有缓存目录。
     * - 支持断点续传（.part 文件），reset=true 时清掉重下（换源时用）
     * - 通知栏常驻进度条
     * - 下完校验 zip 头，挡掉镜像返回的 HTML 错误页
     * resolve: { path, size }
     */
    @PluginMethod
    public void download(final PluginCall call) {
        final String url = call.getString("url");
        final String fileName = call.getString("fileName", "update.apk");
        final boolean reset = Boolean.TRUE.equals(call.getBoolean("reset", false));
        if (url == null || url.isEmpty()) {
            call.reject("缺少下载地址");
            return;
        }
        if (dlThread != null && dlThread.isAlive()) {
            call.reject("已有下载在进行");
            return;
        }

        final File dir = new File(getContext().getCacheDir(), "update");
        if (!dir.exists() && !dir.mkdirs()) {
            call.reject("无法创建缓存目录");
            return;
        }
        final File out = new File(dir, fileName);
        final File part = new File(dir, fileName + ".part");
        dlCancel = false;
        if (reset && part.exists()) part.delete();

        ensureChannel();
        askNotifyPermission();
        showProgress(0, 0, 0, true);

        dlThread = new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                FileOutputStream fos = null;
                try {
                    long startAt = part.exists() ? part.length() : 0L;
                    conn = open(url, startAt);
                    int code = conn.getResponseCode();
                    if (startAt > 0 && code == HttpURLConnection.HTTP_OK) {
                        startAt = 0L;
                    } else if (startAt > 0 && code != HttpURLConnection.HTTP_PARTIAL) {
                        startAt = 0L;
                        conn.disconnect();
                        conn = open(url, 0L);
                    }
                    long total = conn.getContentLengthLong();
                    if (total > 0) total += startAt;

                    InputStream in = conn.getInputStream();
                    fos = new FileOutputStream(part, startAt > 0);

                    byte[] buf = new byte[64 * 1024];
                    long got = startAt;
                    long lastTick = 0L;
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        if (dlCancel) throw new IOException("cancelled");
                        fos.write(buf, 0, n);
                        got += n;
                        long now = System.currentTimeMillis();
                        int percent = total > 0 ? (int) (got * 100 / total) : 0;
                        if (now - lastTick > 250) {
                            lastTick = now;
                            showProgress(percent, got, total, total <= 0);
                            JSObject p = new JSObject();
                            p.put("received", got);
                            p.put("total", total);
                            p.put("percent", percent);
                            notifyListeners("progress", p);
                        }
                    }
                    fos.flush();
                    fos.close();
                    fos = null;
                    in.close();

                    if (!isApk(part)) throw new IOException("下载到的不是安装包（可能被镜像拦截）");
                    if (total > 0 && part.length() != total) throw new IOException("下载不完整");

                    if (out.exists() && !out.delete()) throw new IOException("旧文件删不掉");
                    if (!part.renameTo(out)) throw new IOException("改名失败");

                    showDone(out);
                    JSObject r = new JSObject();
                    r.put("path", out.getAbsolutePath());
                    r.put("size", out.length());
                    call.resolve(r);
                } catch (Exception e) {
                    String msg = e.getMessage() == null ? "下载失败" : e.getMessage();
                    if (!"cancelled".equals(msg)) cancelNotice();
                    call.reject("cancelled".equals(msg) ? "已取消" : msg);
                } finally {
                    try {
                        if (fos != null) fos.close();
                    } catch (IOException ignored) {
                    }
                    if (conn != null) conn.disconnect();
                }
            }
        }, "smx-apk-download");
        dlThread.start();
    }

    /** 拉起系统安装器（FileProvider 授权读） */
    @PluginMethod
    public void install(PluginCall call) {
        String path = call.getString("path");
        if (path == null) {
            call.reject("缺少文件路径");
            return;
        }
        File f = new File(path);
        if (!f.exists() || f.length() <= 0) {
            call.reject("安装包不存在");
            return;
        }
        try {
            startInstaller(f);
            call.resolve();
        } catch (Exception e) {
            call.reject("拉起安装器失败：" + e.getMessage());
        }
    }

    /** 已下载好的安装包（用于重进 App 后续装） */
    @PluginMethod
    public void cachedApk(PluginCall call) {
        File dir = new File(getContext().getCacheDir(), "update");
        JSObject r = new JSObject();
        r.put("path", "");
        r.put("size", 0);
        File[] fs = dir.listFiles();
        if (fs != null) {
            for (File f : fs) {
                if (f.getName().endsWith(".apk") && f.length() > 0 && isApk(f)) {
                    r.put("path", f.getAbsolutePath());
                    r.put("size", f.length());
                    r.put("name", f.getName());
                    break;
                }
            }
        }
        call.resolve(r);
    }

    /* ------------------------------------------------ 下载辅助 */

    private HttpURLConnection open(String urlStr, long startAt) throws IOException {
        String cur = urlStr;
        for (int hop = 0; hop < 8; hop++) {
            URL u = new URL(cur);
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(10000);
            c.setReadTimeout(30000);
            c.setRequestProperty("User-Agent", "MovieSMX-Android");
            c.setRequestProperty("Accept", "*/*");
            if (startAt > 0) c.setRequestProperty("Range", "bytes=" + startAt + "-");
            int code = c.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new IOException("重定向无地址");
                cur = loc.startsWith("http") ? loc : new URL(u, loc).toString();
                continue;
            }
            return c;
        }
        throw new IOException("重定向过多");
    }

    /** zip 头两个字节是 PK，用它挡掉镜像返回的 HTML 错误页 */
    private boolean isApk(File f) {
        if (!f.exists() || f.length() < 4) return false;
        FileInputStream in = null;
        try {
            in = new FileInputStream(f);
            int a = in.read();
            int b = in.read();
            return a == 0x50 && b == 0x4B;
        } catch (IOException e) {
            return false;
        } finally {
            try {
                if (in != null) in.close();
            } catch (IOException ignored) {
            }
        }
    }

    private void startInstaller(File f) {
        Uri uri = FileProvider.getUriForFile(getContext(),
                getContext().getPackageName() + ".fileprovider", f);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
    }

    /* ------------------------------------------------ 通知栏 */

    private NotificationManager nm() {
        return (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CH_ID, "App 更新下载",
                    NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm().createNotificationChannel(ch);
        }
    }

    private void askNotifyPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (getContext().checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                try {
                    getActivity().requestPermissions(
                            new String[]{Manifest.permission.POST_NOTIFICATIONS}, 9101);
                } catch (Exception ignored) {
                }
            }
        }
    }

    private static String mb(long v) {
        if (v <= 0) return "0 MB";
        return String.format(Locale.US, "%.1f MB", v / 1024.0 / 1024.0);
    }

    private void showProgress(int percent, long got, long total, boolean indeterminate) {
        try {
            NotificationCompat.Builder b = new NotificationCompat.Builder(getContext(), CH_ID)
                    .setSmallIcon(android.R.drawable.stat_sys_download)
                    .setContentTitle(indeterminate ? "正在下载更新" : "正在下载更新 " + percent + "%")
                    .setContentText(total > 0 ? mb(got) + " / " + mb(total) : mb(got))
                    .setProgress(100, Math.max(0, Math.min(100, percent)), indeterminate)
                    .setOngoing(true)
                    .setOnlyAlertOnce(true)
                    .setPriority(NotificationCompat.PRIORITY_LOW);
            nm().notify(NID, b.build());
        } catch (Exception ignored) {
        }
    }

    private void showDone(File f) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            Uri uri = FileProvider.getUriForFile(getContext(),
                    getContext().getPackageName() + ".fileprovider", f);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            PendingIntent pi = PendingIntent.getActivity(getContext(), 9102, i,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            NotificationCompat.Builder b = new NotificationCompat.Builder(getContext(), CH_ID)
                    .setSmallIcon(android.R.drawable.stat_sys_download_done)
                    .setContentTitle("更新已下载完成")
                    .setContentText("点这里安装 " + mb(f.length()))
                    .setProgress(0, 0, false)
                    .setOngoing(false)
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .setPriority(NotificationCompat.PRIORITY_DEFAULT);
            nm().notify(NID, b.build());
        } catch (Exception ignored) {
        }
    }

    private void cancelNotice() {
        try {
            nm().cancel(NID);
        } catch (Exception ignored) {
        }
    }
}
