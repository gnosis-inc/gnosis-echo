package com.gnosisecho.app;

import android.annotation.SuppressLint;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.ProfileStore;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

/**
 * 確かめるページを、echo の画面とは別の WebView で開いて操作する。使うのは page.mjs だけ（iOS は EchoPage.swift で同じ形）。
 * ページからは echo の画面・保管庫・プラグインに触れない（ブリッジを付けない。ログインの置き場も分ける）。
 * 押すのは本物の指と同じ道（dispatchTouchEvent）を通す。
 */
@CapacitorPlugin(name = "EchoPage")
public class EchoPagePlugin extends Plugin {
    private static class Site {
        String domain;
        final List<String> paths = new ArrayList<>();
    }

    private interface Body {
        void run(WebView page) throws Exception;
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView page;
    // ページの読み込みの別スレッドからも読む・書く
    private volatile List<Site> blockList = new ArrayList<>();
    private volatile String blocked;
    private volatile String failure;
    private JSArray dialogs = new JSArray();
    private boolean loading;
    // 次のページを頼んでから返事が来るまで（onPageStarted はまだ来ない）。頼んだ時刻
    private volatile long asked;
    private boolean yes;

    // ---- 開く・置く・閉じる ----

    @SuppressLint("SetJavaScriptEnabled")
    @PluginMethod
    public void open(PluginCall call) {
        String url = target(call);
        JSObject frame = call.getObject("frame");
        JSArray list = call.getArray("blocked");
        if (url == null || frame == null || list == null) { call.reject("url・frame・blocked が要ります"); return; }
        main.post(() -> {
            try {
                remove();
                List<Site> sites = new ArrayList<>();
                for (int i = 0; i < list.length(); i++) {
                    JSONObject o = list.getJSONObject(i);
                    Site s = new Site();
                    s.domain = o.getString("domain");
                    JSONArray paths = o.getJSONArray("paths");
                    for (int j = 0; j < paths.length(); j++) s.paths.add(paths.getString(j));
                    sites.add(s);
                }
                blockList = sites;
                WebView view = new WebView(getActivity());
                // ログインの置き場を echo の画面と分ける。分けられない古い WebView でも origin が違うので中身は混ざらない
                if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                    ProfileStore.getInstance().getOrCreateProfile("echo-page");
                    WebViewCompat.setProfile(view, "echo-page");
                }
                WebSettings s = view.getSettings();
                s.setJavaScriptEnabled(true);
                s.setDomStorageEnabled(true);
                s.setAllowFileAccess(false);
                s.setAllowContentAccess(false);
                s.setUseWideViewPort(true);
                s.setLoadWithOverviewMode(true);
                s.setJavaScriptCanOpenWindowsAutomatically(true);
                // 別の窓は作らず、同じ所で開く
                s.setSupportMultipleWindows(false);
                s.setUserAgentString(s.getUserAgentString() + " gnosis-echo");
                view.setWebViewClient(new Client());
                view.setWebChromeClient(new Chrome());
                view.setDownloadListener((u, agent, disposition, mime, length) -> { failure = "ファイルのダウンロードはできません"; asked = 0; });
                ViewGroup.MarginLayoutParams at = new ViewGroup.MarginLayoutParams(0, 0);
                put(at, frame);
                ((ViewGroup) getBridge().getWebView().getParent()).addView(view, at);
                page = view;
                loading = true;
                view.loadUrl(url);
                call.resolve();
            } catch (Exception e) { call.reject(e.toString()); }
        });
    }

    @PluginMethod
    public void load(PluginCall call) {
        String url = target(call);
        if (url == null) { call.reject("url が要ります"); return; }
        with(call, view -> { loading = true; view.loadUrl(url); call.resolve(); });
    }

