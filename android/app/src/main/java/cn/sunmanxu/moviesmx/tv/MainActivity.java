package cn.sunmanxu.moviesmx.tv;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

/**
 * 系统栏处理约定（所有安卓项目统一按这套来，参照 MusicSMX 安卓版）：
 *
 * 1) 真 edge-to-edge：WebView 一直铺到屏幕最边上，状态栏 / 任务栏本身画成**完全透明**，
 *    并且关掉系统的对比度遮罩（setNavigationBarContrastEnforced(false)）——
 *    那条"白条 / 灰条"就是这层系统遮罩垫出来的，不关掉永远有一条色带。
 *    于是系统栏那一条露出来的是软件自己的背景，视觉上连续。
 * 2) 让位交给网页：DecorView 的 padding 必须清零（原生加 padding 就是色条的来源），
 *    只把真实 insets 换算成 CSS 像素推给渲染层（--inset-*），
 *    由 CSS 在「顶栏 / 侧栏 / 内容区」内部留白，背景照样铺满。
 * 3) 播放页：进入时 hide(systemBars()) 全屏沉浸，退出时 show() 恢复，
 *    上滑可临时唤出，随后自动隐藏。
 */
public class MainActivity extends BridgeActivity {

    private int lastT = 0;
    private int lastR = 0;
    private int lastB = 0;
    private int lastL = 0;
    /** 软键盘是否开着：开着就把方向键让回系统，别跟输入法抢 */
    private boolean imeUp = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 自定义插件要在 super.onCreate 之前注册
        registerPlugin(ShellPlugin.class);
        super.onCreate(savedInstanceState);

        final WebView web = getBridge().getWebView();

        // 看片时别自动息屏
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        applyEdgeToEdge(web);
        applyInsetsBridge(web);

