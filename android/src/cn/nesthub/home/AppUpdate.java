package cn.nesthub.home;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.widget.Toast;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

final class AppUpdate {
    static final int INSTALL_PERMISSION = 62;
    private static final long CHECK_INTERVAL = 30 * 60 * 1000L;
    private static final int MAX_APK_SIZE = 32 * 1024 * 1024;
    private static final int SIGNING_FLAGS = Build.VERSION.SDK_INT >= 28
            ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;

    private final Activity activity;
    private final Runnable changed;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final PackageInfo installed;
    private volatile String info;
    private String phase;
    private int generation;
    private long nextCheck;
    private boolean waitingForPermission;

    AppUpdate(Activity activity, Runnable changed) {
        this.activity = activity;
        this.changed = changed;
        try {
            installed = activity.getPackageManager().getPackageInfo(activity.getPackageName(), SIGNING_FLAGS);
        } catch (PackageManager.NameNotFoundException e) {
            throw new IllegalStateException(e);
        }
        setState("idle", "", false);
    }

    String info() { return info; }

    void action() {
        if ("ready".equals(phase)) install();
        else check(true);
    }

    void check(boolean manual) {
        if (waitingForPermission || "checking".equals(phase) || "downloading".equals(phase)) return;
        if (!manual && SystemClock.elapsedRealtime() < nextCheck) return;
        JSONObject auth = Local.auth(activity);
        if (!auth.has("token")) return;
        int request = ++generation;
        nextCheck = SystemClock.elapsedRealtime() + CHECK_INTERVAL;
        setState("checking", "正在检查更新…", true);
        worker.execute(() -> checkRelease(auth, request));
    }

    void signedOut() {
        generation++;
        waitingForPermission = false;
        nextCheck = 0;
        setState("idle", "", true);
    }

    void close() { worker.shutdownNow(); }

    private void checkRelease(JSONObject auth, int request) {
        try {
            String server = auth.getString("server"), token = auth.getString("token");
            Net.Reply response = Net.call(server, token, "android-update", "GET", new JSONObject());
            if (response.status == 404) {
                report(request, "idle", "家庭服务器暂未发布安卓更新。", false);
                return;
            }
            if (response.status != 200) throw new IOException();
            Release release = new Release(new JSONObject(response.text));
            if (release.code <= versionCode(installed)) {
                report(request, "idle", "当前已是最新版本。", false);
                return;
            }
            File apk = UpdatePackageProvider.apkFile(activity);
            boolean download = !apk.isFile() || apk.length() != release.size || !checksum(apk).equals(release.sha256);
            if (download) {
                report(request, "downloading", "正在下载 " + release.version + "…", false);
                download(server, token, release, apk);
            } else {
                verifyPackage(apk, release);
            }
            report(request, "ready", "新版 " + release.version + " 已下载。", download);
        } catch (UpdateException e) {
            report(request, "idle", e.getMessage(), false);
        } catch (Exception e) {
            report(request, "idle", "更新失败，请确认家庭服务器可访问后重试。", false);
        }
    }

