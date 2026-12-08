package cn.bangnote.apkinstall;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

@CapacitorPlugin(name = "ApkInstall")
public class ApkInstallPlugin extends Plugin {
    private static final byte[] ZIP_LOCAL = new byte[] { 0x50, 0x4b, 0x03, 0x04 };
    private static final byte[] ZIP_EOCD = new byte[] { 0x50, 0x4b, 0x05, 0x06 };

    @PluginMethod
    public void install(PluginCall call) {
        String url = call.getString("url", "");
        try {
            File apk = download(url);
            new Handler(Looper.getMainLooper()).post(() -> present(apk, call));
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "更新失败" : error.getMessage());
        }
    }

    private File download(String url) throws Exception {
        URI parsed = URI.create(url == null ? "" : url.trim());
        if (!"https".equalsIgnoreCase(parsed.getScheme())
            || !"bangnote.cn".equalsIgnoreCase(parsed.getHost())
            || !"/download/android".equals(parsed.getPath())) {
            throw new IllegalArgumentException("只能安装 bangnote.cn 提供的安装包");
        }
        HttpURLConnection connection = (HttpURLConnection) parsed.toURL().openConnection();
        connection.setInstanceFollowRedirects(true);
        connection.setConnectTimeout(20_000);
        connection.setReadTimeout(120_000);
        connection.connect();
        int status = connection.getResponseCode();
        if (status < 200 || status >= 300) {
            connection.disconnect();
            throw new IllegalStateException("下载失败 HTTP " + status);
        }
        long expected = connection.getContentLengthLong();
        File dir = new File(getContext().getCacheDir(), "apk-update");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("无法保存安装包");
        File partial = new File(dir, "update.apk.partial");
        File dest = new File(dir, "update.apk");
        long received = 0;
        try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(partial)) {
            byte[] buffer = new byte[8192];
            int count;
            long lastNotified = 0;
            while ((count = input.read(buffer)) >= 0) {
                output.write(buffer, 0, count);
                received += count;
                if (received - lastNotified >= 262144) {
                    notifyProgress(received, expected);
                    lastNotified = received;
                }
            }
        } finally {
            connection.disconnect();
        }
        notifyProgress(received, expected);
        if ((expected > 0 && received != expected) || !isCompleteZip(partial)) {
            Files.deleteIfExists(partial.toPath());
            throw new IllegalStateException("安装包不完整");
        }
        Files.move(partial.toPath(), dest.toPath(), StandardCopyOption.REPLACE_EXISTING);
        return dest;
    }

    private void notifyProgress(long received, long total) {
        JSObject data = new JSObject();
        data.put("received", received);
        data.put("total", total);
        notifyListeners("progress", data);
    }

    private void present(File apk, PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName()));
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(settings);
                JSObject result = new JSObject();
                result.put("needsPermission", true);
                call.resolve(result);
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".apkinstall", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.setClipData(ClipData.newRawUri("update", uri));
            getContext().startActivity(intent);
            JSObject result = new JSObject();
            result.put("needsPermission", false);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "无法打开安装确认" : error.getMessage());
        }
    }

    private boolean isCompleteZip(File file) throws Exception {
        if (file.length() < 22) return false;
        try (RandomAccessFile handle = new RandomAccessFile(file, "r")) {
            byte[] head = new byte[4];
            handle.readFully(head);
            if (!startsWith(head, ZIP_LOCAL)) return false;
            int tailLength = (int) Math.min(file.length(), 65535 + 22);
            byte[] tail = new byte[tailLength];
            handle.seek(file.length() - tailLength);
            handle.readFully(tail);
            for (int index = 0; index <= tail.length - ZIP_EOCD.length; index += 1) {
                if (tail[index] == ZIP_EOCD[0] && tail[index + 1] == ZIP_EOCD[1]
                    && tail[index + 2] == ZIP_EOCD[2] && tail[index + 3] == ZIP_EOCD[3]) {
                    return true;
                }
            }
            return false;
        }
    }

    private boolean startsWith(byte[] value, byte[] prefix) {
        if (value.length < prefix.length) return false;
        for (int index = 0; index < prefix.length; index += 1) {
            if (value[index] != prefix[index]) return false;
        }
        return true;
    }
}
