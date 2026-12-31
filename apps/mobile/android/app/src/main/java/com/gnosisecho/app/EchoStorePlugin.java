package com.gnosisecho.app;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 保管庫とサインインした人を、その場でディスクに書く（#1439）。WebView の localStorage は書き込みが遅れ、
 * 直後にアプリが止められると消えるため。中身は保管庫が暗号化したものだけ。バックアップはしない（allowBackup=false）。
 */
@CapacitorPlugin(name = "EchoStore")
public class EchoStorePlugin extends Plugin {
    private SharedPreferences prefs() {
        return getContext().getSharedPreferences("echo.store", Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void get(PluginCall call) {
        JSObject result = new JSObject();
        String value = prefs().getString(call.getString("key", ""), null);
        result.put("value", value == null ? JSObject.NULL : value);
        call.resolve(result);
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || value == null) { call.reject("key と value が要ります"); return; }
        if (prefs().edit().putString(key, value).commit()) call.resolve(); else call.reject("保存できません");
    }

    @PluginMethod
    public void remove(PluginCall call) {
        if (prefs().edit().remove(call.getString("key", "")).commit()) call.resolve(); else call.reject("消せません");
    }
}