    private void download(String server, String token, Release release, File apk) throws Exception {
        String path = "android-update/apk?versionCode=" + release.code + "&sha256=" + release.sha256;
        HttpURLConnection connection = Net.open(server, token, path, "GET", UpdatePackageProvider.APK_MIME);
        File pending = null;
        try {
            int status = connection.getResponseCode();
            if (status == 409) throw new UpdateException("服务器上的版本已变更，请重新检查更新。");
            if (status != 200) throw new IOException();
            pending = File.createTempFile("nesthub-update-", ".apk", apk.getParentFile());
            try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(pending)) {
                byte[] buffer = new byte[16384];
                long count = 0;
                int size;
                while ((size = input.read(buffer)) != -1) {
                    if (Thread.currentThread().isInterrupted()) throw new IOException();
                    count += size;
                    if (count > release.size) throw new UpdateException("安装包大小不匹配，请重试。");
                    output.write(buffer, 0, size);
                }
                if (count != release.size) throw new UpdateException("安装包下载不完整，请重试。");
            }
            if (!checksum(pending).equals(release.sha256)) throw new UpdateException("安装包校验失败，请重试。");
            verifyPackage(pending, release);
            Files.move(pending.toPath(), apk.toPath(), StandardCopyOption.REPLACE_EXISTING);
        } finally {
            connection.disconnect();
            if (pending != null) pending.delete();
        }
    }

    private static String checksum(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[16384];
            int size;
            while ((size = input.read(buffer)) != -1) digest.update(buffer, 0, size);
        }
        StringBuilder hash = new StringBuilder(64);
        for (byte value : digest.digest()) hash.append(Character.forDigit((value >> 4) & 15, 16))
                .append(Character.forDigit(value & 15, 16));
        return hash.toString();
    }

    private void verifyPackage(File apk, Release release) throws UpdateException {
        PackageInfo candidate = activity.getPackageManager().getPackageArchiveInfo(apk.getPath(), SIGNING_FLAGS);
        if (candidate == null || !installed.packageName.equals(candidate.packageName) ||
                versionCode(candidate) != release.code || !release.version.equals(candidate.versionName)) {
            throw new UpdateException("安装包与发布版本不匹配。");
        }
        Signature[] current = signers(installed), next = signers(candidate);
        if (current == null || current.length == 0 || !Arrays.equals(current, next)) {
            throw new UpdateException("安装包签名与当前栖家不匹配。");
        }
    }

    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private static Signature[] signers(PackageInfo info) {
        if (Build.VERSION.SDK_INT < 28) return info.signatures;
        return info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
    }

    private void report(int request, String phase, String summary, boolean downloaded) {
        activity.runOnUiThread(() -> {
            if (request != generation || activity.isDestroyed()) return;
            setState(phase, summary, true);
            if (downloaded) Toast.makeText(activity, "新版栖家已下载，可在设置中安装。", Toast.LENGTH_LONG).show();
        });
    }

    private void setState(String phase, String summary, boolean notify) {
        this.phase = phase;
        try {
            info = new JSONObject().put("version", installed.versionName).put("phase", phase)
                    .put("summary", summary).toString();
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        if (notify) changed.run();
    }

    private void install() {
        if (!UpdatePackageProvider.apkFile(activity).isFile()) {
            setState("idle", "安装包已清理，请重新下载。", true);
            check(true);
            return;
        }
        try {
            if (!activity.getPackageManager().canRequestPackageInstalls()) {
                activity.startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.fromParts("package", activity.getPackageName(), null)), INSTALL_PERMISSION);
                waitingForPermission = true;
                return;
            }
            Intent installer = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(UpdatePackageProvider.uri(activity), UpdatePackageProvider.APK_MIME)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(installer);
        } catch (ActivityNotFoundException | SecurityException e) {
            setState("ready", "无法打开系统安装界面，请检查手机的应用安装设置。", true);
        }
    }

    void permissionReturned() {
        boolean waiting = waitingForPermission;
        waitingForPermission = false;
        if (!waiting || !"ready".equals(phase)) return;
        if (activity.getPackageManager().canRequestPackageInstalls()) install();
        else setState("ready", "请允许栖家安装应用后重试。", true);
    }

    private static final class Release {
        final String version, sha256;
        final long code, size;

        Release(JSONObject info) throws JSONException, UpdateException {
            version = info.getString("version");
            sha256 = info.getString("sha256");
            code = info.getLong("versionCode");
            size = info.getLong("size");
            if (!version.matches("[0-9]+\\.[0-9]+\\.[0-9]+") || !sha256.matches("[a-f0-9]{64}") ||
                    code <= 0 || size <= 0 || size > MAX_APK_SIZE) throw new UpdateException("服务器上的更新信息无效。");
        }
    }

    private static final class UpdateException extends IOException {
        UpdateException(String message) { super(message); }
    }
}
