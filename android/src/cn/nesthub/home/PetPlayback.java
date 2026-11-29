package cn.nesthub.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Color;
import android.net.Uri;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.MediaController;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.VideoView;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Executor;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

final class PetPlayback {
    private static final Pattern PATH=Pattern.compile("petkit-media/(\\d{1,16})/(\\d{4}-\\d{2}-\\d{2})/(clip-\\d{10}|original|review)");
    private static final Pattern TICKET=Pattern.compile("[a-f0-9]{64}\\.(\\d{13})\\.[a-f0-9]{64}");
    private static final String FAILED="暂时无法播放，可切换片段或返回相册重试。";
    private final Activity activity;
    private final Executor worker;
    private final PetMedia gallery;
    private AlertDialog player;

    private static final class Clip {
        final String path,label,device,day,name,ticket;
        Clip(String path,String label,String ticket){
            Matcher asset=PATH.matcher(path);
            if(!asset.matches())throw new IllegalArgumentException();
            this.path=path;
            this.ticket=ticket;
            device=asset.group(1);day=asset.group(2);name=asset.group(3);
            this.label=label.isEmpty()?(name.startsWith("clip-")?"事件片段":"每日回顾"):label;
        }
    }

    PetPlayback(Activity activity,Executor worker,PetMedia gallery){
        this.activity=activity;this.worker=worker;this.gallery=gallery;
    }

    void play(String path){
        if(path==null)return;
        try{open(Collections.singletonList(new Clip(path,"","")),0);}catch(IllegalArgumentException ignored){}
    }

    void playlist(String raw,int index){
        if(raw==null||raw.length()>512000)return;
        try{
            JSONArray inputs=new JSONArray(raw);
            if(index<0||index>=inputs.length())return;
            List<Clip> clips=new ArrayList<>();
            for(int i=0;i<inputs.length();i++){
                JSONObject input=inputs.getJSONObject(i);
                String label=input.optString("label");
                if(label.length()>80)return;
                clips.add(new Clip(input.getString("path"),label,input.optString("ticket")));
            }
            Clip first=clips.get(0);
            for(Clip clip:clips)if(!first.device.equals(clip.device)||!first.day.equals(clip.day))return;
            open(clips,index);
        }catch(Exception ignored){}
    }

