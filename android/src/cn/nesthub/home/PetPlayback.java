package cn.nesthub.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Color;
import android.net.Uri;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.MediaController;
import android.widget.ProgressBar;
import android.widget.Toast;
import android.widget.VideoView;
import java.util.Collections;
import java.util.concurrent.Executor;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

final class PetPlayback {
    private static final Pattern PATH=Pattern.compile("petkit-media/(\\d{1,16})/(\\d{4}-\\d{2}-\\d{2})/(clip-\\d{10}|original|review)");
    private final Activity activity;
    private final Executor worker;
    private AlertDialog player;

    PetPlayback(Activity activity,Executor worker){this.activity=activity;this.worker=worker;}

    void play(String path){
        if(path==null)return;
        Matcher asset=PATH.matcher(path);
        if(!asset.matches())return;
        JSONObject auth=Local.auth(activity);
        close();
        FrameLayout frame=new FrameLayout(activity);
        frame.setBackgroundColor(Color.BLACK);
        int height=activity.getResources().getDisplayMetrics().heightPixels/2;
        VideoView video=new VideoView(activity);
        frame.addView(video,new FrameLayout.LayoutParams(-1,height,Gravity.CENTER));
        ProgressBar loading=new ProgressBar(activity);
        frame.addView(loading,new FrameLayout.LayoutParams(-2,-2,Gravity.CENTER));
        MediaController controls=new MediaController(activity);
        video.setMediaController(controls);

        AlertDialog dialog=new AlertDialog.Builder(activity)
            .setTitle(asset.group(3).startsWith("clip-")?"事件片段":"每日回顾")
            .setView(frame).setNegativeButton("关闭",null).create();
        dialog.setOnDismissListener(ignored->{
            controls.hide();video.stopPlayback();
            if(player==dialog)player=null;
        });
        video.setOnPreparedListener(media->{
            frame.removeView(loading);
            video.start();
        });
        video.setOnErrorListener((media,what,extra)->{
            if(dialog.isShowing()){dialog.dismiss();failed();}
            return true;
        });
        player=dialog;
        dialog.show();
        worker.execute(()->{
            try{
                String server=Net.address(auth.getString("server"));
                String token=auth.getString("token");
                JSONObject payload=new JSONObject().put("device",Long.parseLong(asset.group(1)))
                    .put("day",asset.group(2)).put("name",asset.group(3));
                Net.Reply reply=Net.call(server,token,"petkit-ticket","POST",payload);
                if(reply.status!=200)throw new IllegalStateException();
                String ticket=new JSONObject(reply.text).getString("ticket");
                Uri source=Uri.parse(server+"/api/"+path).buildUpon().appendQueryParameter("ticket",ticket).build();
                activity.runOnUiThread(()->{
                    if(dialog.isShowing()&&token.equals(Local.auth(activity).optString("token")))
                        video.setVideoURI(source,Collections.singletonMap("android-allow-cross-domain-redirect","0"));
                });
            }catch(Exception e){activity.runOnUiThread(()->{if(dialog.isShowing()){dialog.dismiss();failed();}});}
        });
    }

    void close(){if(player!=null)player.dismiss();}

    private void failed(){Toast.makeText(activity,"视频暂时无法播放，请刷新相册后重试。",Toast.LENGTH_LONG).show();}
}
