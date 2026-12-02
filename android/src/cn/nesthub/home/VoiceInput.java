package cn.nesthub.home;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;

import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONException;
import org.json.JSONObject;

final class VoiceInput {
    static final int RECORD_PERMISSION = 62;
    private static final long LOCAL_START_MILLIS = 3500;
    private static final long SYSTEM_START_MILLIS = 5500;
    private static final long LISTEN_MILLIS = 12000;
    private static final long RESULT_MILLIS = 5000;
    private static final int MAX_COMMAND = 240;

    private final Activity activity;
    private final Runnable changed;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile String snapshot = "{\"phase\":\"idle\"}";
    private volatile int request;
    private String phase = "idle";
    private String draft = "";
    private boolean draftFollowUp;
    private boolean lastFollowUp;
    private boolean holding;
    private boolean waitingForPermission;
    private boolean preferSystem;
    private boolean closed;
    private Capture capture;
    private TextToSpeech speaker;
    private boolean canSpeak;
    private String queuedReply = "";

    VoiceInput(Activity activity, Runnable changed) {
        this.activity = activity;
        this.changed = changed;
    }

    String info() { return snapshot; }

    void press() {
        if (closed || holding || waitingForPermission || phase.equals("sending")) return;
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            waitingForPermission = true;
            status("idle", "授权后请重新按住说话。", "", "", false);
            activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, RECORD_PERMISSION);
            return;
        }
        holding = true;
        listen();
    }

    void release() {
        if (!holding) return;
        holding = false;
        Capture current = capture;
        if (current != null) {
            if (!current.ready) {
                failCapture(current, "手机语音服务尚未就绪。请重新按住，等提示开始后再说。");
                return;
            }
            current.sendWhenReady = true;
            if (current.finishing) status("sending", "正在识别…", current.partial, "", false);
            else finish(current, true);
        } else if (phase.equals("ready") && !draft.isEmpty()) {
            send(draft, draftFollowUp);
        }
    }

    void permissionReturned(boolean granted) {
        if (closed || !waitingForPermission) return;
        waitingForPermission = false;
        // A permission dialog can take the finger off the button. Only a new hold may record.
        if (granted) status("idle", "麦克风已开启，请重新按住说话。", "", "", false);
        else status("error", "麦克风权限未开启，请在系统设置中允许后重试。", "", "", false);
    }

    private void listen() {
        stopSpeaking();
        boolean local = false;
        if (!preferSystem && Build.VERSION.SDK_INT >= 31) {
            try { local = SpeechRecognizer.isOnDeviceRecognitionAvailable(activity); }
            catch (RuntimeException ignored) {}
        }
        startRecognizer(local, phase.equals("result") && lastFollowUp, false);
    }

    private boolean systemRecognizerAvailable() {
        try { return SpeechRecognizer.isRecognitionAvailable(activity); }
        catch (RuntimeException ignored) { return false; }
    }

    private void startRecognizer(boolean local, boolean followUp, boolean fallback) {
        if (closed || !holding) return;
        if (!local && !systemRecognizerAvailable()) {
            status("error", "找不到系统语音识别服务，请在手机设置中启用语音识别。", "", "", false);
            return;
        }
        String message = local ? "正在连接手机端语音识别…" : "正在连接系统语音识别…";
        if (fallback) message = "手机端语音识别未就绪，正在连接系统语音识别…";
        status("starting", message, "", "", false);
        SpeechRecognizer recognizer = null;
        try {
            recognizer = local ? SpeechRecognizer.createOnDeviceSpeechRecognizer(activity)
                : SpeechRecognizer.createSpeechRecognizer(activity);
            Capture next = new Capture(recognizer, local, followUp);
            capture = next;
            recognizer.setRecognitionListener(next);
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            ui.postDelayed(next.startingLimit, local ? LOCAL_START_MILLIS : SYSTEM_START_MILLIS);
            recognizer.startListening(intent);
        } catch (RuntimeException error) {
            int code = error instanceof SecurityException ? SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS
                : SpeechRecognizer.ERROR_CLIENT;
            Capture current = capture;
            if (current != null && current.recognizer == recognizer) {
                current.onError(code);
            } else if (recognizer == null && local && code == SpeechRecognizer.ERROR_CLIENT && systemRecognizerAvailable()) {
                startRecognizer(false, followUp, true);
            } else {
                status("error", errorHint(local, code), "", "", false);
            }
        }
    }

    private void markReady(Capture current) {
        if (capture != current || current.ready || current.finishing) return;
        current.ready = true;
        ui.removeCallbacks(current.startingLimit);
        ui.postDelayed(current.listeningLimit, LISTEN_MILLIS);
        status("recording", current.caption, current.partial, "", false);
    }

    private boolean retryWithSystem(Capture current, boolean unsupportedLanguage) {
        if (capture != current || !holding || !current.local || current.speechDetected || !systemRecognizerAvailable()) {
            return false;
        }
        closeCapture(current);
        if (unsupportedLanguage) preferSystem = true;
        startRecognizer(false, current.followUp, true);
        return true;
    }

    private void finish(Capture current, boolean stopRecognizer) {
        if (capture != current || current.finishing) return;
        current.finishing = true;
        ui.removeCallbacks(current.startingLimit);
        ui.removeCallbacks(current.listeningLimit);
        ui.postDelayed(current.resultLimit, RESULT_MILLIS);
        if (holding) {
            status(current.ready ? "recording" : "starting", "正在等待手机语音识别结果…", current.partial, "", false);
        } else {
            status("sending", "正在识别…", current.partial, "", false);
        }
        if (stopRecognizer && current.ready) {
            try { current.recognizer.stopListening(); }
            catch (RuntimeException error) { failCapture(current, errorHint(current.local, SpeechRecognizer.ERROR_CLIENT)); }
        }
    }

    private void closeCapture(Capture current) {
        capture = null;
        ui.removeCallbacks(current.startingLimit);
        ui.removeCallbacks(current.listeningLimit);
        ui.removeCallbacks(current.resultLimit);
        current.recognizer.destroy();
    }

    private void failCapture(Capture current, String message) {
        if (capture != current) return;
        closeCapture(current);
        status("error", message, "", "", false);
    }

    private static String recognized(Bundle results) {
        ArrayList<String> words = results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return words == null || words.isEmpty() || words.get(0) == null ? "" : words.get(0).trim();
    }

    private static String errorHint(boolean local, int code) {
        String engine = local ? "手机端语音识别" : "系统语音识别";
        String detail;
        switch (code) {
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
            case SpeechRecognizer.ERROR_NETWORK:
                detail = engine + "连接超时或网络不可用，请检查手机网络。";
                break;
            case SpeechRecognizer.ERROR_AUDIO:
                detail = "手机无法采集声音，请检查系统麦克风开关及其他正在录音的应用。";
                break;
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                detail = "麦克风权限未开启，请在系统设置中允许后重试。";
                break;
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
            case SpeechRecognizer.ERROR_NO_MATCH:
                detail = "没有听清，请等语音服务就绪后再说。";
                break;
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
            case SpeechRecognizer.ERROR_TOO_MANY_REQUESTS:
                detail = engine + "当前忙，请松开后稍等再重试。";
                break;
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE:
                detail = engine + "的普通话模型不可用，请在手机系统中启用中文识别。";
                break;
            case SpeechRecognizer.ERROR_SERVER:
            case SpeechRecognizer.ERROR_SERVER_DISCONNECTED:
                detail = engine + "服务连接中断，请松开后重试。";
                break;
            case SpeechRecognizer.ERROR_CLIENT:
                detail = engine + "调用失败，请检查手机的语音识别服务后重试。";
                break;
            default:
                detail = engine + "未完成，请松开后重试。";
        }
        return detail + "（Android 错误码 " + code + "）";
    }

    private final class Capture implements RecognitionListener {
        final SpeechRecognizer recognizer;
        final boolean local;
        final boolean followUp;
        final String caption;
        final Runnable startingLimit = this::startupTimeout;
        final Runnable listeningLimit = () -> finish(this, true);
        final Runnable resultLimit = () -> failCapture(this, "识别未返回结果，请重试。");
        boolean finishing;
        boolean ready;
        boolean speechDetected;
        boolean sendWhenReady;
        String partial = "";

        Capture(SpeechRecognizer recognizer, boolean local, boolean followUp) {
            this.recognizer = recognizer;
            this.local = local;
            this.followUp = followUp;
            caption = local ? "正在手机上识别，松开发送。" : "正在使用系统语音识别，松开发送。";
        }

        private void startupTimeout() {
            if (capture == this && !ready && !finishing && !retryWithSystem(this, false)) {
                failCapture(this, (local ? "手机端语音识别" : "系统语音识别") + "连接超时，请松开后重试。");
            }
        }

        @Override public void onBeginningOfSpeech() {
            if (capture != this) return;
            speechDetected = true;
            markReady(this);
        }
        @Override public void onReadyForSpeech(Bundle params) { markReady(this); }
        @Override public void onRmsChanged(float rmsdB) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEvent(int eventType, Bundle params) {}
        @Override public void onEndOfSpeech() {
            if (capture != this) return;
            speechDetected = true;
            markReady(this);
            finish(this, false);
        }

        @Override public void onPartialResults(Bundle results) {
            if (capture != this || finishing) return;
            String next = recognized(results);
            if (next.length() > MAX_COMMAND) next = next.substring(0, MAX_COMMAND);
            if (next.isEmpty() || next.equals(partial)) return;
            partial = next;
            speechDetected = true;
            if (ready) status("recording", caption, partial, "", false);
            else markReady(this);
        }

        @Override public void onResults(Bundle results) {
            if (capture != this) return;
            String text = recognized(results);
            if (text.isEmpty() || text.length() > MAX_COMMAND) {
                failCapture(this, text.isEmpty() ? "没有听清，请重新按住说话。" : "指令过长，请分开说。");
                return;
            }
            closeCapture(this);
            if (sendWhenReady) send(text, followUp);
            else {
                draft = text;
                draftFollowUp = followUp;
                status("ready", "松开发送这条指令。", draft, "", false);
            }
        }

        @Override public void onError(int error) {
            if (capture != this) return;
            boolean languageError = error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE;
            boolean disconnected = error == SpeechRecognizer.ERROR_SERVER_DISCONNECTED;
            boolean beforeReady = !ready && (error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_SERVER
                || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY);
            if ((languageError || disconnected || beforeReady) && retryWithSystem(this, languageError)) return;
            failCapture(this, errorHint(local, error));
        }
    }

    private void send(String text, boolean followUp) {
        JSONObject auth = Local.auth(activity);
        String server = auth.optString("server");
        String token = auth.optString("token");
        if (server.isEmpty() || token.isEmpty()) {
            status("error", "请登录栖家后重试。", text, "", false);
            return;
        }

        int id = ++request;
        draft = "";
        status("sending", "正在请求栖家…", text, "", false);
        worker.execute(() -> {
            if (id != request || !token.equals(Local.auth(activity).optString("token"))) return;
            try {
                JSONObject payload = new JSONObject().put("text", text).put("followUp", followUp);
                Net.Reply response = Net.call(server, token, "voice/command", "POST", payload);
                JSONObject body = new JSONObject(response.text);
                if (response.status != 200) {
                    String reason = body.optString("error", "");
                    if (reason.isEmpty() || reason.length() > 200) reason = "家庭服务器暂时无法处理语音指令。";
                    postResult(id, "error", reason, text, "", false);
                    return;
                }
                String reply = body.optString("reply", "").trim();
                if (reply.isEmpty()) throw new JSONException("empty reply");
                postResult(id, "result", "", text, reply, body.optBoolean("followUp"));
            } catch (Exception error) {
                postResult(id, "error", "未收到执行结果，请先查看设备状态。", text, "", false);
            }
        });
    }

    private void postResult(int id, String phase, String message, String text, String reply, boolean followUp) {
        ui.post(() -> {
            if (closed || id != request) return;
            status(phase, message, text, reply, followUp);
            if (phase.equals("result")) speak(reply);
        });
    }

    private void status(String phase, String message, String text, String reply, boolean followUp) {
        this.phase = phase;
        this.lastFollowUp = followUp;
        try {
            snapshot = new JSONObject().put("phase", phase).put("message", message).put("text", text)
                .put("reply", reply).put("followUp", followUp).toString();
        } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
        if (!closed) changed.run();
    }

    private void speak(String reply) {
        queuedReply = reply;
        if (speaker == null) {
            try {
                speaker = new TextToSpeech(activity, status -> ui.post(() -> {
                    if (closed || speaker == null || status != TextToSpeech.SUCCESS) return;
                    if (speaker.setLanguage(Locale.SIMPLIFIED_CHINESE) < TextToSpeech.LANG_AVAILABLE) return;
                    Voice voice = speaker.getVoice();
                    canSpeak = voice != null && !voice.isNetworkConnectionRequired();
                    speakQueued();
                }));
            } catch (RuntimeException ignored) {
                queuedReply = "";
            }
        } else {
            speakQueued();
        }
    }

    private void speakQueued() {
        if (!canSpeak || queuedReply.isEmpty()) return;
        speaker.speak(queuedReply, TextToSpeech.QUEUE_FLUSH, null, "nesthub-voice-" + request);
        queuedReply = "";
    }

    private void stopSpeaking() {
        queuedReply = "";
        if (speaker != null && canSpeak) speaker.stop();
    }

    void cancel() {
        ++request;
        holding = false;
        if (capture != null) closeCapture(capture);
        stopSpeaking();
        draft = "";
        draftFollowUp = false;
        if (!phase.equals("idle")) status("idle", "", "", "", false);
    }

    void close() {
        closed = true;
        cancel();
        worker.shutdownNow();
        if (speaker != null) speaker.shutdown();
        speaker = null;
    }
}
