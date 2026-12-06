package cn.nesthub.home;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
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
    static final String REQUIRED_UPDATE = "requiredUpdate";
    private static final int MAX_APK_SIZE = 32 * 1024 * 1024;
    private static final int SIGNING_FLAGS = Build.VERSION.SDK_INT >= 28
            ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;

    private final Activity activity;
    private final Runnable changed;
    private final Runnable sessionExpired;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final PackageInfo installed;
    private volatile String info;
    private volatile boolean blocked;
    private String phase;
    private String summary;
    private String requiredServer = "";
    private Release required;
    private Release ready;
    private boolean downloadable;
    private int generation;
    private boolean waitingForPermission;
    private boolean checkAfterDownload;

    AppUpdate(Activity activity, Runnable changed, Runnable sessionExpired) {
        this.activity = activity;
        this.changed = changed;
        this.sessionExpired = sessionExpired;
        try {
            installed = activity.getPackageManager().getPackageInfo(activity.getPackageName(), SIGNING_FLAGS);
        } catch (PackageManager.NameNotFoundException e) {
            throw new IllegalStateException(e);
        }
        setState("idle", "", false);
    }

    String info() { return info; }
    boolean blocksUse() { return blocked; }
    boolean hasRequiredUpdate() { return required != null; }
    boolean canChangeServer() { return blocked && required == null && "idle".equals(phase); }
    String installedVersion() { return installed.versionName; }
    String requiredVersion() { return required == null ? "" : required.version; }
    String summary() { return summary; }
    String phase() { return phase; }

    void action() {
        requiredChanged();
        if ("ready".equals(phase)) install();
        else if (downloadable && "idle".equals(phase)) prepareDownload();
        else check();
    }

    String actionLabel() {
        if ("ready".equals(phase)) return "安装更新";
        return downloadable ? "下载更新" : "重试";
    }

    void check() {
        if ("downloading".equals(phase)) {
            checkAfterDownload = true;
            return;
        }
        if (waitingForPermission || "checking".equals(phase)) return;
        JSONObject auth = Local.auth(activity);
        if (!auth.has("token")) return;
        syncRequired(auth.optString("server"));
        Release known = required, alreadyVerified = ready;
        blocked = true;
        downloadable = false;
        int request = ++generation;
        setState("checking", "正在检查更新…", true);
        worker.execute(() -> checkRelease(auth, request, known, alreadyVerified));
    }

    void signedOut() {
        generation++;
        waitingForPermission = false;
        checkAfterDownload = false;
        blocked = false;
        requiredServer = "";
        required = null;
        ready = null;
        downloadable = false;
        setState("idle", "", true);
    }

    void close() {
        generation++;
        worker.shutdownNow();
    }

    static SharedPreferences prefs(Context context) {
        // A new login must still honor a release already seen on this server.
        return context.getSharedPreferences("nest-android-update", Context.MODE_PRIVATE);
    }

    static long installedVersionCode(Context context) {
        try {
            return versionCode(context.getPackageManager().getPackageInfo(context.getPackageName(), 0));
        } catch (PackageManager.NameNotFoundException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    static synchronized boolean recordRequired(Context context, String server, JSONObject manifest) {
        long installedCode = installedVersionCode(context);
        try {
            Release release = new Release(manifest);
            if (release.code <= installedCode) return false;
            Release previous = readRequired(context, server, installedCode);
            if (previous != null && previous.code > release.code) return false;
            if (release.matches(previous)) return true;
            JSONObject item = new JSONObject().put("server", server).put("version", release.version)
                    .put("versionCode", release.code).put("size", release.size).put("sha256", release.sha256);
            prefs(context).edit().putString(REQUIRED_UPDATE, item.toString()).commit();
            return true;
        } catch (JSONException | UpdateException invalid) {
            return false;
        }
    }

    private static Release readRequired(Context context, String server, long installedCode) {
        try {
            JSONObject record = new JSONObject(prefs(context).getString(REQUIRED_UPDATE, "{}"));
            if (!server.equals(record.optString("server"))) return null;
            Release release = new Release(record);
            return release.code > installedCode ? release : null;
        } catch (JSONException | UpdateException invalid) {
            return null;
        }
    }

    void requiredChanged() {
        JSONObject auth = Local.auth(activity);
        if (!auth.has("token")) return;
        Release previous = required;
        syncRequired(auth.optString("server"));
        if (required == null || required.matches(previous)) return;
        blocked = true;
        if ("checking".equals(phase) || "downloading".equals(phase)) changed.run();
        else showRequired(true, "请更新后继续使用栖家。");
    }

    private void syncRequired(String server) {
        Release stored = readRequired(activity, server, versionCode(installed));
        if (!server.equals(requiredServer) || required == null || (stored != null && stored.code >= required.code)) {
            required = stored;
        }
        requiredServer = server;
    }

    private void checkRelease(JSONObject auth, int request, Release known, Release alreadyVerified) {
        Release cached = restoreCachedPackage(known, alreadyVerified);
        try {
            String server = auth.getString("server"), token = auth.getString("token");
            Net.Reply response = Net.call(server, token, "android-update", "GET", new JSONObject());
            if (response.status == 401) {
                forSession(request, auth, sessionExpired);
                return;
            }
            JSONObject manifest = new JSONObject(response.text);
            if (response.status == 200) {
                Release release = new Release(manifest);
                forSession(request, auth, () -> checked(server, release, manifest, cached));
            } else if (response.status == 404 &&
                    ("ANDROID_UPDATE_NOT_PUBLISHED".equals(manifest.optString("code")) ||
                     "家庭服务器暂未发布安卓更新。".equals(manifest.optString("error")))) {
                forSession(request, auth, () -> checked(server, null, null, cached));
            } else {
                throw new IOException();
            }
        } catch (Exception e) {
            String message = e instanceof UpdateException ? e.getMessage() :
                    "无法核对当前版本，请连接家庭服务器后重试。";
            forSession(request, auth, () -> {
                ready = cached;
                showRequired(false, message);
            });
        }
    }

    private void checked(String server, Release release, JSONObject manifest, Release cached) {
        long installedCode = versionCode(installed);
        if (release != null && release.code > installedCode && (required == null || release.code >= required.code)) {
            required = release;
            recordRequired(activity, server, manifest);
        }
        syncRequired(server);
        ready = cached;
        if (required != null) {
            boolean available = required.matches(release);
            showRequired(available, available ? "请更新后继续使用栖家。" :
                    "所需版本暂时无法下载，请稍后重试。");
            return;
        }
        blocked = false;
        ready = null;
        downloadable = false;
        setState("idle", release == null ? "家庭服务器暂未发布安卓更新。" : "当前已是最新版本。", true);
    }

    private void showRequired(boolean available, String message) {
        downloadable = available;
        boolean canInstall = required != null && required.matches(ready) && UpdatePackageProvider.apkFile(activity).isFile();
        setState(canInstall ? "ready" : "idle", canInstall ? "安装包已就绪，请在系统界面完成安装。" : message, true);
    }

    private void prepareDownload() {
        JSONObject auth = Local.auth(activity);
        if (!auth.has("token") || required == null) return;
        Release release = required;
        int request = ++generation;
        setState("downloading", "正在下载并校验安装包…", true);
        worker.execute(() -> {
            try {
                File apk = UpdatePackageProvider.apkFile(activity);
                if (!isCachedPackage(apk, release)) {
                    download(auth.getString("server"), auth.getString("token"), release, apk);
                }
                forSession(request, auth, () -> {
                    ready = release;
                    downloadFinished(true, "服务器上的版本已更新，请下载新版安装包。");
                });
            } catch (SessionExpiredException e) {
                forSession(request, auth, sessionExpired);
            } catch (ReleaseChangedException e) {
                forSession(request, auth, () -> downloadFinished(!release.matches(required), e.getMessage()));
            } catch (Exception e) {
                String message = e instanceof UpdateException ? e.getMessage() :
                        "下载失败，请确认家庭服务器可访问后重试。";
                forSession(request, auth, () -> downloadFinished(true, message));
            }
        });
    }

    private void downloadFinished(boolean available, String message) {
        showRequired(available, message);
        if (checkAfterDownload) {
            checkAfterDownload = false;
            check();
        }
    }

    private Release restoreCachedPackage(Release known, Release alreadyVerified) {
        if (known == null) return null;
        File apk = UpdatePackageProvider.apkFile(activity);
        if (known.matches(alreadyVerified) && apk.isFile()) return known;
        try {
            return isCachedPackage(apk, known) ? known : null;
        } catch (Exception unavailable) {
            return null;
        }
    }

    private boolean isCachedPackage(File apk, Release release) throws Exception {
        if (!apk.isFile() || apk.length() != release.size || !checksum(apk).equals(release.sha256)) return false;
        verifyPackage(apk, release);
        return true;
    }

    private void download(String server, String token, Release release, File apk) throws Exception {
        String path = "android-update/apk?versionCode=" + release.code + "&sha256=" + release.sha256;
        HttpURLConnection connection = Net.open(server, token, path, "GET", UpdatePackageProvider.APK_MIME);
        File pending = null;
        try {
            int status = connection.getResponseCode();
            if (status == 401) throw new SessionExpiredException();
            if (status == 409) throw new ReleaseChangedException();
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

    private void forSession(int request, JSONObject auth, Runnable result) {
        activity.runOnUiThread(() -> {
            if (request != generation || activity.isDestroyed()) return;
            if (!auth.optString("token").equals(Local.auth(activity).optString("token"))) return;
            syncRequired(auth.optString("server"));
            result.run();
        });
    }

    private void setState(String phase, String summary, boolean notify) {
        this.phase = phase;
        this.summary = summary;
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
            check();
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
        requiredChanged();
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
            if (!isInteger(info.get("versionCode")) || !isInteger(info.get("size")) ||
                    !version.matches("[0-9]+\\.[0-9]+\\.[0-9]+") || !sha256.matches("[a-f0-9]{64}") ||
                    code <= 0 || size <= 0 || size > MAX_APK_SIZE) throw new UpdateException("服务器上的更新信息无效。");
        }

        private static boolean isInteger(Object value) {
            return value instanceof Integer || value instanceof Long;
        }

        boolean matches(Release other) {
            return other != null && code == other.code && size == other.size &&
                    version.equals(other.version) && sha256.equals(other.sha256);
        }
    }

    private static final class SessionExpiredException extends IOException {}

    private static final class ReleaseChangedException extends IOException {
        ReleaseChangedException() { super("服务器上的版本已变更，请重新检查更新。"); }
    }

    private static final class UpdateException extends IOException {
        UpdateException(String message) { super(message); }
    }
}
