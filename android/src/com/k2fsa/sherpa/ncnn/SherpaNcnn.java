// SPDX-License-Identifier: Apache-2.0
package com.k2fsa.sherpa.ncnn;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.LinkedHashSet;
import java.text.Normalizer;
import java.util.Set;

/** Java binding for the upstream sherpa-ncnn v2.1.15 Android JNI interface. */
public final class SherpaNcnn implements AutoCloseable {
    static { System.loadLibrary("sherpa-ncnn-jni"); }

    private static final String ASSETS = "voice-model/";
    private static final String MODEL_VERSION = "nesthub-voice-zh-14m-20230223";
    private long handle;

    public SherpaNcnn(Context context, List<String> words) throws IOException {
        Path model = prepareModel(context);
        Path vocabulary = prepareHotwords(model, words);
        try {
            handle = newFromFile(new RecognizerConfig(model, vocabulary == null ? "" : vocabulary.toString()));
        } finally {
            // The native recognizer reads the entire file during construction.
            if (vocabulary != null) vocabulary.toFile().delete();
        }
        if (handle == 0) throw new IOException("Could not load the offline voice model.");
    }

    private static Path prepareHotwords(Path model, List<String> words) throws IOException {
        if (words.isEmpty()) return null;
        Set<String> tokens = new HashSet<>();
        for (String line : Files.readAllLines(model.resolve("tokens.txt"), StandardCharsets.UTF_8)) {
            int space = line.lastIndexOf(' ');
            if (space > 0) tokens.add(line.substring(0, space));
        }
        Set<String> lines = new LinkedHashSet<>();
        for (String word : words) {
            if (word.length() < 2 || word.length() > 32) continue;
            List<String> pieces = new ArrayList<>();
            String normalized = Normalizer.normalize(word, Normalizer.Form.NFKC);
            for (int i = 0; i < normalized.length();) {
                int cp = normalized.codePointAt(i);
                String piece = new String(Character.toChars(cp));
                // The JNI hotword loader accepts only space-separated model tokens.
                // Keep recognizable segments in names with model numbers or punctuation.
                if (Character.isLetterOrDigit(cp) && tokens.contains(piece)) {
                    pieces.add(piece);
                } else {
                    if (pieces.size() >= 2) lines.add(String.join(" ", pieces));
                    pieces.clear();
                }
                i += Character.charCount(cp);
            }
            if (pieces.size() >= 2) lines.add(String.join(" ", pieces));
        }
        if (lines.isEmpty()) return null;
        Path file = Files.createTempFile(model, "hotwords-", ".txt");
        try {
            return Files.write(file, lines, StandardCharsets.UTF_8);
        } catch (IOException error) {
            Files.deleteIfExists(file);
            throw error;
        }
    }

    private static Path prepareModel(Context context) throws IOException {
        Path model = Files.createDirectories(context.getCodeCacheDir().toPath().resolve(MODEL_VERSION));
        AssetManager assets = context.getAssets();
        stageAsset(assets, model, "encoder.param", 131638);
        stageAsset(assets, model, "encoder.bin", 17353204);
        stageAsset(assets, model, "decoder.param", 438);
        stageAsset(assets, model, "decoder.bin", 3548808);
        stageAsset(assets, model, "joiner.param", 489);
        stageAsset(assets, model, "joiner.bin", 3875600);
        stageAsset(assets, model, "tokens.txt", 48697);
        return model;
    }

    private static void stageAsset(AssetManager assets, Path model, String name, int size) throws IOException {
        Path target = model.resolve(name);
        if (Files.isRegularFile(target) && Files.size(target) == size) return;
        Path temporary = Files.createTempFile(model, name, ".part");
        try {
            if (name.endsWith(".bin")) restoreWeights(assets, name, temporary, size);
            else {
                try (InputStream input = assets.open(ASSETS + name)) {
                    Files.copy(input, temporary, StandardCopyOption.REPLACE_EXISTING);
                }
            }
            if (Files.size(temporary) != size) throw new IOException("Invalid voice model asset: " + name);
            Files.move(temporary, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    private static void restoreWeights(AssetManager assets, String name, Path output, int size) throws IOException {
        byte[] even = new byte[16384];
        byte[] odd = new byte[even.length];
        byte[] combined = new byte[even.length * 2];
        try (DataInputStream first = new DataInputStream(assets.open(ASSETS + name + ".even"));
             DataInputStream second = new DataInputStream(assets.open(ASSETS + name + ".odd"));
             OutputStream restored = Files.newOutputStream(output)) {
            for (int remaining = size / 2; remaining > 0;) {
                int count = Math.min(even.length, remaining);
                first.readFully(even, 0, count);
                second.readFully(odd, 0, count);
                for (int i = 0; i < count; ++i) {
                    combined[2 * i] = even[i];
                    combined[2 * i + 1] = odd[i];
                }
                restored.write(combined, 0, count * 2);
                remaining -= count;
            }
            if (first.read() != -1 || second.read() != -1) throw new IOException("Invalid voice weights: " + name);
        }
    }

    public void acceptSamples(float[] samples) { acceptWaveform(handle, samples, FeatureExtractorConfig.SAMPLE_RATE); }
    public boolean isReady() { return isReady(handle); }
    public void decode() { decode(handle); }
    public void inputFinished() { inputFinished(handle); }
    public String getText() { return getText(handle); }
    public void reset() { reset(handle, true); }

    @Override public void close() {
        if (handle == 0) return;
        delete(handle);
        handle = 0;
    }

    private native long newFromFile(RecognizerConfig config);
    private native void acceptWaveform(long handle, float[] samples, float sampleRate);
    private native void inputFinished(long handle);
    private native boolean isReady(long handle);
    private native void decode(long handle);
    private native String getText(long handle);
    private native void reset(long handle, boolean recreate);
    private native void delete(long handle);
}

// Package and field names match the upstream JNI configuration descriptors.
final class RecognizerConfig {
    final FeatureExtractorConfig featConfig = new FeatureExtractorConfig();
    final ModelConfig modelConfig;
    final DecoderConfig decoderConfig = new DecoderConfig();
    final boolean enableEndpoint = false;
    final float rule1MinTrailingSilence = 2.4f;
    final float rule2MinTrailingSilence = 1.0f;
    final float rule3MinUtteranceLength = 30.0f;
    final String hotwordsFile;
    final float hotwordsScore = 1.5f;

    RecognizerConfig(Path model, String hotwordsFile) {
        modelConfig = new ModelConfig(model);
        this.hotwordsFile = hotwordsFile;
    }
}

final class FeatureExtractorConfig {
    static final float SAMPLE_RATE = 16000;
    final float sampleRate = SAMPLE_RATE;
    final int featureDim = 80;
}

final class ModelConfig {
    final String encoderParam, encoderBin, decoderParam, decoderBin, joinerParam, joinerBin, tokens;
    final int numThreads = 2;
    final boolean useGPU = false;

    ModelConfig(Path model) {
        encoderParam = model.resolve("encoder.param").toString();
        encoderBin = model.resolve("encoder.bin").toString();
        decoderParam = model.resolve("decoder.param").toString();
        decoderBin = model.resolve("decoder.bin").toString();
        joinerParam = model.resolve("joiner.param").toString();
        joinerBin = model.resolve("joiner.bin").toString();
        tokens = model.resolve("tokens.txt").toString();
    }
}

final class DecoderConfig {
    final String method = "modified_beam_search";
    final int numActivePaths = 4;
}
