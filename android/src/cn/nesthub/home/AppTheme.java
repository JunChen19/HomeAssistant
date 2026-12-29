package cn.nesthub.home;

import android.app.AlertDialog;
import android.content.Context;
import android.content.SharedPreferences;

enum AppTheme {
    DAY("day", 0xfff4f7f4),
    NIGHT("night", 0xff152823);

    final String value;
    final int background;

    AppTheme(String value, int background) {
        this.value = value;
        this.background = background;
    }

    private static SharedPreferences prefs(Context context) {
        // Appearance belongs to this installation and survives signing out.
        return context.getSharedPreferences("nest-appearance", Context.MODE_PRIVATE);
    }

    static AppTheme current(Context context) {
        return NIGHT.value.equals(prefs(context).getString("theme", DAY.value)) ? NIGHT : DAY;
    }

    static boolean save(Context context, String value) {
        if (!DAY.value.equals(value) && !NIGHT.value.equals(value)) return false;
        prefs(context).edit().putString("theme", value).apply();
        return true;
    }

    static AlertDialog.Builder dialog(Context context) {
        return new AlertDialog.Builder(context, current(context) == NIGHT
                ? android.R.style.Theme_Material_Dialog_Alert : android.R.style.Theme_Material_Light_Dialog_Alert);
    }
}