    @PluginMethod
    public void place(PluginCall call) {
        JSObject frame = call.getObject("frame");
        if (frame == null) { call.reject("frame が要ります"); return; }
        with(call, view -> {
            ViewGroup.MarginLayoutParams at = (ViewGroup.MarginLayoutParams) view.getLayoutParams();
            put(at, frame);
            view.setLayoutParams(at);
            call.resolve();
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        main.post(() -> { remove(); call.resolve(); });
    }

    /** frame は echo の画面の CSS px（= dp）。echo の画面の左上から数える */
    private void put(ViewGroup.MarginLayoutParams at, JSObject f) throws JSONException {
        View echo = getBridge().getWebView();
        float d = getContext().getResources().getDisplayMetrics().density;
        at.leftMargin = echo.getLeft() + Math.round((float) f.getDouble("x") * d);
        at.topMargin = echo.getTop() + Math.round((float) f.getDouble("y") * d);
        at.width = Math.round((float) f.getDouble("width") * d);
        at.height = Math.round((float) f.getDouble("height") * d);
    }

    private void remove() {
        if (page != null) {
            ViewGroup parent = (ViewGroup) page.getParent();
            if (parent != null) parent.removeView(page);
            page.destroy();
        }
        page = null;
        blocked = null;
        failure = null;
        dialogs = new JSArray();
        loading = false;
        asked = 0;
        yes = false;
    }

    @Override
    protected void handleOnDestroy() { remove(); }

    // ---- 読む・動かす・撮る ----

    @PluginMethod
    public void eval(PluginCall call) {
        String script = call.getString("script");
        if (script == null) { call.reject("script が要ります"); return; }
        // 例外は null になって消えるので、文にして返す
        with(call, view -> view.evaluateJavascript("(()=>{try{return{value:" + script + "}}catch(e){return{error:String(e)}}})()", out -> {
            try {
                Object o = new JSONTokener(out == null ? "null" : out).nextValue();
                if (!(o instanceof JSONObject)) { call.reject("ページが答えません"); return; }
                JSONObject r = (JSONObject) o;
                if (r.has("error")) { call.reject(r.getString("error")); return; }
                JSObject result = new JSObject();
                result.put("value", r.opt("value") instanceof String ? r.getString("value") : JSObject.NULL);
                call.resolve(result);
            } catch (JSONException e) { call.reject(e.toString()); }
        }));
    }

    @PluginMethod
    public void state(PluginCall call) {
        with(call, view -> {
            JSObject out = new JSObject();
            out.put("url", view.getUrl() == null ? "" : view.getUrl());
            out.put("title", view.getTitle() == null ? "" : view.getTitle());
            // 返事が空（204）やダウンロードだと始まらないまま終わるので、いつまでも待たない
            out.put("loading", loading || asked != 0 && SystemClock.uptimeMillis() - asked < 5000);
            if (Boolean.TRUE.equals(call.getBoolean("take"))) {
                if (blocked != null) out.put("blocked", blocked);
                if (failure != null) out.put("error", failure);
                out.put("dialogs", dialogs);
                blocked = null;
                failure = null;
                dialogs = new JSArray();
            }
            call.resolve(out);
        });
    }

    /** x・y は見えている範囲の左上から、幅を 1 とした割合。高さは文字盤が出ると縮むので基準にしない */
    @PluginMethod
    public void tap(PluginCall call) {
        Double x = call.getDouble("x"), y = call.getDouble("y");
        if (x == null || y == null) { call.reject("x と y が要ります"); return; }
        with(call, view -> {
            view.requestFocus();
            // 動かした直後は、描き直しが済むまで指が前の位置のものに当たる
            boolean[] done = { false };
            Runnable press = () -> {
                if (done[0]) return;
                done[0] = true;
                if (page != view) { call.reject("ページを閉じました"); return; }
                press(call, view, (float) (x * view.getWidth()), (float) (y * view.getWidth()));
            };
            view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                @Override
                public void onComplete(long id) { view.postOnAnimation(() -> view.postOnAnimation(press)); }
            });
            main.postDelayed(press, 3000);
        });
    }

    private void press(PluginCall call, WebView view, float x, float y) {
        long down = SystemClock.uptimeMillis();
        touch(view, down, MotionEvent.ACTION_DOWN, x, y);
        main.postDelayed(() -> {
            if (page != view) { call.reject("ページを閉じました"); return; }
            touch(view, down, MotionEvent.ACTION_UP, x, y);
            // AI が欄を押したときに、文字盤で画面を隠さない
            main.postDelayed(() -> hideKeyboard(view), 200);
            call.resolve();
        }, 60);
    }

