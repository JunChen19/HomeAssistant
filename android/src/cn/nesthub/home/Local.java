package cn.nesthub.home;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

final class Local {
    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("nest", Context.MODE_PRIVATE); }
    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias("session")) return (SecretKey) store.getKey("session", null);
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder("session", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return g.generateKey();
    }
    static synchronized void save(Context c, JSONObject auth) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        String secret = Base64.encodeToString(cipher.doFinal(auth.toString().getBytes("UTF-8")),Base64.NO_WRAP);
        if (!prefs(c).edit().putString("iv",Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP))
                .putString("auth",secret).putString("address",auth.getString("server"))
                .putLong("cursor",auth.getLong("cursor")).putBoolean("enabled",false).commit()) throw new Exception("无法保存登录会话。");
    }
    static synchronized JSONObject auth(Context c) {
        SharedPreferences p=prefs(c);
        if (!p.contains("auth")) return new JSONObject();
        try {
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(p.getString("iv",""),Base64.NO_WRAP)));
            return new JSONObject(new String(cipher.doFinal(Base64.decode(p.getString("auth",""),Base64.NO_WRAP)),"UTF-8"));
        } catch(Exception e) { return new JSONObject(); }
    }
    static synchronized void clear(Context c) {
        String url=prefs(c).getString("address","");
        prefs(c).edit().clear().putString("address",url).commit();
    }
}