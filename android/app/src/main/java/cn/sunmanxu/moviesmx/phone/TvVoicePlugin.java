package cn.sunmanxu.moviesmx.phone;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.List;

/**
 * TV 搜索页语音输入：优先在应用内使用 SpeechRecognizer（不跳系统语音界面），
 * 通过 onRmsChanged 实时把音量回传给前端驱动悬浮麦克风周围的光波。
 * 设备没有应用内识别服务时退回系统语音识别界面。
 */
@CapacitorPlugin(
        name = "TvVoice",
        permissions = {
                @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
        }
)
public class TvVoicePlugin extends Plugin {

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private AudioRecord levelRecorder;
    private Thread levelThread;
    private volatile boolean levelRunning = false;
    private PluginCall activeCall;
    private boolean cancelled = false;
    private long lastLevelAt = 0L;

    @PluginMethod
    public void listen(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "micPermissionCallback");
            return;
        }
        startListening(call);
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            startListening(call);
        } else {
            fail(call, "没有麦克风权限，请在系统设置中允许录音");
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelled = true;
        final PluginCall pending = activeCall;
        activeCall = null;
        mainHandler.post(() -> {
            try {
                if (recognizer != null) recognizer.cancel();
            } catch (Throwable ignore) {}
            destroyRecognizer();
            if (pending != null) {
                JSObject r = new JSObject();
                r.put("ok", false);
                r.put("cancelled", true);
                resolve(pending, r);
            }
        });
        call.resolve();
    }

    private void startListening(PluginCall call) {
        if (activeCall != null) {
            fail(call, "正在语音输入中，请稍候");
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            fail(call, "当前页面不可用");
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            startSystemDialogFallback(call, activity);
            return;
        }
        call.setKeepAlive(true);
        activeCall = call;
        cancelled = false;
        lastLevelAt = 0L;
        activity.runOnUiThread(() -> {
            try {
                destroyRecognizer();
                recognizer = createSpeechRecognizerCompat();
                recognizer.setRecognitionListener(new RecognitionListener() {
                    @Override
                    public void onReadyForSpeech(Bundle params) {
                        emitLevel(0.04f);
                        // 部分系统语音服务（如小米小爱语音引擎）不会回调 onRmsChanged，
                        // 自己开一路 AudioRecord 计算实时音量，保证悬浮麦克风光波能跟着说话变化。
                        startLevelMonitor();
                    }

                    @Override
                    public void onBeginningOfSpeech() {}

                    @Override
                    public void onRmsChanged(float rmsdB) {
                        // 语音识别常见的 rmsdB 大约在 -2 ~ 10 之间，归一化到 0~1
                        float level = (rmsdB + 2f) / 12f;
                        emitLevel(level);
                    }

                    @Override
                    public void onBufferReceived(byte[] buffer) {}

                    @Override
                    public void onEndOfSpeech() {}

                    @Override
                    public void onError(int error) {
                        handleRecognitionError(error);
                    }

                    @Override
                    public void onResults(Bundle results) {
                        PluginCall pending = activeCall;
                        activeCall = null;
                        destroyRecognizer();
                        if (pending == null) return;
                        if (cancelled) {
                            resolveCancelled(pending);
                            return;
                        }
                        ArrayList<String> list = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                        String text = list != null && !list.isEmpty() ? String.valueOf(list.get(0)).trim() : "";
                        if (text.isEmpty()) {
                            fail(pending, "没有听清，请再试一次");
                            return;
                        }
                        JSObject r = new JSObject();
                        r.put("ok", true);
                        r.put("text", text);
                        resolve(pending, r);
                    }

                    @Override
                    public void onPartialResults(Bundle partialResults) {}

                    @Override
                    public void onEvent(int eventType, Bundle params) {}
                });
                Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
                i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "zh-CN");
                i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
                i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                recognizer.startListening(i);
            } catch (Throwable t) {
                PluginCall pending = activeCall;
                activeCall = null;
                destroyRecognizer();
                if (pending != null) fail(pending, "语音输入启动失败：" + t.getMessage());
            }
        });
    }

    /**
     * Android 12+ 系统未设置默认语音识别服务时（例如小米平板 Settings.Secure.voice_recognition_service 为空），
     * createSpeechRecognizer(context) 会直接报 no selected voice recognition service；
     * 这里显式指定设备上可用的识别服务组件，找不到时再退回系统默认。
     */
    private SpeechRecognizer createSpeechRecognizerCompat() {
        Context context = getContext();
        try {
            Intent intent = new Intent(RecognitionService.SERVICE_INTERFACE);
            List<ResolveInfo> services = context.getPackageManager()
                    .queryIntentServices(intent, PackageManager.MATCH_DEFAULT_ONLY);
            if (services != null) {
                for (ResolveInfo info : services) {
                    if (info.serviceInfo == null) continue;
                    String pkg = info.serviceInfo.packageName;
                    String cls = info.serviceInfo.name;
                    if (pkg == null || cls == null) continue;
                    try {
                        SpeechRecognizer explicit = SpeechRecognizer.createSpeechRecognizer(
                                context, new ComponentName(pkg, cls));
                        if (explicit != null) return explicit;
                    } catch (Throwable ignore) {}
                }
            }
        } catch (Throwable ignore) {}
        return SpeechRecognizer.createSpeechRecognizer(context);
    }

    private void handleRecognitionError(int error) {
        // 部分机型（如系统未设置默认语音识别服务的小米平板 Android 16）应用内识别服务会误报无录音权限，
        // 本应用自身已拿到录音权限时，自动退回系统语音识别界面，保证语音搜索可用。
        if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS
                && getPermissionState("microphone") == PermissionState.GRANTED
                && activeCall != null) {
            PluginCall pending = activeCall;
            activeCall = null;
            destroyRecognizer();
            Activity activity = getActivity();
            if (activity != null) {
                activity.runOnUiThread(() -> startSystemDialogFallback(pending, activity));
                return;
            }
            fail(pending, "没有麦克风权限，请在系统设置中允许录音");
            return;
        }
        PluginCall pending = activeCall;
        activeCall = null;
        destroyRecognizer();
        if (pending == null) return;
        if (cancelled) {
            resolveCancelled(pending);
            return;
        }
        String message;
        switch (error) {
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                message = "没有听清，请再试一次";
                break;
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                message = "没有麦克风权限，请在系统设置中允许录音";
                break;
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                message = "语音识别网络不可用，请检查网络后重试";
                break;
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                message = "语音识别正忙，请稍后重试";
                break;
            case SpeechRecognizer.ERROR_AUDIO:
                message = "录音失败，请检查麦克风后重试";
                break;
            default:
                message = "语音识别失败，请再试一次";
                break;
        }
        fail(pending, message);
    }

    private void emitLevel(float raw) {
        long now = SystemClock.elapsedRealtime();
        if (now - lastLevelAt < 50L) return;
        lastLevelAt = now;
        final float level = Math.max(0f, Math.min(1f, raw));
        mainHandler.post(() -> {
            JSObject data = new JSObject();
            data.put("level", level);
            notifyListeners("level", data);
        });
    }

    private void startLevelMonitor() {
        stopLevelMonitor();
        try {
            int minBuffer = AudioRecord.getMinBufferSize(
                    16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (minBuffer <= 0) minBuffer = 2048;
            int bufferSize = Math.max(minBuffer * 2, 2048);
            AudioRecord recorder = new AudioRecord(
                    // 用原始 MIC，不用 VOICE_RECOGNITION，避免系统回声消除把外放声音/人声压掉导致光波不动
                    MediaRecorder.AudioSource.MIC,
                    16000,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferSize);
            if (recorder.getState() != AudioRecord.STATE_INITIALIZED) {
                recorder.release();
                return;
            }
            levelRecorder = recorder;
            levelRunning = true;
            recorder.startRecording();
            levelThread = new Thread(() -> {
                short[] buffer = new short[1024];
                while (levelRunning) {
                    int n;
                    try {
                        n = recorder.read(buffer, 0, buffer.length);
                    } catch (Throwable ignore) {
                        break;
                    }
                    if (n <= 0) continue;
                    double sum = 0;
                    for (int i = 0; i < n; i++) {
                        double v = buffer[i];
                        sum += v * v;
                    }
                    double rms = Math.sqrt(sum / n);
                    double db = 20.0 * Math.log10(Math.max(rms, 1.0) / 32767.0);
                    // 安静环境约 -48dB 以下，正常说话约 -28 ~ -12dB，映射到 0~1
                    emitLevel((float) ((db + 48.0) / 36.0));
                }
            }, "TvVoiceLevel");
            levelThread.setDaemon(true);
            levelThread.start();
        } catch (Throwable ignore) {
            stopLevelMonitor();
        }
    }

    private void stopLevelMonitor() {
        levelRunning = false;
        AudioRecord recorder = levelRecorder;
        levelRecorder = null;
        if (recorder != null) {
            try {
                if (recorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                    recorder.stop();
                }
            } catch (Throwable ignore) {}
            try {
                recorder.release();
            } catch (Throwable ignore) {}
        }
        Thread thread = levelThread;
        levelThread = null;
        if (thread != null) {
            try {
                thread.join(200);
            } catch (Throwable ignore) {}
        }
    }

    /** 设备没有应用内识别服务时，退回原来的系统语音识别界面 */
    private void startSystemDialogFallback(PluginCall call, Activity activity) {
        try {
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "zh-CN");
            i.putExtra(RecognizerIntent.EXTRA_PROMPT, "请说出片名，例如：复仇者联盟");
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
            if (i.resolveActivity(activity.getPackageManager()) == null) {
                fail(call, "当前设备没有可用的语音识别服务");
                return;
            }
            startActivityForResult(call, i, "voiceResult");
        } catch (Throwable t) {
            fail(call, "语音输入启动失败：" + t.getMessage());
        }
    }

    @ActivityCallback
    private void voiceResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try {
            if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
                fail(call, "没有听清，请再试一次");
                return;
            }
            ArrayList<String> list = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            String text = list != null && !list.isEmpty() ? String.valueOf(list.get(0)).trim() : "";
            if (text.isEmpty()) {
                fail(call, "没有听清，请再试一次");
                return;
            }
            JSObject r = new JSObject();
            r.put("ok", true);
            r.put("text", text);
            resolve(call, r);
        } catch (Throwable t) {
            fail(call, "读取语音结果失败：" + t.getMessage());
        }
    }

    private void resolveCancelled(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ok", false);
        r.put("cancelled", true);
        resolve(call, r);
    }

    private void resolve(PluginCall call, JSObject r) {
        call.setKeepAlive(false);
        call.resolve(r);
    }

    private void fail(PluginCall call, String message) {
        JSObject r = new JSObject();
        r.put("ok", false);
        r.put("error", message);
        call.setKeepAlive(false);
        call.resolve(r);
    }

    private void destroyRecognizer() {
        stopLevelMonitor();
        try {
            if (recognizer != null) {
                recognizer.destroy();
            }
        } catch (Throwable ignore) {}
        recognizer = null;
    }

    @Override
    protected void handleOnDestroy() {
        activeCall = null;
        destroyRecognizer();
        super.handleOnDestroy();
    }
}