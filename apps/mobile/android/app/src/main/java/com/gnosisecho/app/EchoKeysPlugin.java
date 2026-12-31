package com.gnosisecho.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.security.KeyStore;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * この端末だけの鍵（32 バイト）を返す（#1439 の N2）。保管庫の中身の鍵をこれで包み、合言葉なしで開く。
 * 鍵そのものは Android Keystore の取り出せない AES 鍵で暗号化して、アプリの設定（バックアップしない）に置く。
 * アプリを消す・端末を初期化すると戻らない（ほかの認証アプリと同じ）。
 */
@CapacitorPlugin(name = "EchoKeys")
public class EchoKeysPlugin extends Plugin {
    private static final String ALIAS = "echo.vault.device";
    private static final String PREFS = "echo.vault";
    private static final String ENTRY = "device";

    @PluginMethod
    public void key(PluginCall call) {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String saved = prefs.getString(ENTRY, null);
            byte[] raw;
            if (saved == null) {
                raw = new byte[32];
                new SecureRandom().nextBytes(raw);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, wrapKey());
                byte[] body = cipher.doFinal(raw);
                String text = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "." + Base64.encodeToString(body, Base64.NO_WRAP);
                if (!prefs.edit().putString(ENTRY, text).commit()) throw new IllegalStateException("保存できません");
            } else {
                String[] parts = saved.split("\\.");
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, wrapKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
                raw = cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP));
            }
            JSObject result = new JSObject();
            result.put("key", Base64.encodeToString(raw, Base64.NO_WRAP));
            call.resolve(result);
        } catch (Exception e) {
            call.reject("端末の鍵を読めません", e);
        }
    }

    private SecretKey wrapKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return ((KeyStore.SecretKeyEntry) store.getEntry(ALIAS, null)).getSecretKey();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return generator.generateKey();
    }
}
