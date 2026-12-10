package com.jujatech.chatapp;

import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;

/**
 * Fingerprint confirmation for money actions (Changa spec 5.2, BIO-01..07).
 *
 * The phone's own fingerprint prompt (BiometricPrompt) unlocks a key that lives only in the
 * phone's keystore and can't be used without a fingerprint. ChatApp gets the public half; a
 * money action is confirmed by signing the server's one-time challenge with the private half.
 * The fingerprint itself never leaves the phone (PRV-09).
 *
 * The key is invalidated when a new fingerprint is added to the phone, so fingerprint
 * confirmation turns off until the person turns it on again with their PIN (BIO-06, AT-29).
 */
@CapacitorPlugin(name = "Biometric")
public class BiometricPlugin extends Plugin {
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final int STRONG = BiometricManager.Authenticators.BIOMETRIC_STRONG;

    /** { available, reason }: is there a sensor with a fingerprint enrolled? (BIO-02) */
    @PluginMethod
    public void status(PluginCall call) {
        int r = BiometricManager.from(getContext()).canAuthenticate(STRONG);
        JSObject out = new JSObject();
        out.put("available", r == BiometricManager.BIOMETRIC_SUCCESS);
        out.put("reason", r == BiometricManager.BIOMETRIC_SUCCESS ? "ok"
                : r == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ? "none_enrolled"
                : r == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE ? "no_hardware"
                : "unavailable");
        call.resolve(out);
    }

    /** Makes a new fingerprint-locked key; returns its public key (X.509, base64). */
    @PluginMethod
    public void createKey(PluginCall call) {
        String alias = call.getString("alias");
        if (alias == null) {
            call.reject("alias required");
            return;
        }
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(alias)) ks.deleteEntry(alias);
            KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setUserAuthenticationRequired(true)
                    .setInvalidatedByBiometricEnrollment(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
            }
            KeyPairGenerator gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE);
            gen.initialize(spec.build());
            PublicKey pub = gen.generateKeyPair().getPublic();
            JSObject out = new JSObject();
            out.put("publicKey", Base64.encodeToString(pub.getEncoded(), Base64.NO_WRAP));
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Couldn't set up fingerprint: " + e.getMessage(), "create_failed");
        }
    }

    @PluginMethod
    public void deleteKey(PluginCall call) {
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            String alias = call.getString("alias");
            if (alias != null && ks.containsAlias(alias)) ks.deleteEntry(alias);
        } catch (Exception ignored) {
            // nothing to delete
        }
        call.resolve();
    }

    /**
     * Shows the fingerprint prompt and signs `payload` with the key. Rejects with code
     * "invalidated" (a fingerprint was added: turn it on again with the PIN), "cancelled",
     * "lockout" (too many tries: use the PIN) or "failed".
     */
    @PluginMethod
    public void sign(PluginCall call) {
        String alias = call.getString("alias");
        String payload = call.getString("payload");
        if (alias == null || payload == null) {
            call.reject("alias and payload required");
            return;
        }
        final Signature signature;
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            PrivateKey key = (PrivateKey) ks.getKey(alias, null);
            if (key == null) {
                call.reject("Fingerprint isn't set up on this phone", "no_key");
                return;
            }
            signature = Signature.getInstance("SHA256withECDSA");
            signature.initSign(key);
        } catch (KeyPermanentlyInvalidatedException e) {
            call.reject("A fingerprint was added or removed on this phone. Turn fingerprint on again with your PIN.", "invalidated");
            return;
        } catch (Exception e) {
            call.reject("Fingerprint isn't available: " + e.getMessage(), "failed");
            return;
        }

        FragmentActivity activity = getActivity();
        activity.runOnUiThread(() -> {
            BiometricPrompt prompt = new BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                    try {
                        Signature s = result.getCryptoObject().getSignature();
                        s.update(payload.getBytes(StandardCharsets.UTF_8));
                        JSObject out = new JSObject();
                        out.put("signature", Base64.encodeToString(s.sign(), Base64.NO_WRAP));
                        call.resolve(out);
                    } catch (Exception e) {
                        call.reject("Couldn't confirm with fingerprint: " + e.getMessage(), "failed");
                    }
                }

                @Override
                public void onAuthenticationError(int code, @NonNull CharSequence msg) {
                    boolean cancelled = code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_CANCELED;
                    boolean lockout = code == BiometricPrompt.ERROR_LOCKOUT || code == BiometricPrompt.ERROR_LOCKOUT_PERMANENT;
                    call.reject(msg.toString(), cancelled ? "cancelled" : lockout ? "lockout" : "failed");
                }
            });
            BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(call.getString("title", "Confirm with fingerprint"))
                    .setSubtitle(call.getString("subtitle", ""))
                    .setNegativeButtonText("Use PIN")
                    .setAllowedAuthenticators(STRONG)
                    .build();
            prompt.authenticate(info, new BiometricPrompt.CryptoObject(signature));
        });
    }
}
