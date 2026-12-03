package com.microsoft.codepush.react;

import android.content.Context;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

/**
 * Small JSON documents for crash reporting and segments (attributes, report queue, session marker),
 * kept in files under {@code <files dir>/CodePushTelemetry/<key>.json}. Used synchronously from JS
 * (getTelemetryValue / setTelemetryValue) so that a fatal JS error can be written before the app dies.
 *
 * Also installs a process-wide uncaught exception handler (when crash reporting is enabled) that
 * writes {@code nativeCrash.json} and then calls the previous handler. JS reads and reports it on the
 * next launch. Every method here swallows its own errors: the reporter must never crash the app.
 */
public class CodePushTelemetryStore {
    static final String DIRECTORY_NAME = "CodePushTelemetry";
    static final String NATIVE_CRASH_KEY = "nativeCrash";
    private static final Pattern KEY_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{1,64}$");
    /** Hard cap of one document (the JS side keeps them far smaller). */
    private static final int MAX_VALUE_BYTES = 512 * 1024;
    private static final int MAX_STACK_CHARS = 8 * 1024;

    private static volatile boolean sCrashHandlerInstalled = false;

    private final File mDirectory;

    public CodePushTelemetryStore(Context context) {
        mDirectory = new File(context.getApplicationContext().getFilesDir(), DIRECTORY_NAME);
    }

    private File fileForKey(String key) {
        if (key == null || !KEY_PATTERN.matcher(key).matches()) {
            return null;
        }
        return new File(mDirectory, key + ".json");
    }

    /** Returns the stored value, or "" when there is none (or on any error). */
    public synchronized String get(String key) {
        try {
            File file = fileForKey(key);
            if (file == null || !file.isFile()) {
                return "";
            }
            if (file.length() > MAX_VALUE_BYTES) {
                file.delete();
                return "";
            }
            InputStream in = new FileInputStream(file);
            try {
                ByteArrayOutputStream out = new ByteArrayOutputStream((int) file.length());
                byte[] buffer = new byte[8192];
                int n;
                while ((n = in.read(buffer)) > 0) {
                    out.write(buffer, 0, n);
                }
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            } finally {
                in.close();
            }
        } catch (Throwable e) {
            return "";
        }
    }

    /** Writes (atomically: temp file + rename) or, for an empty value, deletes. Returns false on failure. */
    public synchronized boolean set(String key, String value) {
        try {
            File file = fileForKey(key);
            if (file == null) {
                return false;
            }
            if (value == null || value.isEmpty()) {
                return !file.exists() || file.delete();
            }
            byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
            if (bytes.length > MAX_VALUE_BYTES) {
                return false;
            }
            if (!mDirectory.isDirectory() && !mDirectory.mkdirs()) {
                return false;
            }
            File tmp = new File(mDirectory, key + ".json.tmp");
            FileOutputStream out = new FileOutputStream(tmp);
            try {
                out.write(bytes);
                out.getFD().sync();
            } finally {
                out.close();
            }
            return tmp.renameTo(file);
        } catch (Throwable e) {
            return false;
        }
    }

    /**
     * Installs the uncaught exception handler once per process. JS fatal errors
     * (com.facebook.react.common.JavascriptException) are skipped: the JS handler already queued them.
     */
    public void installCrashHandler() {
        synchronized (CodePushTelemetryStore.class) {
            if (sCrashHandlerInstalled) {
                return;
            }
            sCrashHandlerInstalled = true;
        }
        try {
            final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
            Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
                @Override
                public void uncaughtException(Thread thread, Throwable throwable) {
                    try {
                        recordNativeCrash(thread, throwable);
                    } catch (Throwable ignored) {
                        // Never interfere with the crash itself.
                    }
                    if (previous != null) {
                        previous.uncaughtException(thread, throwable);
                    }
                }
            });
        } catch (Throwable e) {
            CodePushUtils.log("Could not install the CodePush crash handler: " + e);
        }
    }

    void recordNativeCrash(Thread thread, Throwable throwable) throws Exception {
        if (throwable == null) {
            return;
        }
        String name = throwable.getClass().getName();
        if (name.endsWith(".JavascriptException")) {
            return;
        }
        StringWriter sw = new StringWriter();
        throwable.printStackTrace(new PrintWriter(sw));
        String stack = sw.toString();
        if (stack.length() > MAX_STACK_CHARS) {
            stack = stack.substring(0, MAX_STACK_CHARS);
        }
        String message = throwable.getMessage();
        if (message != null && message.length() > 1024) {
            message = message.substring(0, 1024);
        }
        JSONObject crash = new JSONObject();
        crash.put("type", name);
        crash.put("message", message == null ? "" : message);
        crash.put("stack", stack);
        crash.put("thread", thread == null ? "" : thread.getName());
        crash.put("time", System.currentTimeMillis());
        crash.put("platform", "android");
        set(NATIVE_CRASH_KEY, crash.toString());
    }
}
