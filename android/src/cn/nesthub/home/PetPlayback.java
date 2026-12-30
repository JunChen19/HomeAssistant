package cn.nesthub.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.Context;
import android.content.res.Configuration;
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
import android.widget.ScrollView;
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
    private static final Pattern PATH=Pattern.compile("petkit-media/(\\d{1,16})/(\\d{4}-\\d{2}-\\d{2})/(clip-\\d{10}|original)");
    private static final Pattern TICKET=Pattern.compile("[a-f0-9]{64}\\.(\\d{13})\\.[a-f0-9]{64}");
    private static final String FAILED="暂时无法播放，可切换片段或返回相册重试。";
    private final Activity activity;
    private final Executor worker;
    private final PetMedia gallery;
    private Dialog player;

    // Keep the video surface attached while the same dialog rotates.
    private static final class PlaybackLayout extends LinearLayout {
        final FrameLayout frame;
        private final ScrollView panel;
        private final LinearLayout actions;

        PlaybackLayout(Context context,TextView status,LinearLayout actions){
            super(context);
            this.actions=actions;
            frame=new FrameLayout(context);
            frame.setBackgroundColor(Color.BLACK);
            addView(frame);
            LinearLayout buttons=new LinearLayout(context);
            buttons.setOrientation(VERTICAL);
            buttons.addView(status,new LayoutParams(-1,-2));
            buttons.addView(actions,new LayoutParams(-1,-2));
            panel=new ScrollView(context);
            panel.addView(buttons);
            addView(panel);
            arrange(getResources().getConfiguration());
        }

        @Override protected void onConfigurationChanged(Configuration config){
            super.onConfigurationChanged(config);
            arrange(config);
        }

        private void arrange(Configuration config){
            boolean wide=config.orientation==Configuration.ORIENTATION_LANDSCAPE&&config.screenHeightDp<=500;
            setOrientation(wide?HORIZONTAL:VERTICAL);
            setGravity(Gravity.CENTER_VERTICAL);
            int panelWidth=Math.round(124*getResources().getDisplayMetrics().density);
            panel.setLayoutParams(new LayoutParams(wide?panelWidth:-1,-2));
            actions.setOrientation(wide?VERTICAL:HORIZONTAL);
            for(int i=0;i<actions.getChildCount();i++){
                actions.getChildAt(i).setLayoutParams(wide?new LayoutParams(-1,-2):new LayoutParams(0,-2,1));
            }
            int videoHeight=getResources().getDisplayMetrics().heightPixels/2;
            frame.setLayoutParams(wide?new LayoutParams(0,-1,1):new LayoutParams(-1,videoHeight));
        }

        @Override protected void onMeasure(int width,int height){
            // Fill the space the dialog leaves between its title and Close button.
            if(getOrientation()==HORIZONTAL&&MeasureSpec.getMode(height)==MeasureSpec.AT_MOST){
                height=MeasureSpec.makeMeasureSpec(MeasureSpec.getSize(height),MeasureSpec.EXACTLY);
            }
            super.onMeasure(width,height);
        }
    }

    private static final class Clip {
        final String path,label,device,day,name,ticket;
        Clip(String path,String label,String ticket){
            Matcher asset=PATH.matcher(path);
            if(!asset.matches())throw new IllegalArgumentException();
            this.path=path;
            this.ticket=ticket;
            device=asset.group(1);day=asset.group(2);name=asset.group(3);
            this.label=label.isEmpty()?(name.equals("original")?"小佩每日精彩":"事件片段"):label;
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
        Clip initial=clips.get(first);
        if(clips.size()==1&&initial.name.equals("original")){
            PetHighlightPlayer highlight=new PetHighlightPlayer(activity,initial.day,()->save(initial));
            player=highlight;
            highlight.setOnDismissListener(ignored->{
                highlight.release();
                if(player==highlight)player=null;
            });
            highlight.show();
            prepare(initial,auth,highlight.video,()->player==highlight&&highlight.isShowing(),highlight::failed);
            return;
        }
        AlertDialog.Builder builder=AppTheme.dialog(activity);
        Context context=builder.getContext();
        TextView status=new TextView(context);
        status.setGravity(Gravity.CENTER);
        LinearLayout actions=new LinearLayout(context);
        Button newer=action(actions,"较新片段"),older=action(actions,"较旧片段"),save=action(actions,"保存到相册");
        PlaybackLayout content=new PlaybackLayout(context,status,actions);
        VideoView video=new VideoView(activity);
        content.frame.addView(video,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
        ProgressBar loading=new ProgressBar(context);
        content.frame.addView(loading,new FrameLayout.LayoutParams(-2,-2,Gravity.CENTER));
        MediaController controls=new MediaController(activity);
        video.setMediaController(controls);
        boolean multiple=clips.size()>1;
        newer.setVisibility(multiple?View.VISIBLE:View.GONE);
        older.setVisibility(multiple?View.VISIBLE:View.GONE);
        AlertDialog dialog=builder.setTitle(clips.get(first).label)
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
            prepare(clip,auth,video,()->dialog.isShowing()&&request==generation[0],
                ()->{loading.setVisibility(View.GONE);status.setText(FAILED);});
        };
        newer.setOnClickListener(v->show.accept(index[0]-1));
        older.setOnClickListener(v->show.accept(index[0]+1));
        save.setOnClickListener(v->save(clips.get(index[0])));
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
        Button button=new Button(parent.getContext());
        button.setText(label);button.setAllCaps(false);
        parent.addView(button);
        return button;
    }

    private void save(Clip clip){
        gallery.saveToGallery(clip.path+"/download",clip.name+"-"+clip.day+".mp4");
    }

    private void prepare(Clip clip,JSONObject auth,VideoView video,java.util.function.BooleanSupplier selected,Runnable failed){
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
                    if(selected.getAsBoolean()&&token.equals(Local.auth(activity).optString("token")))
                        video.setVideoURI(source,Collections.singletonMap("android-allow-cross-domain-redirect","0"));
                });
            }catch(Exception e){activity.runOnUiThread(()->{
                if(selected.getAsBoolean())failed.run();
            });}
        });
    }

    void close(){if(player!=null)player.dismiss();}
}