        // 页面这时可能还没加载完，补推几次，最后几次落在页面就绪之后
        final View decor = getWindow().getDecorView();
        for (int i = 0; i < 5; i++) {
            decor.postDelayed(this::repushInsets, 400L * (i + 1));
        }
    }

    /** 让内容铺满整屏（含状态栏 / 导航栏区域），系统栏本身画成透明 */
    private void applyEdgeToEdge(final WebView web) {
        try {
            WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= 29) {
                // 手势条 / 三键那一块别垫系统默认的半透明遮罩，否则底部又是一条灰带
                getWindow().setNavigationBarDividerColor(Color.TRANSPARENT);
                getWindow().setNavigationBarContrastEnforced(false);
                getWindow().setStatusBarContrastEnforced(false);
            }
            getWindow().getDecorView().setBackgroundColor(Color.TRANSPARENT);
            // WebView 自己默认白底，透明掉才能看到网页自己的背景
            if (web != null) web.setBackgroundColor(0x00000000);
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "applyEdgeToEdge failed", t);
        }
    }

    /** 监听 insets：清掉原生 padding，只把数值推给网页 */
    private void applyInsetsBridge(final WebView web) {
        try {
            final View decor = getWindow().getDecorView();
            decor.setFitsSystemWindows(false);
            ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
                Insets bars = insets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                imeUp = ime.bottom > 0;
                lastT = bars.top;
                lastR = bars.right;
                lastL = bars.left;
                // 输入法弹出时也算进底部，输入框不会被挡
                lastB = Math.max(bars.bottom, ime.bottom);
                // 关键：原生这层 padding 就是"深灰横条"的来源，必须清零
                v.setPadding(0, 0, 0, 0);
                pushInsetsToWeb(web, lastT, lastR, lastB, lastL);
                return insets;
            });
            ViewCompat.requestApplyInsets(decor);
            decor.requestLayout();
            pushInsetsToWeb(web, lastT, lastR, lastB, lastL);
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "applyInsetsBridge failed", t);
        }
    }

    private void repushInsets() {
        final WebView web = getBridge().getWebView();
        final View decor = getWindow().getDecorView();
        WindowInsetsCompat wi = ViewCompat.getRootWindowInsets(decor);
        if (wi != null) {
            Insets bars = wi.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = wi.getInsets(WindowInsetsCompat.Type.ime());
            imeUp = ime.bottom > 0;
            lastT = bars.top;
            lastR = bars.right;
            lastL = bars.left;
            lastB = Math.max(bars.bottom, ime.bottom);
        }
        pushInsetsToWeb(web, lastT, lastR, lastB, lastL);
    }

    /** 把 insets 换算成 CSS 像素写进根元素（用 density，跟 WebView 的 CSS px 一致） */
    private void pushInsetsToWeb(final WebView web,
                                 final int top, final int right, final int bottom, final int left) {
        if (web == null) return;
        try {
            final float dens = getResources().getDisplayMetrics().density;
            final float t = top / dens;
            final float r = right / dens;
            final float b = bottom / dens;
            final float l = left / dens;
            final String js =
                    "document.documentElement.style.setProperty('--inset-top', '" + t + "px');"
                    + "document.documentElement.style.setProperty('--inset-right', '" + r + "px');"
                    + "document.documentElement.style.setProperty('--inset-bottom', '" + b + "px');"
                    + "document.documentElement.style.setProperty('--inset-left', '" + l + "px');";
            web.post(() -> web.evaluateJavascript(js, null));
        } catch (Throwable ignore) {}
    }

    /**
     * 播放页沉浸：收起 / 恢复系统栏（状态栏 + 手势条 / 任务栏）。
     * 收起后 insets 归零，网页整块铺满；上滑一次临时浮出，随后自动隐藏。
     */
    public void setImmersive(final boolean on) {
        runOnUiThread(() -> {
            try {
                WindowInsetsControllerCompat c =
                        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                if (on) {
                    c.setSystemBarsBehavior(
                            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    c.hide(WindowInsetsCompat.Type.systemBars());
                } else {
                    c.show(WindowInsetsCompat.Type.systemBars());
                    // 恢复常驻时的图标明暗：深色底 → 浅色图标
                    c.setAppearanceLightStatusBars(false);
                    c.setAppearanceLightNavigationBars(false);
                }
            } catch (Throwable t) {
                android.util.Log.w("MovieSMX", "setImmersive failed", t);
            }
            // 系统栏显隐会改 insets，主线程稍后补推一次
            getWindow().getDecorView().postDelayed(this::repushInsets, 60);
            getWindow().getDecorView().postDelayed(this::repushInsets, 420);
        });
    }

    /** 横竖屏切换 Activity 不重建（configChanges 接管了），insets 会变，重新推一遍 */
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        final View decor = getWindow().getDecorView();
        decor.postDelayed(this::repushInsets, 200);
        decor.postDelayed(this::repushInsets, 900);
    }

    /*
     * 遥控器按键。
     *
     * WebView 自己没有空间导航（方向键按下去什么都不动），所以这里把 DPAD / OK / 返回
     * 全转成 JS 调用，由网页里的 tvnav 自己按坐标算焦点。返回 true = 这条按键我们吃了，
     * 不要再传给 WebView，免得它自己那套 focus 逻辑插一脚。
     *
     * 播放页的快进快退就靠长按：系统会连续补 ACTION_DOWN（repeatCount 递增），
     * 每一下都对应一次 ±10 秒，长按就是连续快进。
     */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        final int code = event.getKeyCode();
        final int action = event.getAction();

        // 返回键：先让网页退历史，退无可退才真的退出 App
        if (code == KeyEvent.KEYCODE_BACK) {
            if (action == KeyEvent.ACTION_UP) {
                final WebView web = getBridge().getWebView();
                if (web != null) {
                    web.evaluateJavascript(
                            "try{window.__tvBack?String(window.__tvBack()):'false'}catch(e){'false'}",
                            value -> {
                                if (value == null || !value.contains("true")) finish();
                            });
                    return true;
                }
            }
            return true;
        }

        String key = null;
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_UP:
                key = "up";
                break;
            case KeyEvent.KEYCODE_DPAD_DOWN:
                key = "down";
                break;
            case KeyEvent.KEYCODE_DPAD_LEFT:
                key = "left";
                break;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                key = "right";
                break;
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
            case KeyEvent.KEYCODE_SPACE:
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                key = "enter";
                break;
            default:
                break;
        }
        if (key == null) return super.dispatchKeyEvent(event);

        // 软键盘开着：方向键和 OK 要给输入法用，不然搜片名一个字都打不出来
        if (imeUp) return super.dispatchKeyEvent(event);

        if (action == KeyEvent.ACTION_DOWN) {
            final WebView web = getBridge().getWebView();
            if (web != null) {
                web.evaluateJavascript(
                        "try{window.__tvKey?String(window.__tvKey('" + key + "')):'false'}"
                                + "catch(e){'false'}",
                        null);
            }
            return true;
        }
        if (action == KeyEvent.ACTION_UP) return true;
        return super.dispatchKeyEvent(event);
    }
}
