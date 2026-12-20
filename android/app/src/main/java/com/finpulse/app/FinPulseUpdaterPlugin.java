package com.finpulse.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.HttpsURLConnection;

@CapacitorPlugin(name = "FinPulseUpdater")
public class FinPulseUpdaterPlugin extends Plugin {

    private static final int BUFFER_SIZE = 16 * 1024;
    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int READ_TIMEOUT_MS = 45_000;
    private static final int MANIFEST_TIMEOUT_MS = 12_000;
    private static final int MANIFEST_MAX_BYTES = 1024 * 1024;
    private static final int MAX_REDIRECTS = 5;

    private final ExecutorService downloadExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService manifestExecutor = Executors.newCachedThreadPool();
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);

    @Override
    protected void handleOnDestroy() {
        cancelRequested.set(true);
        downloadExecutor.shutdownNow();
        manifestExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getInstalledAppInfo(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            int flags = getSigningFlags();
            PackageInfo pkgInfo = pm.getPackageInfo(ctx.getPackageName(), flags);
            List<String> signerHashes = extractSignerSha256List(pkgInfo);

            JSObject ret = new JSObject();
            ret.put("packageId", ctx.getPackageName());
            ret.put("versionName", pkgInfo.versionName != null ? pkgInfo.versionName : "0.0.0");
            ret.put("versionCode", PackageInfoCompat.getLongVersionCode(pkgInfo));
            ret.put("sdkInt", Build.VERSION.SDK_INT);
            ret.put("signingCertSha256", signerHashes.isEmpty() ? "" : signerHashes.get(0));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Unable to inspect installed application metadata: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        boolean granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            getContext().getPackageManager().canRequestPackageInstalls();
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            startActivityForResult(call, intent, "onInstallPermissionResult");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("granted", true);
        call.resolve(ret);
    }

    @ActivityCallback
    private void onInstallPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        boolean granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            getContext().getPackageManager().canRequestPackageInstalls();
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelRequested.set(true);
        JSObject ret = new JSObject();
        ret.put("cancelled", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void fetchReleaseManifest(PluginCall call) {
        String manifestUrl = call.getString("url", "");
        if (!isTrustedHttpsManifestUrl(manifestUrl)) {
            call.reject("Blocked untrusted or non-HTTPS release manifest URL.");
            return;
        }

        manifestExecutor.execute(() -> {
            HttpsURLConnection conn = null;
            try {
                conn = openTrustedManifestConnection(manifestUrl);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    call.reject("Update server returned HTTP " + status + ".");
                    return;
                }

                java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
                try (InputStream in = new BufferedInputStream(conn.getInputStream())) {
                    byte[] buf = new byte[BUFFER_SIZE];
                    int r;
                    int total = 0;
                    while ((r = in.read(buf)) != -1) {
                        total += r;
                        if (total > MANIFEST_MAX_BYTES) {
                            throw new SecurityException("Release manifest exceeded maximum allowed size.");
                        }
                        baos.write(buf, 0, r);
                    }
                }

                JSObject res = new JSObject();
                res.put("json", baos.toString("UTF-8"));
                res.put("httpStatus", status);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(
                    e.getMessage() != null ? e.getMessage() : "Unable to fetch release manifest.",
                    e
                );
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void downloadAndVerifyApk(PluginCall call) {
        String downloadUrl = call.getString("url", "");
        String expectedSha256 = call.getString("expectedSha256", "").toLowerCase(Locale.ROOT).trim();
        String fileName = call.getString("fileName", "");
        String expectedPackageId = call.getString("expectedPackageId", getContext().getPackageName());
        long expectedBuildNumber = call.getInt("expectedBuildNumber", 0);

        if (!isTrustedHttpsApkUrl(downloadUrl)) {
            call.reject("Blocked untrusted or non-HTTPS APK download URL.");
            return;
        }
        if (expectedSha256.length() != 64 || !expectedSha256.matches("^[a-f0-9]{64}$")) {
            call.reject("Invalid or missing expected SHA-256 checksum.");
            return;
        }
        if (!isSafeApkFileName(fileName)) {
            call.reject("Invalid or unsafe APK filename: " + fileName);
            return;
        }
        if (!getContext().getPackageName().equals(expectedPackageId)) {
            call.reject("Package ID mismatch: expected " + getContext().getPackageName());
            return;
        }

        cancelRequested.set(false);

        downloadExecutor.execute(() -> {
            File updatesDir = new File(getContext().getFilesDir(), "updates");
            if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                call.reject("Failed to create internal updates directory.");
                return;
            }

            File partFile = new File(updatesDir, fileName + ".part");
            File finalFile = new File(updatesDir, fileName);

            HttpsURLConnection conn = null;
            try {
                if (partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }

                conn = openTrustedHttpsConnection(downloadUrl);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new SecurityException("APK download failed with HTTP status " + status);
                }

                long totalBytes = conn.getContentLengthLong();
                long downloaded = 0;
                MessageDigest digest = MessageDigest.getInstance("SHA-256");

                try (
                    InputStream in = new BufferedInputStream(conn.getInputStream());
                    FileOutputStream out = new FileOutputStream(partFile)
                ) {
                    byte[] buffer = new byte[BUFFER_SIZE];
                    int read;
                    long lastEmitMs = 0;

                    while ((read = in.read(buffer)) != -1) {
                        if (cancelRequested.get()) {
                            throw new InterruptedException("Download cancelled by user.");
                        }
                        out.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        downloaded += read;

                        long now = System.currentTimeMillis();
                        if (now - lastEmitMs >= 120 || (totalBytes > 0 && downloaded >= totalBytes)) {
                            lastEmitMs = now;
                            emitProgress(downloaded, totalBytes);
                        }
                    }
                    out.flush();
                }

                String actualSha256 = toHex(digest.digest());
                if (!constantTimeEquals(actualSha256, expectedSha256)) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    throw new SecurityException(
                        "Downloaded APK SHA-256 verification failed. Expected " +
                        expectedSha256.substring(0, 12) + "... got " + actualSha256.substring(0, 12) + "..."
                    );
                }

                ApkVerificationResult pkgCheck = verifyApkArchive(partFile, expectedBuildNumber);

                if (finalFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                }
                if (!partFile.renameTo(finalFile)) {
                    throw new IllegalStateException("Failed to finalize verified APK file.");
                }

                JSObject res = new JSObject();
                res.put("verified", true);
                res.put("fileName", fileName);
                res.put("filePath", finalFile.getAbsolutePath());
                res.put("sha256", actualSha256);
                res.put("bytesDownloaded", downloaded);
                res.put("packageId", pkgCheck.packageName);
                res.put("versionCode", pkgCheck.versionCode);
                res.put("versionName", pkgCheck.versionName);
                call.resolve(res);
            } catch (InterruptedException ie) {
                if (partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }
                call.reject("Download cancelled.", "CANCELLED", ie);
            } catch (Exception e) {
                if (partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }
                call.reject(e.getMessage() != null ? e.getMessage() : "APK download or verification failed.", e);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void installVerifiedApk(PluginCall call) {
        String fileName = call.getString("fileName", "");
        String expectedSha256 = call.getString("expectedSha256", "").toLowerCase(Locale.ROOT).trim();
        long expectedBuildNumber = call.getInt("expectedBuildNumber", 0);

        if (!isSafeApkFileName(fileName)) {
            call.reject("Invalid APK filename.");
            return;
        }

        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !getContext().getPackageManager().canRequestPackageInstalls()
        ) {
            call.reject(
                "Permission to install unknown apps is required in Android Settings.",
                "INSTALL_PERMISSION_REQUIRED"
            );
            return;
        }

        File updatesDir = new File(getContext().getFilesDir(), "updates");
        File apkFile = new File(updatesDir, fileName);
        if (!apkFile.exists()) {
            call.reject("Verified APK not found on device. Please download again.");
            return;
        }

        try {
            if (expectedSha256.length() != 64) {
                throw new SecurityException("Missing expected SHA-256 prior to installation.");
            }
            String actualSha = computeFileSha256(apkFile);
            if (!constantTimeEquals(actualSha, expectedSha256)) {
                //noinspection ResultOfMethodCallIgnored
                apkFile.delete();
                throw new SecurityException("APK integrity changed prior to installation; deleted corrupted file.");
            }

            verifyApkArchive(apkFile, expectedBuildNumber);

            Uri contentUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                apkFile
            );

            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true);
            intent.putExtra(Intent.EXTRA_RETURN_RESULT, true);
            intent.putExtra(Intent.EXTRA_INSTALLER_PACKAGE_NAME, getContext().getPackageName());

            startActivityForResult(call, intent, "onPackageInstallerResult");
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Unable to launch package installer.", e);
        }
    }

    @ActivityCallback
    private void onPackageInstallerResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        int code = result != null ? result.getResultCode() : Activity.RESULT_CANCELED;
        if (code == Activity.RESULT_OK) {
            ret.put("status", "installed");
            call.resolve(ret);
        } else if (code == Activity.RESULT_CANCELED) {
            ret.put("status", "cancelled");
            call.resolve(ret);
        } else {
            ret.put("status", "failed");
            ret.put("resultCode", code);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void clearDownloadedUpdates(PluginCall call) {
        File updatesDir = new File(getContext().getFilesDir(), "updates");
        int removed = 0;
        if (updatesDir.exists()) {
            File[] files = updatesDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (f.delete()) removed++;
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("removedFiles", removed);
        call.resolve(ret);
    }

    private void emitProgress(long downloaded, long totalBytes) {
        int percent = totalBytes > 0 ? (int) Math.min(100, Math.round((downloaded * 100.0) / totalBytes)) : -1;
        JSObject data = new JSObject();
        data.put("bytesDownloaded", downloaded);
        data.put("totalBytes", totalBytes);
        data.put("percent", percent);
        notifyListeners("updateDownloadProgress", data);
    }

    private ApkVerificationResult verifyApkArchive(File apkFile, long expectedBuildNumber) throws Exception {
        Context ctx = getContext();
        PackageManager pm = ctx.getPackageManager();
        PackageInfo installedInfo = pm.getPackageInfo(ctx.getPackageName(), getSigningFlags());
        long installedCode = PackageInfoCompat.getLongVersionCode(installedInfo);
        List<String> installedSigners = extractSignerSha256List(installedInfo);

        PackageInfo archiveInfo = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), getSigningFlags());
        if (archiveInfo == null) {
            throw new SecurityException("Downloaded file is not a valid Android APK archive.");
        }

        if (!ctx.getPackageName().equals(archiveInfo.packageName)) {
            throw new SecurityException(
                "APK package ID mismatch: expected " + ctx.getPackageName() + " but found " + archiveInfo.packageName
            );
        }

        if (
            archiveInfo.applicationInfo != null &&
            (archiveInfo.applicationInfo.flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0
        ) {
            throw new SecurityException("Debuggable APK rejected. Only signed release APKs may be installed.");
        }

        long archiveCode = PackageInfoCompat.getLongVersionCode(archiveInfo);
        if (archiveCode <= installedCode) {
            throw new SecurityException(
                "Downgrade or same-version APK blocked (downloaded build " + archiveCode +
                ", installed build " + installedCode + ")."
            );
        }
        if (expectedBuildNumber > 0 && archiveCode < expectedBuildNumber) {
            throw new SecurityException(
                "APK build number " + archiveCode + " is older than expected manifest build " + expectedBuildNumber + "."
            );
        }

        List<String> archiveSigners = extractSignerSha256List(archiveInfo);
        if (installedSigners.isEmpty() || archiveSigners.isEmpty()) {
            throw new SecurityException("Unable to verify APK signing certificate identity.");
        }

        boolean certMatches = false;
        for (String s : archiveSigners) {
            if (installedSigners.contains(s)) {
                certMatches = true;
                break;
            }
        }
        if (!certMatches) {
            throw new SecurityException("Signing certificate mismatch with installed FinPulse application.");
        }

        return new ApkVerificationResult(
            archiveInfo.packageName,
            archiveCode,
            archiveInfo.versionName != null ? archiveInfo.versionName : ""
        );
    }

    private static int getSigningFlags() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            //noinspection deprecation
            return PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES;
        }
        //noinspection deprecation
        return PackageManager.GET_SIGNATURES;
    }

    private static List<String> extractSignerSha256List(PackageInfo pkgInfo) throws Exception {
        List<Signature> sigs = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && pkgInfo.signingInfo != null) {
            Signature[] contents = pkgInfo.signingInfo.getApkContentsSigners();
            if (contents != null && contents.length > 0) {
                sigs.addAll(Arrays.asList(contents));
            } else {
                Signature[] history = pkgInfo.signingInfo.getSigningCertificateHistory();
                if (history != null) {
                    sigs.addAll(Arrays.asList(history));
                }
            }
        }
        //noinspection deprecation
        if (sigs.isEmpty() && pkgInfo.signatures != null) {
            //noinspection deprecation
            sigs.addAll(Arrays.asList(pkgInfo.signatures));
        }

        List<String> hashes = new ArrayList<>();
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        for (Signature sig : sigs) {
            hashes.add(toHex(md.digest(sig.toByteArray())));
            md.reset();
        }
        return hashes;
    }

    static boolean isTrustedHttpsManifestUrl(String url) {
        if (url == null) return false;
        String trimmed = url.trim();
        return trimmed.startsWith("https://fin-pulse-bay.vercel.app/releases/");
    }

    static boolean isTrustedHttpsApkUrl(String url) {
        if (url == null) return false;
        String trimmed = url.trim();
        return trimmed.startsWith("https://fin-pulse-bay.vercel.app/releases/apks/") ||
            trimmed.startsWith("https://github.com/rajesh30062003/FinPulse/releases/download/");
    }

    private static HttpsURLConnection openTrustedManifestConnection(String startUrl) throws Exception {
        String current = startUrl;
        for (int i = 0; i <= MAX_REDIRECTS; i++) {
            URL url = new URL(current);
            if (!"https".equalsIgnoreCase(url.getProtocol())) {
                throw new SecurityException("Blocked non-HTTPS manifest or redirect target.");
            }
            HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(MANIFEST_TIMEOUT_MS);
            conn.setReadTimeout(MANIFEST_TIMEOUT_MS);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Cache-Control", "no-cache, no-store, must-revalidate");
            conn.setRequestProperty("Pragma", "no-cache");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM ||
                code == HttpURLConnection.HTTP_MOVED_TEMP ||
                code == HttpURLConnection.HTTP_SEE_OTHER ||
                code == 307 || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (!isTrustedHttpsManifestUrl(location)) {
                    throw new SecurityException("Blocked manifest redirect to untrusted host.");
                }
                current = location;
                continue;
            }
            return conn;
        }
        throw new SecurityException("Too many redirects while fetching manifest.");
    }

    static boolean isTrustedRedirectTarget(String url) {
        return isTrustedHttpsApkUrl(url) ||
            (url != null && url.startsWith("https://objects.githubusercontent.com/")) ||
            (url != null && url.startsWith("https://release-assets.githubusercontent.com/"));
    }

    private static HttpsURLConnection openTrustedHttpsConnection(String startUrl) throws Exception {
        String current = startUrl;
        for (int i = 0; i <= MAX_REDIRECTS; i++) {
            URL url = new URL(current);
            if (!"https".equalsIgnoreCase(url.getProtocol())) {
                throw new SecurityException("Blocked non-HTTPS download or redirect target.");
            }
            HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM ||
                code == HttpURLConnection.HTTP_MOVED_TEMP ||
                code == HttpURLConnection.HTTP_SEE_OTHER ||
                code == 307 || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (!isTrustedRedirectTarget(location)) {
                    throw new SecurityException("Blocked redirect to untrusted host.");
                }
                current = location;
                continue;
            }
            return conn;
        }
        throw new SecurityException("Too many redirects while downloading APK.");
    }

    static boolean isSafeApkFileName(String fileName) {
        if (fileName == null || fileName.isEmpty()) return false;
        if (fileName.contains("/") || fileName.contains("\\") || fileName.contains("..")) return false;
        if (!fileName.endsWith(".apk")) return false;
        if (fileName.toLowerCase(Locale.ROOT).contains("debug")) return false;
        return fileName.matches("^[A-Za-z0-9._-]+\\.apk$");
    }

    private static String computeFileSha256(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[BUFFER_SIZE];
        try (InputStream in = new BufferedInputStream(new FileInputStream(file))) {
            int r;
            while ((r = in.read(buf)) != -1) {
                md.update(buf, 0, r);
            }
        }
        return toHex(md.digest());
    }

    static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null || a.length() != b.length()) return false;
        int diff = 0;
        for (int i = 0; i < a.length(); i++) {
            diff |= a.charAt(i) ^ b.charAt(i);
        }
        return diff == 0;
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static final class ApkVerificationResult {
        final String packageName;
        final long versionCode;
        final String versionName;

        ApkVerificationResult(String packageName, long versionCode, String versionName) {
            this.packageName = packageName;
            this.versionCode = versionCode;
            this.versionName = versionName;
        }
    }
}
