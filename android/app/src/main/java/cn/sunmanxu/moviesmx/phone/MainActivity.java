package cn.sunmanxu.moviesmx.phone;

import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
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
    // 导航栏 / 手势条的独立高度：沉浸时布局 inset 归零让画面铺满，但播放控制条仍要避开手势条
    private int navB = 0;
    // 挖孔（displayCutout）单独留一份：横屏时它在左右某一侧，沉浸态也不归零，
    // 否则播放页全屏后控制条两端会被摄像头压住
    private int cutT = 0;
    private int cutR = 0;
    private int cutB = 0;
    private int cutL = 0;
    /**
     * 播放页沉浸态。
     * 系统栏收起后 systemBars() 的 inset 会归零，但 displayCutout() 不会——
     * 手机挖孔在顶部中间，那一条 43px 的"停靠区"会一直算进 --inset-top，
     * 结果就是播放页顶部永远留一条黑边、画面顶不到屏幕最上沿。
     * 沉浸时统一按 0 推，播放页顶栏自己用 max(--inset-top, 18px) 兜住挖孔。
     */
    private boolean immersive = false;
    /** TV 独立包：始终隐藏系统栏，避免平板模拟时状态栏压住 TV 顶部导航 */
    private boolean tvEdition = false;
    /** TV 端：这次离开是因为回桌面/退回桌面（不是应用内二级页），回来时要重播品牌开场 */
    private boolean tvLeftTask = false;
    private boolean tvFirstResumeDone = false;
    /** TV 端：冷启动/回桌面时垫在 WebView 上面的深色遮罩，等开场首帧就绪再撤掉，杜绝白屏 */
    private View tvCurtain = null;
    private final Runnable tvCurtainFallback = new Runnable() {
        @Override
        public void run() {
            hideTvCurtain();
        }
    };
    /** 点追剧通知进来时要跳的详情页 hash（等 WebView 就绪后再跳） */
    private String pendingFollow = null;

    /** 底部边缘上滑返回桌面兜底手势（防止某些 ROM 在沉浸态把系统手势区吃掉） */
    private boolean edgeHomeArmed = false;
    private int edgeHomePointerId = -1;
    private float edgeHomeStartX = 0f;
    private float edgeHomeStartY = 0f;
    private long edgeHomeDownTime = 0L;

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        try {
            trackEdgeHomeGesture(ev);
        } catch (Throwable ignore) {}
        return super.dispatchTouchEvent(ev);
    }

    /**
     * 系统手势兜底：从屏幕最底端边缘起手、快速向上滑，直接回桌面。
     * 只在最底部一小条热区内生效，不拦截/不消费原生事件；系统自己处理了会发 ACTION_CANCEL，
     * 兜底只负责系统没识别到的那部分触摸。
     */
    private void trackEdgeHomeGesture(MotionEvent ev) {
        final int action = ev.getActionMasked();
        final float density = getResources().getDisplayMetrics().density;
        if (action == MotionEvent.ACTION_DOWN) {
            edgeHomeArmed = false;
            edgeHomePointerId = -1;
            if (ev.getPointerCount() != 1) return;
            final float h = getWindow().getDecorView().getHeight();
            final float edge = 32f * density;
            final float y = ev.getY();
            if (h > 0 && y >= h - edge) {
                edgeHomeArmed = true;
                edgeHomePointerId = ev.getPointerId(0);
                edgeHomeStartX = ev.getX();
                edgeHomeStartY = y;
                edgeHomeDownTime = ev.getEventTime();
            }
        } else if (action == MotionEvent.ACTION_MOVE) {
            if (!edgeHomeArmed) return;
            final int idx = ev.findPointerIndex(edgeHomePointerId);
            if (idx < 0) return;
            final float dx = ev.getX(idx) - edgeHomeStartX;
            final float up = edgeHomeStartY - ev.getY(idx);
            final long dt = ev.getEventTime() - edgeHomeDownTime;
            if (up > 48f * density && up > Math.abs(dx) * 1.2f && dt < 800L) {
                edgeHomeArmed = false;
                edgeHomePointerId = -1;
                goHome();
            }
        } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            edgeHomeArmed = false;
            edgeHomePointerId = -1;
        }
    }

    private void goHome() {
        try {
            Intent home = new Intent(Intent.ACTION_MAIN);
            home.addCategory(Intent.CATEGORY_HOME);
            home.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(home);
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "goHome failed", t);
            try {
                moveTaskToBack(true);
            } catch (Throwable ignore) {}
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // TV 版与融合版可同机共存，内置 Node 端口错开，避免 9421/9422 被另一个进程占用
        if ("cn.sunmanxu.moviesmx.tv".equals(getPackageName())) {
            try {
                android.system.Os.setenv("DANMU_API_PORT", "9521", true);
                android.system.Os.setenv("DANMU_PROXY_PORT", "5521", true);
                android.system.Os.setenv("MOVIESMX_RUNTIME_PORT", "9522", true);
            } catch (Throwable t) {
                android.util.Log.w("MovieSMX", "set TV node ports failed", t);
            }
        }
        // 自定义插件要在 super.onCreate 之前注册
        registerPlugin(ShellPlugin.class);
        registerPlugin(UpdatePlugin.class);
        registerPlugin(FollowPlugin.class);
        registerPlugin(StoragePlugin.class);
        registerPlugin(FileDownloadPlugin.class);
        registerPlugin(MediaPlugin.class);
        registerPlugin(LanPlugin.class);
        registerPlugin(TvVoicePlugin.class);
        registerPlugin(TvSearchQrPlugin.class);
        registerPlugin(TvSpiderPlugin.class);
        registerPlugin(PythonSpiderPlugin.class);
        super.onCreate(savedInstanceState);
        tvEdition = "cn.sunmanxu.moviesmx.tv".equals(getPackageName());
        handleFollowIntent(getIntent());
        ShellPlugin.captureFromIntent(this, getIntent());

        final WebView web = getBridge().getWebView();
        if (tvEdition && web != null) {
            // TV 版遥控点击即播放，允许 WebView 自动播放直播/点播源（无需额外手势）
            web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        }

        // 看片时别自动息屏
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        applyEdgeToEdge(web);
        applyInsetsBridge(web);
        applyBarsForOrientation();
        if (tvEdition && web != null) {
            // 开场首帧就绪后由网页调 MovieSMXHost.introShown() 撤掉遮罩；先垫上深色遮罩挡住首次白屏
            try {
                web.addJavascriptInterface(new TvHostBridge(), "MovieSMXHost");
            } catch (Throwable t) {
                android.util.Log.w("MovieSMX", "add TvHostBridge failed", t);
            }
            showTvCurtain(1800);
        }
        // 刚进后台/旋转时窗口还没 attach，hide() 会被系统忽略，隔几拍再压一次
        final View rootDecor = getWindow().getDecorView();
        rootDecor.postDelayed(this::applyBarsForOrientation, 300);
        rootDecor.postDelayed(this::applyBarsForOrientation, 900);
        rootDecor.postDelayed(this::applyBarsForOrientation, 1800);

        // 页面这时可能还没加载完，补推几次，最后几次落在页面就绪之后
        final View decor = getWindow().getDecorView();
        for (int i = 0; i < 5; i++) {
            decor.postDelayed(this::repushInsets, 400L * (i + 1));
        }
        // 若是从追剧通知冷启动进来的，等网页加载好了再跳到对应详情页
        decor.postDelayed(this::openPendingFollow, 900);
        decor.postDelayed(this::openPendingFollow, 2400);
        decor.postDelayed(this::openPendingFollow, 5000);

        // 返回键 / 系统侧滑返回：统一走 AndroidX 的 OnBackPressedDispatcher。
        // AndroidX Activity 会自动把它桥接到 Android 13+ 的 OnBackInvokedDispatcher，
        // 这里再单独注册一次平台回调会导致一次返回触发两遍（浮层刚关又退一层页面）。
        try {
            getOnBackPressedDispatcher().addCallback(this,
                    new androidx.activity.OnBackPressedCallback(true) {
                        @Override
                        public void handleOnBackPressed() {
                            handleBack();
                        }
                    });
            android.util.Log.i("MovieSMX", "back callback installed");
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "install back callback failed", t);
        }
        // 兜底：万一某个系统版本还是走老通道
        // （只保留 OnBackPressedDispatcher 一个入口，禁止再注册平台 OnBackInvokedCallback）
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
            if (tvEdition) {
                // TV：窗口/WebView 全部用开场同款深色打底，页面还没画出来时也不会透出白底
                try {
                    getWindow().setBackgroundDrawable(new ColorDrawable(0xFF04060B));
                } catch (Throwable ignore) {}
                getWindow().getDecorView().setBackgroundColor(0xFF04060B);
                if (web != null) web.setBackgroundColor(0xFF04060B);
            } else {
                getWindow().getDecorView().setBackgroundColor(Color.TRANSPARENT);
                // WebView 自己默认白底，透明掉才能看到网页自己的背景
                if (web != null) web.setBackgroundColor(0x00000000);
            }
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
                Insets cut = insets.getInsets(WindowInsetsCompat.Type.displayCutout());
                Insets nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars());
                navB = nav.bottom;
                cutT = cut.top;
                cutR = cut.right;
                cutB = cut.bottom;
                cutL = cut.left;
                if (immersive) {
                    lastT = 0;
                    lastR = 0;
                    lastL = 0;
                    lastB = 0;
                } else {
                    lastT = bars.top;
                    lastR = bars.right;
                    lastL = bars.left;
                    // 输入法弹出时也算进底部，输入框不会被挡
                    lastB = Math.max(bars.bottom, ime.bottom);
                }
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
            Insets cut = wi.getInsets(WindowInsetsCompat.Type.displayCutout());
            Insets nav = wi.getInsets(WindowInsetsCompat.Type.navigationBars());
            navB = nav.bottom;
            cutT = cut.top;
            cutR = cut.right;
            cutB = cut.bottom;
            cutL = cut.left;
            if (immersive) {
                lastT = 0;
                lastR = 0;
                lastL = 0;
                lastB = 0;
            } else {
                lastT = bars.top;
                lastR = bars.right;
                lastL = bars.left;
                lastB = Math.max(bars.bottom, ime.bottom);
            }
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
            final float nav = navB / dens;
            final String js =
                    "document.documentElement.style.setProperty('--inset-top', '" + t + "px');"
                    + "document.documentElement.style.setProperty('--inset-right', '" + r + "px');"
                    + "document.documentElement.style.setProperty('--inset-bottom', '" + b + "px');"
                    + "document.documentElement.style.setProperty('--inset-left', '" + l + "px');"
                    + "document.documentElement.style.setProperty('--nav-inset-bottom', '" + nav + "px');"
                    + "document.documentElement.style.setProperty('--cut-top', '" + (cutT / dens) + "px');"
                    + "document.documentElement.style.setProperty('--cut-right', '" + (cutR / dens) + "px');"
                    + "document.documentElement.style.setProperty('--cut-bottom', '" + (cutB / dens) + "px');"
                    + "document.documentElement.style.setProperty('--cut-left', '" + (cutL / dens) + "px');";
            web.post(() -> web.evaluateJavascript(js, null));
        } catch (Throwable ignore) {}
    }

    /**
     * 播放页沉浸：收起状态栏，但**始终保留透明的导航栏/手势条**。
     *
     * 之前把 systemBars() 一起隐藏，部分 HyperOS 机型会把手势热区弄错位，
     * 表现成「底部上滑回桌面消失、要在屏幕中间上滑才行」。
     * 背景仍是 edge-to-edge 铺满，手势条只是透明叠在画面上，系统原生上滑回桌面始终从最底端生效。
     */
    public void setImmersive(final boolean on) {
        runOnUiThread(() -> {
            immersive = on;
            try {
                WindowInsetsControllerCompat c =
                        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                if (on) {
                    c.setSystemBarsBehavior(
                            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    if (tvEdition) {
                        c.hide(WindowInsetsCompat.Type.systemBars());
                    } else {
                        // 保留导航栏（手势条），只隐藏状态栏；两种布局 / 横竖屏统一，避免系统手势被吞
                        c.show(WindowInsetsCompat.Type.navigationBars());
                        c.hide(WindowInsetsCompat.Type.statusBars());
                    }
                } else {
                    c.show(WindowInsetsCompat.Type.systemBars());
                    c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_DEFAULT);
                    // 恢复常驻时的图标明暗：深色底 → 浅色图标
                    c.setAppearanceLightStatusBars(false);
                    c.setAppearanceLightNavigationBars(false);
                    applyBarsForOrientation();
                }
            } catch (Throwable t) {
                android.util.Log.w("MovieSMX", "setImmersive failed", t);
            }
            // 系统栏显隐会改 insets，主线程稍后补推一次
            getWindow().getDecorView().postDelayed(this::repushInsets, 60);
            getWindow().getDecorView().postDelayed(this::repushInsets, 420);
        });
    }

    /**
     * 常态布局：手机横屏隐藏状态栏，让网页整体顶到屏幕上沿；底部导航栏保持显示，
     * 避免系统上滑回桌面手势被吞。平板横屏不隐藏（HyperOS 平板隐藏系统栏会被吞手势），
     * 只有进入播放页 setImmersive(true) 才收起 systemBars，退出时恢复。
     */
    private void applyBarsForOrientation() {
        if (immersive) return;
        try {
            WindowInsetsControllerCompat c =
                    WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            Configuration cfg = getResources().getConfiguration();
            boolean phoneLandscape = cfg.smallestScreenWidthDp < 600
                    && cfg.orientation == Configuration.ORIENTATION_LANDSCAPE;
            c.setAppearanceLightStatusBars(false);
            c.setAppearanceLightNavigationBars(false);
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
            if (tvEdition) {
                c.setSystemBarsBehavior(
                        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsetsCompat.Type.systemBars());
            } else if (phoneLandscape) {
                c.setSystemBarsBehavior(
                        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.show(WindowInsetsCompat.Type.navigationBars());
                c.hide(WindowInsetsCompat.Type.statusBars());
            } else {
                c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_DEFAULT);
                c.show(WindowInsetsCompat.Type.systemBars());
            }
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "applyBarsForOrientation failed", t);
        }
        final View decor = getWindow().getDecorView();
        decor.postDelayed(this::repushInsets, 80);
        decor.postDelayed(this::repushInsets, 480);
    }

    /** 按 Home 离开时，如果正在播放且允许自动画中画，就缩成小窗继续播 */
    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        boolean enteredPip = false;
        try {
            if (Build.VERSION.SDK_INT >= 26 && !tvEdition && MediaPlugin.shouldAutoPip() && !isInPictureInPictureMode()) {
                android.app.PictureInPictureParams.Builder b = new android.app.PictureInPictureParams.Builder()
                        .setAspectRatio(new android.util.Rational(16, 9));
                if (Build.VERSION.SDK_INT >= 31) b.setAutoEnterEnabled(true);
                enteredPip = enterPictureInPictureMode(b.build());
            }
        } catch (Throwable ignore) {}
        // 真正离开任务（按主页/切走）才记「回来重播开场」；画中画回来不重播，避免打断播放
        if (tvEdition && !enteredPip) tvLeftTask = true;
    }

    @Override
    public void onResume() {
        super.onResume();
        if (!tvEdition) return;
        if (!tvFirstResumeDone) {
            tvFirstResumeDone = true;
            return;
        }
        if (!tvLeftTask) return;
        tvLeftTask = false;
        final WebView web;
        try {
            web = getBridge() == null ? null : getBridge().getWebView();
        } catch (Throwable t) {
            return;
        }
        if (web == null) return;
        // 先盖深色遮罩，再让网页重播品牌开场；开场首帧好了会回调 introShown 撤遮罩
        showTvCurtain(1500);
        try {
            String js = "(function(){try{"
                    + "if(typeof window.__restartTvIntro==='function'){window.__restartTvIntro();return '1';}"
                    + "return '0';}catch(e){return '0';}})()";
            web.evaluateJavascript(js, value -> {
                if (value == null || !value.contains("1")) hideTvCurtain();
            });
        } catch (Throwable t) {
            hideTvCurtain();
        }
    }

    private final class TvHostBridge {
        @JavascriptInterface
        public void introShown() {
            runOnUiThread(() -> hideTvCurtain());
        }
    }

    private void showTvCurtain(long fallbackMs) {
        try {
            ViewGroup content = findViewById(android.R.id.content);
            if (content == null) return;
            if (tvCurtain == null) {
                tvCurtain = new View(this);
                tvCurtain.setBackgroundColor(0xFF04060B);
                tvCurtain.setClickable(false);
                tvCurtain.setFocusable(false);
            }
            if (tvCurtain.getParent() == null) {
                content.addView(tvCurtain, new ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            }
            tvCurtain.setVisibility(View.VISIBLE);
            View decor = getWindow().getDecorView();
            decor.removeCallbacks(tvCurtainFallback);
            decor.postDelayed(tvCurtainFallback, fallbackMs);
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "showTvCurtain failed", t);
        }
    }

    private void hideTvCurtain() {
        try {
            getWindow().getDecorView().removeCallbacks(tvCurtainFallback);
            if (tvCurtain != null) tvCurtain.setVisibility(View.GONE);
        } catch (Throwable ignore) {}
    }

    /** 横竖屏切换 Activity 不重建（configChanges 接管了），insets 会变，重新推一遍 */
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        final View decor = getWindow().getDecorView();
        decor.postDelayed(this::applyBarsForOrientation, 120);
        decor.postDelayed(this::repushInsets, 200);
        decor.postDelayed(this::repushInsets, 900);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        ShellPlugin.captureFromIntent(this, intent);
        final View decorLaunch = getWindow().getDecorView();
        decorLaunch.postDelayed(() -> {
            try {
                WebView wv = getBridge() == null ? null : getBridge().getWebView();
                if (wv != null) wv.evaluateJavascript("window.dispatchEvent(new CustomEvent('mx:launch'))", null);
            } catch (Throwable ignore) {}
        }, 350);
        handleFollowIntent(intent);
        final View decor = getWindow().getDecorView();
        decor.postDelayed(this::openPendingFollow, 350);
        decor.postDelayed(this::openPendingFollow, 1200);
    }

    private void handleFollowIntent(Intent intent) {
        if (intent == null) return;
        String siteId = intent.getStringExtra(FollowJobService.EXTRA_SITE);
        String vodId = intent.getStringExtra(FollowJobService.EXTRA_VOD);
        if ((siteId == null || siteId.isEmpty() || vodId == null || vodId.isEmpty())
                && !FollowJobService.ACTION_OPEN_FOLLOW.equals(intent.getAction())) {
            return;
        }
        if (siteId != null && !siteId.isEmpty() && vodId != null && !vodId.isEmpty()) {
            pendingFollow = "#/detail/" + android.net.Uri.encode(siteId) + "/" + android.net.Uri.encode(vodId);
        }
        // 清掉 extra，避免 Activity 重建/重复 resume 时又跳一次
        intent.removeExtra(FollowJobService.EXTRA_SITE);
        intent.removeExtra(FollowJobService.EXTRA_VOD);
        intent.setAction(null);
    }

    private void openPendingFollow() {
        if (pendingFollow == null) return;
        try {
            if (getBridge() == null || getBridge().getWebView() == null) return;
            final WebView web = getBridge().getWebView();
            final String hash = pendingFollow;
            final String js = "(function(){try{window.location.hash=" + org.json.JSONObject.quote(hash)
                    + ";return '1';}catch(e){return '0';}})()";
            web.evaluateJavascript(js, value -> {
                if (value != null && value.contains("1")) pendingFollow = null;
            });
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "openPendingFollow failed", t);
        }
    }

    /**
     * 返回键：先问网页，网页处理掉了（关抽屉 / 关浮层 / 退一层页面）就什么都不做，
     * 网页说没得退了（返回 "0"）才真的 finish。
     *
     * targetSdk 36 + Android 15 以上走 OnBackInvokedDispatcher，
     * 老的 onBackPressed() 根本不会被调用；所以两个入口都接上，谁生效算谁。
     */
    /** 从后台回来、下拉通知栏收起后，系统会把状态栏顶回来，重新压一次 */
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyBarsForOrientation();
    }

    /**
     * TV 版遥控方向键 / 确定键 / 菜单键统一在 Activity 层拦截并转发为合成键盘事件。
     *
     * 原因：电视 WebView（实测 Android TV / WebView 83）把 DPAD_UP/DOWN/LEFT/RIGHT/CENTER
     * 当原生焦点遍历消费——当网页里没有可聚焦节点（例如播放页闲置后主动 blur、或退出回首页时
     * activeElement 落在 body），WebView 会直接吞掉这些键，根本不派发 keydown。结果就是播放后
     * 方向键、确定键全失效，只剩系统走的返回键和常驻 MediaSession 的播放暂停键。这里在
     * dispatchKeyEvent 提前接住这些键，派发到当前焦点元素（合成事件会照常冒泡到 window，
     * 复用网页侧 Player / tvFocus 的焦点系统），并 return true 避免 WebView 再处理一遍。
     */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (tvEdition && event != null) {
            int kc = event.getKeyCode();
            String[] mapped = mapTvForwardKey(kc);
            // 本机电视遥控器只有上下左右/OK/主页/返回：其余按键一律吞掉，不让 WebView 的默认行为（空格点按钮、Esc 等）产生响应
            if (mapped == null) {
                if (isTvSystemPassthroughKey(kc)) return super.dispatchKeyEvent(event);
                return true;
            }
            int action = event.getAction();
            if (mapped != null && (action == KeyEvent.ACTION_DOWN || action == KeyEvent.ACTION_UP)) {
                WebView web = null;
                try {
                    web = getBridge() == null ? null : getBridge().getWebView();
                } catch (Throwable ignore) {}
                if (web != null) {
                    boolean down = action == KeyEvent.ACTION_DOWN;
                    boolean repeat = down && event.getRepeatCount() > 0;
                    String type = down ? "keydown" : "keyup";
                    String js = "(function(){try{"
                            + "var t=document.activeElement||document.body||window;"
                            + "var ev=new KeyboardEvent('" + type + "',{key:'" + mapped[0] + "',code:'" + mapped[1]
                            + "',bubbles:true,cancelable:true,repeat:" + repeat + "});"
                            + "try{Object.defineProperty(ev,'keyCode',{get:function(){return " + mapped[2] + ";}});"
                            + "Object.defineProperty(ev,'which',{get:function(){return " + mapped[2] + ";}});}catch(err){}"
                            + "t.dispatchEvent(ev);"
                            + "}catch(err){}return '1';})()";
                    web.evaluateJavascript(js, null);
                    return true;
                }
            }
        }
        return super.dispatchKeyEvent(event);
    }

    /** 系统级按键（返回/主页/音量/电源/休眠）保留给系统处理；其余未映射按键在 TV 版全部吞掉 */
    private static boolean isTvSystemPassthroughKey(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_HOME:
            case KeyEvent.KEYCODE_VOLUME_UP:
            case KeyEvent.KEYCODE_VOLUME_DOWN:
            case KeyEvent.KEYCODE_VOLUME_MUTE:
            case KeyEvent.KEYCODE_POWER:
            case KeyEvent.KEYCODE_SLEEP:
            case KeyEvent.KEYCODE_WAKEUP:
                return true;
            default:
                return false;
        }
    }

    /** 遥控/手柄按键 → 合成 KeyboardEvent 的 key、code、keyCode；媒体键不在此表（系统走 MediaSession） */
    private static String[] mapTvForwardKey(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_DPAD_LEFT:
                return new String[]{"ArrowLeft", "ArrowLeft", "37"};
            case KeyEvent.KEYCODE_DPAD_UP:
                return new String[]{"ArrowUp", "ArrowUp", "38"};
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                return new String[]{"ArrowRight", "ArrowRight", "39"};
            case KeyEvent.KEYCODE_DPAD_DOWN:
                return new String[]{"ArrowDown", "ArrowDown", "40"};
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
            case KeyEvent.KEYCODE_BUTTON_A:
                return new String[]{"Enter", "Enter", "13"};
            default:
                return null;
        }
    }

    @Override
    public void onBackPressed() {
        handleBack();
    }

    @Override
    protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(base);
    }

    private void handleBack() {
        android.util.Log.i("MovieSMX", "handleBack()");
        WebView web = null;
        try {
            web = getBridge() == null ? null : getBridge().getWebView();
        } catch (Throwable ignore) {}
        if (web == null) {
            if (tvEdition) leaveTvToHome();
            else finish();
            return;
        }
        web.evaluateJavascript("(window.__mxBack && window.__mxBack()) || '0'", value -> {
            android.util.Log.i("MovieSMX", "handleBack js=" + value);
            if (value == null || !value.contains("1")) runOnUiThread(() -> {
                if (tvEdition) {
                    // TV 上 WebView 83 在 Activity finish 销毁时偶发主线程原生崩溃；
                    // 退到桌面用 moveTaskToBack 保活，下次点开直接重播开场，也顺带消掉重新冷启动的白闪
                    leaveTvToHome();
                } else {
                    finish();
                }
            });
        });
    }

    private void leaveTvToHome() {
        tvLeftTask = true;
        try {
            moveTaskToBack(true);
        } catch (Throwable t) {
            finish();
        }
    }
}