    private void open(List<Clip> clips,int first){
        JSONObject auth=Local.auth(activity);
        close();
        LinearLayout content=new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        FrameLayout frame=new FrameLayout(activity);
        frame.setBackgroundColor(Color.BLACK);
        int height=activity.getResources().getDisplayMetrics().heightPixels/2;
        content.addView(frame,new LinearLayout.LayoutParams(-1,height));
        VideoView video=new VideoView(activity);
        frame.addView(video,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
        ProgressBar loading=new ProgressBar(activity);
        frame.addView(loading,new FrameLayout.LayoutParams(-2,-2,Gravity.CENTER));
        MediaController controls=new MediaController(activity);
        video.setMediaController(controls);
        TextView status=new TextView(activity);
        status.setGravity(Gravity.CENTER);
        content.addView(status,new LinearLayout.LayoutParams(-1,-2));
        LinearLayout actions=new LinearLayout(activity);
        content.addView(actions,new LinearLayout.LayoutParams(-1,-2));
        Button newer=action(actions,"较新片段"),older=action(actions,"较旧片段"),save=action(actions,"保存到相册");
        boolean multiple=clips.size()>1;
        newer.setVisibility(multiple?View.VISIBLE:View.GONE);
        older.setVisibility(multiple?View.VISIBLE:View.GONE);
        AlertDialog dialog=new AlertDialog.Builder(activity).setTitle(clips.get(first).label)
            .setView(content).setNegativeButton("关闭",null).create();
        dialog.setOnDismissListener(ignored->{controls.hide();video.stopPlayback();if(player==dialog)player=null;});
        video.setOnPreparedListener(media->{loading.setVisibility(View.GONE);status.setText(multiple?"左右滑动切换片段":"");video.start();});
        video.setOnErrorListener((media,what,extra)->{loading.setVisibility(View.GONE);status.setText(FAILED);return true;});
        player=dialog;
        dialog.show();
        int[] index={first},generation={0};
        java.util.function.IntConsumer show=next->{
            if(next<0||next>=clips.size()||!dialog.isShowing())return;
            index[0]=next;
            int request=++generation[0];
            Clip clip=clips.get(next);
            controls.hide();video.stopPlayback();loading.setVisibility(View.VISIBLE);status.setText("正在加载视频…");
            dialog.setTitle(clip.label+(multiple?" · "+(next+1)+" / "+clips.size():""));
            newer.setEnabled(next>0);older.setEnabled(next+1<clips.size());
            prepare(clip,auth,dialog,video,loading,status,()->request==generation[0]);
        };
        newer.setOnClickListener(v->show.accept(index[0]-1));
        older.setOnClickListener(v->show.accept(index[0]+1));
        save.setOnClickListener(v->{Clip clip=clips.get(index[0]);gallery.saveToGallery(clip.path+"/download",clip.name+"-"+clip.day+".mp4");});
        float threshold=50*activity.getResources().getDisplayMetrics().density;
        float[] origin=new float[2];
        video.setOnClickListener(v->{
            if(video.isPlaying()||video.canPause()){
                if(controls.isShowing())controls.hide();else controls.show();
            }
        });
        video.setOnTouchListener((view,event)->{
            if(event.getActionMasked()==MotionEvent.ACTION_DOWN){
                origin[0]=event.getX();origin[1]=event.getY();
            }else if(event.getActionMasked()==MotionEvent.ACTION_UP){
                float dx=event.getX()-origin[0],dy=event.getY()-origin[1];
                if(Math.abs(dx)>=threshold&&Math.abs(dx)>Math.abs(dy)*1.5)show.accept(index[0]+(dx<0?1:-1));
                else if(Math.abs(dx)<threshold/3&&Math.abs(dy)<threshold/3)view.performClick();
            }
            return true;
        });
        show.accept(first);
    }

    private Button action(LinearLayout parent,String label){
        Button button=new Button(activity);
        button.setText(label);button.setAllCaps(false);
        parent.addView(button,new LinearLayout.LayoutParams(0,-2,1));
        return button;
    }

    private void prepare(Clip clip,JSONObject auth,AlertDialog dialog,VideoView video,ProgressBar loading,TextView status,
                         java.util.function.BooleanSupplier selected){
        worker.execute(()->{
            try{
                String server=Net.address(auth.getString("server")),token=auth.getString("token");
                String ticket=clip.ticket;
                Matcher prefetched=TICKET.matcher(ticket);
                if(!prefetched.matches()||Long.parseLong(prefetched.group(1))<=System.currentTimeMillis()+10000){
                    JSONObject payload=new JSONObject().put("device",Long.parseLong(clip.device)).put("day",clip.day).put("name",clip.name);
                    Net.Reply reply=Net.call(server,token,"petkit-ticket","POST",payload);
                    if(reply.status!=200)throw new IllegalStateException();
                    ticket=new JSONObject(reply.text).getString("ticket");
                }
                Uri source=Uri.parse(server+"/api/"+clip.path).buildUpon().appendQueryParameter("ticket",ticket).build();
                activity.runOnUiThread(()->{
                    if(dialog.isShowing()&&selected.getAsBoolean()&&token.equals(Local.auth(activity).optString("token")))
                        video.setVideoURI(source,Collections.singletonMap("android-allow-cross-domain-redirect","0"));
                });
            }catch(Exception e){activity.runOnUiThread(()->{
                if(dialog.isShowing()&&selected.getAsBoolean()){loading.setVisibility(View.GONE);status.setText(FAILED);}
            });}
        });
    }

    void close(){if(player!=null)player.dismiss();}
}
