package cn.nesthub.home;

import android.app.*;
import android.content.*;
import android.os.IBinder;
import org.json.*;

public class Listener extends Service {
    static final String ALERT="alerts", CONNECTION="connection";
    private volatile boolean running;
    private Thread thread;
    static void channels(Context c){
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(ALERT,"设备告警",NotificationManager.IMPORTANCE_HIGH));
        nm.createNotificationChannel(new NotificationChannel(CONNECTION,"监控连接",NotificationManager.IMPORTANCE_LOW));
    }
    static boolean permitted(Context c){
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        return nm.areNotificationsEnabled()&&nm.getNotificationChannel(ALERT).getImportance()!=NotificationManager.IMPORTANCE_NONE;
    }
    static Notification build(Context c,String channel,String title,String text,long time){
        PendingIntent open=PendingIntent.getActivity(c,0,new Intent(c,Main.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(c,channel).setSmallIcon(R.drawable.alert).setColor(0xff226b52).setContentTitle(title)
            .setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(open)
            .setShowWhen(true).setWhen(time).setOnlyAlertOnce(true).setAutoCancel(channel.equals(ALERT)).setOngoing(channel.equals(CONNECTION)).build();
    }
    static void notify(Context c,int id,String title,String text,long time){
        c.getSystemService(NotificationManager.class).notify(id,build(c,ALERT,title,text,time));
    }
    private void status(String text){
        if(!running||text.equals(Local.prefs(this).getString("status","")))return;
        Local.prefs(this).edit().putString("status",text).apply();
        getSystemService(NotificationManager.class).notify(1,build(this,CONNECTION,"栖家 · 设备监控",text,System.currentTimeMillis()));
    }
    @Override public int onStartCommand(Intent in,int flags,int id){
        channels(this);
        if(thread==null)Local.prefs(this).edit().putString("status","正在连接家庭服务器").apply();
        startForeground(1,build(this,CONNECTION,"栖家 · 设备监控",Local.prefs(this).getString("status","正在连接家庭服务器"),System.currentTimeMillis()));
        if(!Local.prefs(this).getBoolean("enabled",false)||!Local.auth(this).has("token")){stopSelf();return START_NOT_STICKY;}
        if(thread==null){running=true;thread=new Thread(this::listen,"nest-events");thread.start();}
        return START_STICKY;
    }
    private void listen(){
        int wait=2;
        while(running&&Local.prefs(this).getBoolean("enabled",false)){
            JSONObject auth=Local.auth(this);
            if(!auth.has("token"))break;
            try{
                long cursor=Local.prefs(this).getLong("cursor",0);
                Net.Reply r=Net.call(auth.getString("server"),auth.getString("token"),"updates?after="+cursor,"GET",null);
                if(!running||!auth.optString("token").equals(Local.auth(this).optString("token")))break;
                if(r.status==401){
                    Local.prefs(this).edit().putBoolean("enabled",false).apply();
                    notify(this,8,"家庭登录已过期","请打开栖家重新登录。",System.currentTimeMillis());break;
                }
                if(r.status!=200)throw new Exception();
                JSONArray events=new JSONObject(r.text).getJSONArray("events");
                if(!permitted(this)){status("系统通知已关闭，请开启设备告警");Thread.sleep(10000);continue;}
                for(int i=0;i<events.length()&&running;i++){
                    JSONObject e=events.getJSONObject(i);
                    synchronized(Local.class){
                        if(!running||!auth.optString("token").equals(Local.auth(this).optString("token")))break;
                        long n=e.getLong("id");notify(this,100+(int)(n%2000000000),e.getString("title"),e.getString("message"),e.getLong("time"));
                        Local.prefs(this).edit().putLong("cursor",n).commit();
                    }
                }
                status("已连接 · 正在接收家庭告警");wait=2;
            }catch(InterruptedException e){break;}catch(Exception e){
                status("连接中断 · 重连后补收告警");
                try{Thread.sleep(wait*1000L);}catch(InterruptedException stopped){break;}wait=Math.min(60,wait*2);
            }
        }
        if(running)stopSelf();
    }
    @Override public IBinder onBind(Intent intent){return null;}
    @Override public void onDestroy(){running=false;if(thread!=null)thread.interrupt();stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy();}
}
