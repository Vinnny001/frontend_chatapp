package com.jujatech.chatapp;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.ValueCallback;
import android.webkit.WebView;

import androidx.core.content.FileProvider;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;

import java.io.File;
import java.util.ArrayList;

/**
 * Files picked in the gallery / file manager are only links to the other app's copy. The web
 * view reads them later, and that often fails ("The requested file could not be read"): photos
 * still in the cloud (Google Photos), slow providers, or access that ran out. So every picked
 * file is first copied into ChatApp's own cache (the system downloads cloud photos while
 * copying), and the web app gets that copy, which can always be read.
 */
public class PickerChromeClient extends BridgeWebChromeClient {
    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());

    public PickerChromeClient(Bridge bridge) {
        super(bridge);
        context = bridge.getContext();
    }

    @Override
    public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback, FileChooserParams params) {
        return super.onShowFileChooser(webView, (picked) -> {
            if (picked == null || picked.length == 0) {
                callback.onReceiveValue(picked);
                return;
            }
            new Thread(() -> {
                Uri[] local = copyAll(picked);
                main.post(() -> callback.onReceiveValue(local));
            }).start();
        }, params);
    }

    private Uri[] copyAll(Uri[] picked) {
        String authority = context.getPackageName() + ".fileprovider";
        File root = new File(context.getCacheDir(), "picked");
        prune(root);
        long stamp = System.currentTimeMillis();
        ArrayList<Uri> out = new ArrayList<>();
        for (int i = 0; i < picked.length; i++) {
            Uri uri = picked[i];
            if (uri == null) continue;
            if (authority.equals(uri.getAuthority())) { // already ours (a photo just taken)
                out.add(uri);
                continue;
            }
            File copy = SharedFiles.copyTo(context, uri, new File(root, stamp + "/" + i));
            // Couldn't be copied: hand over the original (the web app reports it if it can't read it either).
            out.add(copy != null ? FileProvider.getUriForFile(context, authority, copy) : uri);
        }
        return out.toArray(new Uri[0]);
    }

    /** Copies from earlier picks (the web app has its own copy in memory by then). */
    private static void prune(File root) {
        File[] old = root.listFiles();
        if (old == null) return;
        long cutoff = System.currentTimeMillis() - 6 * 3600_000L;
        for (File f : old) if (f.lastModified() < cutoff) SharedFiles.delete(f);
    }
}
