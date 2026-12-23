package cn.sunmanxu.moviesmx.phone;

import android.app.Activity;
import android.content.Intent;
import android.speech.RecognizerIntent;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;

/**
 * TV 搜索语音输入：调起系统语音识别界面，返回第一条中文识别结果。
 * 设备没有语音识别服务时返回可读错误，由前端给出提示。
 */
@CapacitorPlugin(name = "TvVoice")
public class TvVoicePlugin extends Plugin {

    @PluginMethod
    public void listen(PluginCall call) {
        try {
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "zh-CN");
            i.putExtra(RecognizerIntent.EXTRA_PROMPT, "请说出片名，例如：复仇者联盟");
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
            if (getActivity() == null || i.resolveActivity(getActivity().getPackageManager()) == null) {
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
            call.resolve(r);
        } catch (Throwable t) {
            fail(call, "读取语音结果失败：" + t.getMessage());
        }
    }

    private void fail(PluginCall call, String message) {
        JSObject r = new JSObject();
        r.put("ok", false);
        r.put("error", message);
        call.resolve(r);
    }
}