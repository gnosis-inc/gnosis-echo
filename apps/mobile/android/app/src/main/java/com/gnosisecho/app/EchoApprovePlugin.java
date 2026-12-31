package com.gnosisecho.app;

import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;

/**
 * CI の承認の署名（#1440）。鍵は Android Keystore の中で作り、取り出せない。使うたびに指紋・顔を求める（端末の暗証番号では使えない）。
 * 指紋・顔の登録が変わると鍵が使えなくなるので作り直し、PC の echo で人が認め直すまで承認できない。
 */
@CapacitorPlugin(name = "EchoApprove")
public class EchoApprovePlugin extends Plugin {
    private static final String ALIAS = "echo.approve";
    private static final int STRONG = BiometricManager.Authenticators.BIOMETRIC_STRONG;

    private boolean available() {
        return BiometricManager.from(getContext()).canAuthenticate(STRONG) == BiometricManager.BIOMETRIC_SUCCESS;
    }

    /** 公開鍵（非圧縮 65 バイト、base64url）。まだ無い・登録が変わったなら作る */
    @PluginMethod
    public void key(PluginCall call) {
        if (!available()) {
            call.reject("生体認証を使えません", "UNAVAILABLE");
            return;
        }
        try {
            KeyStore store = store();
            if (!store.containsAlias(ALIAS) || !usable(store)) create();
            ECPublicKey pub = (ECPublicKey) store().getCertificate(ALIAS).getPublicKey();
            byte[] raw = new byte[65];
            raw[0] = 4;
            put(pub.getW().getAffineX(), raw, 1);
            put(pub.getW().getAffineY(), raw, 33);
            JSObject result = new JSObject();
            result.put("pub", base64url(raw));
            call.resolve(result);
        } catch (Exception e) {
            call.reject("承認の鍵を作れません", "UNAVAILABLE", e);
        }
    }

    /** text に署名する（ECDSA P-256・SHA-256、DER の base64url） */
    @PluginMethod
    public void sign(PluginCall call) {
        String text = call.getString("text");
        if (text == null || text.isEmpty()) {
            call.reject("text が要ります");
            return;
        }
        if (!available()) {
            call.reject("生体認証を使えません", "UNAVAILABLE");
            return;
        }
        Signature signature;
        try {
            KeyStore store = store();
            if (!store.containsAlias(ALIAS)) throw new KeyPermanentlyInvalidatedException();
            signature = Signature.getInstance("SHA256withECDSA");
            signature.initSign((PrivateKey) store.getKey(ALIAS, null));
        } catch (KeyPermanentlyInvalidatedException e) {
            call.reject("登録が変わりました", "CHANGED", e);
            return;
        } catch (Exception e) {
            call.reject("署名できません", "FAILED", e);
            return;
        }
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
            .setTitle(call.getString("title", "CI を承認"))
            .setNegativeButtonText("やめる")
            .setAllowedAuthenticators(STRONG)
            .build();
        getActivity().runOnUiThread(() -> new BiometricPrompt(getActivity(), ContextCompat.getMainExecutor(getContext()), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                try {
                    Signature signer = result.getCryptoObject().getSignature();
                    signer.update(text.getBytes(StandardCharsets.UTF_8));
                    JSObject value = new JSObject();
                    value.put("sig", base64url(signer.sign()));
                    call.resolve(value);
                } catch (Exception e) {
                    call.reject("署名できません", "FAILED", e);
                }
            }

            @Override
            public void onAuthenticationError(int code, @NonNull CharSequence message) {
                boolean cancelled = code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_CANCELED;
                call.reject(message.toString(), cancelled ? "CANCELLED" : "FAILED");
            }
        }).authenticate(info, new BiometricPrompt.CryptoObject(signature)));
    }

    private static KeyStore store() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }

    private static boolean usable(KeyStore store) throws Exception {
        try {
            Signature.getInstance("SHA256withECDSA").initSign((PrivateKey) store.getKey(ALIAS, null));
            return true;
        } catch (KeyPermanentlyInvalidatedException e) {
            store.deleteEntry(ALIAS);
            return false;
        }
    }

    private static void create() throws Exception {
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true);
        // 毎回の生体認証だけ（Android 10 までは、時間を決めなければこの形になる）
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
        generator.initialize(spec.build());
        generator.generateKeyPair();
    }

    private static void put(BigInteger value, byte[] out, int at) {
        byte[] bytes = value.toByteArray();
        int skip = Math.max(0, bytes.length - 32);
        System.arraycopy(bytes, skip, out, at + 32 - (bytes.length - skip), bytes.length - skip);
    }

    private static String base64url(byte[] data) {
        return Base64.encodeToString(data, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }
}
