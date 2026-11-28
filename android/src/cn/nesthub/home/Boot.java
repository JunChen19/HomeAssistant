package cn.nesthub.home;
import android.content.*;
public class Boot extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent intent){
        if(Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())&&Local.prefs(c).getBoolean("enabled",false)){
            c.startForegroundService(new Intent(c,Listener.class));
        }
    }
}