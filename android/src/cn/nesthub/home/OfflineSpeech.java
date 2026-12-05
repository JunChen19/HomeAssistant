package cn.nesthub.home;

import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.SystemClock;

import com.k2fsa.sherpa.ncnn.SherpaNcnn;

import java.io.IOException;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Local Mandarin recording and decoding. The engine is owned by a single worker. */
final class OfflineSpeech {
    private static final int SAMPLE_RATE = 16000;
    private static final int MAX_SECONDS = 12;
    private static final int CAPTURE_SAMPLES = MAX_SECONDS * SAMPLE_RATE;
    private static final int READ_SAMPLES = SAMPLE_RATE / 10;

    interface Listener {
        void started();
        void decoding();
        void result(String text);
        void unavailable();
        void failed(String reason);
    }

    static final class Session {
        private volatile boolean started;
        private volatile boolean finishing;
        private volatile boolean cancelled;

        boolean hasStarted() { return started; }
        void finish() { finishing = true; }
        void cancel() { cancelled = true; }
    }

    private final Context context;
    private final Handler ui;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private Engine engine;
    private boolean unavailable;
    private List<String> engineWords = Collections.emptyList();

    OfflineSpeech(Context context, Handler ui) {
        this.context = context.getApplicationContext();
        this.ui = ui;
    }

    Session start(Listener listener, List<String> words) {
        Session session = new Session();
        worker.execute(() -> listen(session, listener, words));
        return session;
    }

    private void post(Session session, Runnable callback) {
        if (!session.cancelled) ui.post(() -> {
            if (!session.cancelled) callback.run();
        });
    }

    private boolean loadEngine(List<String> words) {
        if (!words.equals(engineWords)) {
            if (engine != null) engine.close();
            engine = null;
            unavailable = false;
            engineWords = words;
        }
        if (engine != null) return true;
        if (unavailable) return false;
        try {
            engine = new Engine(context, words);
            return true;
        } catch (IOException | RuntimeException | LinkageError | OutOfMemoryError error) {
            unavailable = true;
            return false;
        }
    }

    private void listen(Session session, Listener listener, List<String> words) {
        if (session.cancelled) return;
        if (!loadEngine(words)) {
            post(session, listener::unavailable);
            return;
        }
        if (session.cancelled) return;

        short[] samples = new short[CAPTURE_SAMPLES];
        int count;
        try {
            count = record(session, listener, samples);
        } catch (SecurityException error) {
            post(session, () -> listener.failed("麦克风权限未开启，请在系统设置中允许后重试。"));
            return;
        } catch (RuntimeException error) {
            post(session, () -> listener.failed("手机无法录音，请检查麦克风开关及其他正在录音的应用。"));
            return;
        }
        if (session.cancelled) return;
        post(session, listener::decoding);
        try {
            String text = count < READ_SAMPLES ? "" : decode(session, samples, count);
            post(session, () -> listener.result(text));
        } catch (RuntimeException | LinkageError | OutOfMemoryError error) {
            post(session, () -> listener.failed("离线语音识别未完成，请再次点击麦克风说话。"));
        }
    }

    private int record(Session session, Listener listener, short[] samples) {
        int channels = AudioFormat.CHANNEL_IN_MONO;
        int format = AudioFormat.ENCODING_PCM_16BIT;
        int minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, channels, format);
        if (minBuffer <= 0) throw new IllegalStateException("Unsupported microphone format");
        AudioRecord recorder = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE, channels, format, Math.max(minBuffer * 2, SAMPLE_RATE * 2));
        try {
            if (recorder.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("Microphone unavailable");
            if (session.cancelled) return 0;
            recorder.startRecording();
            if (recorder.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                throw new IllegalStateException("Microphone did not start");
            }
            if (session.cancelled) return 0;
            session.started = true;
            post(session, listener::started);

            long deadline = SystemClock.elapsedRealtime() + MAX_SECONDS * 1000L;
            int count = 0;
            int analyzed = 0;
            int voicedFrames = 0;
            int quietFrames = 0;
            double noiseFloor = 60;
            while (!session.cancelled && !session.finishing && count < samples.length
                && SystemClock.elapsedRealtime() < deadline) {
                int size = recorder.read(samples, count, Math.min(READ_SAMPLES, samples.length - count), AudioRecord.READ_NON_BLOCKING);
                if (size < 0) throw new IllegalStateException("Microphone read failed");
                count += size;
                if (size == 0) SystemClock.sleep(10);
                if (count - analyzed < READ_SAMPLES) continue;

                // Require sustained voice and trailing silence. Ignore isolated microphone spikes.
                long energy = 0;
                for (int i = analyzed; i < analyzed + READ_SAMPLES; i++) energy += Math.abs((int) samples[i]);
                analyzed += READ_SAMPLES;
                double level = (double) energy / READ_SAMPLES;
                if (level >= Math.max(140, noiseFloor * 2.8)) {
                    voicedFrames++;
                    quietFrames = 0;
                } else {
                    if (voicedFrames < 2) {
                        noiseFloor = noiseFloor * 0.9 + level * 0.1;
                        voicedFrames = 0;
                    }
                    quietFrames++;
                }
                if ((voicedFrames >= 2 && quietFrames >= 9) || quietFrames >= 50) break;
            }
            // Pull the last samples already queued by the microphone before stopping.
            if (!session.cancelled && session.finishing && count < samples.length) {
                int last = recorder.read(samples, count, samples.length - count, AudioRecord.READ_NON_BLOCKING);
                if (last < 0) throw new IllegalStateException("Microphone read failed");
                count += last;
            }
            return count;
        } finally {
            try {
                if (recorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) recorder.stop();
            } finally {
                recorder.release();
            }
        }
    }

    private String decode(Session session, short[] samples, int count) {
        // The native recognizer pads the final frames in inputFinished.
        float[] waveform = new float[count];
        for (int i = 0; i < count; ++i) waveform[i] = samples[i] / 32768.0f;
        if (session.cancelled) return "";
        return engine.decode(waveform, session);
    }

    void close() {
        worker.execute(() -> {
            if (engine != null) engine.close();
            engine = null;
        });
        worker.shutdown();
    }

    private static final class Engine {
        private final SherpaNcnn recognizer;

        Engine(Context context, List<String> words) throws IOException {
            recognizer = new SherpaNcnn(context, words);
        }

        String decode(float[] waveform, Session session) {
            try {
                recognizer.acceptSamples(waveform);
                recognizer.inputFinished();
                while (!session.cancelled && recognizer.isReady()) recognizer.decode();
                return session.cancelled ? "" : recognizer.getText().trim();
            } finally {
                // Discard the finished audio stream while keeping the model warm for the next recording.
                recognizer.reset();
            }
        }

        void close() { recognizer.close(); }
    }
}