    private void touch(WebView view, long down, int action, float x, float y) {
        MotionEvent e = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0);
        e.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        view.dispatchTouchEvent(e);
        e.recycle();
    }

    private void hideKeyboard(View view) {
        InputMethodManager m = getContext().getSystemService(InputMethodManager.class);
        if (m != null) m.hideSoftInputFromWindow(view.getWindowToken(), 0);
    }

    @PluginMethod
    public void enter(PluginCall call) {
        with(call, view -> {
            view.requestFocus();
            view.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER));
            view.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER));
            call.resolve();
        });
    }

    @PluginMethod
    public void back(PluginCall call) {
        with(call, view -> {
            boolean can = view.canGoBack();
            if (can) { loading = true; view.goBack(); }
            JSObject out = new JSObject();
            out.put("moved", can);
            call.resolve(out);
        });
    }

    @PluginMethod
    public void shot(PluginCall call) {
        int width = call.getInt("width", 780);
        with(call, view -> {
            int[] at = new int[2];
            view.getLocationInWindow(at);
            int w = view.getWidth(), h = view.getHeight();
            if (w == 0 || h == 0) { call.reject("撮れません"); return; }
            int outWidth = Math.min(width, w);
            Bitmap image = Bitmap.createBitmap(outWidth, Math.max(1, Math.round((float) h * outWidth / w)), Bitmap.Config.ARGB_8888);
            PixelCopy.request(getActivity().getWindow(), new Rect(at[0], at[1], at[0] + w, at[1] + h), image, result -> {
                if (result != PixelCopy.SUCCESS) { call.reject("撮れません（" + result + "）"); return; }
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                image.compress(Bitmap.CompressFormat.JPEG, 70, bytes);
                JSObject out = new JSObject();
                out.put("data", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
                out.put("width", image.getWidth());
                out.put("height", image.getHeight());
                call.resolve(out);
            }, main);
        });
    }

    @PluginMethod
    public void answer(PluginCall call) {
        main.post(() -> { yes = Boolean.TRUE.equals(call.getBoolean("yes")); call.resolve(); });
    }

    private void with(PluginCall call, Body body) {
        main.post(() -> {
            if (page == null) { call.reject("ページを開いていません"); return; }
            try { body.run(page); } catch (Exception e) { call.reject(e.toString()); }
        });
    }

    private String target(PluginCall call) {
        String url = call.getString("url");
        String scheme = url == null ? null : Uri.parse(url).getScheme();
        return "https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme) ? url : null;
    }

    // ---- 移る先を調べる ----

    private boolean stops(Uri url) {
        String host = url.getHost();
        if (host == null) return false;
        host = host.toLowerCase(java.util.Locale.ROOT);
        while (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        String path = url.getEncodedPath() == null ? "/" : url.getEncodedPath();
        for (Site s : blockList) {
            if (!host.equals(s.domain) && !host.endsWith("." + s.domain)) continue;
            if (s.paths.isEmpty()) return true;
            for (String p : s.paths) if (path.startsWith(p)) return true;
        }
        return false;
    }

    private class Client extends WebViewClient {
        /** リンクと転送 */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String scheme = String.valueOf(url.getScheme()).toLowerCase(java.util.Locale.ROOT);
            // ほかのアプリ（電話・メール・ストアなど）は開かない
            if (!List.of("http", "https", "about", "blob", "data").contains(scheme)) {
                failure = scheme + " のリンクは開けません";
                return true;
            }
            if (!stops(url)) return false;
            blocked = url.toString();
            return true;
        }

        /** フォームの送信（POST）は上に来ないので、読み込む所でも調べる */
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (!stops(request.getUrl())) {
                if (request.isForMainFrame()) asked = SystemClock.uptimeMillis();
                return null;
            }
            if (request.isForMainFrame()) blocked = request.getUrl().toString();
            return new WebResourceResponse("text/plain", "utf-8", 403, "Blocked", null, new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) { if (view == page) { loading = true; asked = 0; } }

        @Override
        public void onPageFinished(WebView view, String url) { if (view == page) { loading = false; asked = 0; } }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) failure = String.valueOf(error.getDescription());
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            // 部品の読み込みの失敗では、ページの失敗にしない
            if (error.getUrl() != null && error.getUrl().equals(view.getUrl())) failure = "証明書が正しくありません";
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // 落ちた WebView は使えない。閉じておく（echo は落とさない）
            if (view == page) remove();
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        private void note(String type, String text) {
            JSObject d = new JSObject();
            d.put("type", type);
            d.put("text", text);
            dialogs.put(d);
        }

        @Override
        public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
            note("alert", message);
            result.confirm();
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            note("confirm", message);
            if (yes) result.confirm(); else result.cancel();
            return true;
        }

        @Override
        public boolean onJsPrompt(WebView view, String url, String message, String value, JsPromptResult result) {
            note("prompt", message);
            if (yes) result.confirm(value); else result.cancel();
            return true;
        }

        @Override
        public boolean onJsBeforeUnload(WebView view, String url, String message, JsResult result) {
            result.confirm();
            return true;
        }
    }
}
