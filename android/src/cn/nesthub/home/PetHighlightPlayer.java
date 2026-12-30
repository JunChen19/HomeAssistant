package cn.nesthub.home;

import android.app.Activity;
import android.app.Dialog;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.media.MediaPlayer;
import android.text.format.DateUtils;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.LinearLayout.LayoutParams;
import android.widget.ProgressBar;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.VideoView;

/** Persistent controls for a single archived Petkit highlight. */
final class PetHighlightPlayer extends Dialog implements SeekBar.OnSeekBarChangeListener {
    final VideoView video;
    private final ProgressBar loading;
    private final TextView message,elapsed,total;
    private final ImageButton play;
    private final SeekBar timeline;
    private final boolean night;
    private final int accent;
    private final Runnable tick=this::updatePosition;
    private MediaPlayer media;
    private float ratio=16f/9;
    private int displayedSecond;
    // Keep the user's choice while the decoder is buffering or paused for a drag.
    private boolean dragging,playWhenReady,finished;

    PetHighlightPlayer(Activity activity,String day,Runnable save){
        super(activity,AppTheme.current(activity)==AppTheme.NIGHT
            ?android.R.style.Theme_Material_Dialog_NoActionBar:android.R.style.Theme_Material_Light_Dialog_NoActionBar);
        Context context=getContext();
        night=AppTheme.current(activity)==AppTheme.NIGHT;
        accent=night?0xff8ad6b5:0xff226b52;
        int muted=night?0xffb0c9bd:0xff50685a;
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));

        FrameLayout stage=new FrameLayout(context);
        stage.setBackgroundColor(Color.BLACK);
        video=new VideoView(context);
        stage.addView(video,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
        loading=new ProgressBar(context);
        stage.addView(loading,new FrameLayout.LayoutParams(-2,-2,Gravity.CENTER));
        message=text("正在加载视频…",14,Color.WHITE);
        message.setGravity(Gravity.CENTER);
        message.setPadding(dp(16),dp(8),dp(16),dp(8));
        message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        stage.addView(message,new FrameLayout.LayoutParams(-1,-2,Gravity.BOTTOM));

        // Keep the surface attached on rotation. Only the video gives up height on short screens.
        LinearLayout card=new LinearLayout(context){
            @Override protected void onMeasure(int width,int height){
                int w=Math.min(dp(620),MeasureSpec.getSize(width)-dp(28));
                int h=MeasureSpec.getSize(height)-dp(16);
                int videoHeight=h-dp(46+48+48+12); // Header, timeline, actions and bottom inset.
                w=Math.min(w,Math.max(dp(320),Math.round(videoHeight*ratio)));
                stage.getLayoutParams().height=Math.round(w/ratio);
                super.onMeasure(MeasureSpec.makeMeasureSpec(w,MeasureSpec.EXACTLY),
                        MeasureSpec.makeMeasureSpec(h,MeasureSpec.AT_MOST));
            }
        };
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(rounded(night?0xff21332f:Color.WHITE,18));
        LinearLayout header=row();
        TextView title=text("小佩每日精彩",17,night?0xffe3f2ea:0xff17372c);
        title.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        header.addView(title,new LayoutParams(0,-2,1));
        header.addView(text(day,13,muted));
        header.setMinimumHeight(dp(46));
        card.addView(header);
        card.addView(stage,new LayoutParams(-1,0,1));

        LinearLayout controls=row();
        controls.setPadding(dp(4),0,dp(16),0);
        play=new ImageButton(context,null,android.R.attr.borderlessButtonStyle);
        play.setImageTintList(ColorStateList.valueOf(accent));
        play.setOnClickListener(v->toggle());
        controls.addView(play,new LayoutParams(dp(48),dp(48)));
        elapsed=text("00:00",13,muted);
        total=text("--:--",13,muted);
        controls.addView(elapsed);
        timeline=new SeekBar(context);
        timeline.setContentDescription("播放进度");
        timeline.setThumbTintList(ColorStateList.valueOf(accent));
        timeline.setProgressTintList(ColorStateList.valueOf(accent));
        timeline.setProgressBackgroundTintList(ColorStateList.valueOf(night?0xff96c2ad:0xff477d67));
        timeline.setOnSeekBarChangeListener(this);
        controls.addView(timeline,new LayoutParams(0,dp(48),1));
        controls.addView(total);
        card.addView(controls);

        LinearLayout actions=row();
        actions.setPadding(dp(16),0,dp(16),dp(12));
        LayoutParams primary=new LayoutParams(0,-2,1.4f);
        primary.setMarginEnd(dp(12));
        actions.addView(button("保存到相册",true,save),primary);
        actions.addView(button("关闭",false,this::dismiss),new LayoutParams(0,-2,1));
        card.addView(actions);
        FrameLayout center=new FrameLayout(context);
        center.setOnClickListener(v->cancel());
        card.setClickable(true);
        center.addView(card,new FrameLayout.LayoutParams(-2,-2,Gravity.CENTER));
        setContentView(center);
        getWindow().setLayout(LayoutParams.MATCH_PARENT,LayoutParams.MATCH_PARENT);

        enableControls(false);
        showPlaying(false);
        video.setOnClickListener(v->toggle());
        video.setOnPreparedListener(this::ready);
        video.setOnCompletionListener(mp->{
            if(media!=mp)return;
            finished=true;
            video.removeCallbacks(tick);
            if(!dragging&&timeline.isEnabled())timeline.setProgress(timeline.getMax());
            showPlaying(false);
        });
        video.setOnErrorListener((mp,what,extra)->{failed();return true;});
    }

    private void ready(MediaPlayer mp){
        media=mp;
        if(mp.getVideoWidth()>0&&mp.getVideoHeight()>0){
            ratio=(float)mp.getVideoWidth()/mp.getVideoHeight();
            video.requestLayout();
        }
        loading.setVisibility(View.GONE);
        message.setVisibility(View.GONE);
        enableControls(true);
        start();
    }

    private void enableControls(boolean ready){
        int duration=ready?video.getDuration():0;
        video.setEnabled(ready);
        play.setEnabled(ready);
        play.setAlpha(ready?1f:0.4f);
        timeline.setEnabled(duration>0);
        timeline.setAlpha(duration>0?1f:0.4f);
        if(duration>0){
            timeline.setMax(duration);
            total.setText(DateUtils.formatElapsedTime(duration/1000));
        }
    }

    private void start(){
        finished=false;
        video.start();
        showPlaying(true);
        updatePosition();
    }

    private void toggle(){
        if(media==null||dragging)return;
        if(playWhenReady){
            video.pause();
            video.removeCallbacks(tick);
            showPlaying(false);
        }else{
            if(finished)video.seekTo(0);
            start();
        }
    }

    private void showPlaying(boolean playing){
        playWhenReady=playing;
        play.setImageResource(playing?android.R.drawable.ic_media_pause:android.R.drawable.ic_media_play);
        String action=playing?"暂停":finished?"重新播放":"播放";
        play.setContentDescription(action);
        video.setContentDescription(action+"小佩每日精彩");
    }

    private void updatePosition(){
        video.removeCallbacks(tick);
        if(media==null||dragging||!playWhenReady)return;
        if(timeline.isEnabled())timeline.setProgress(video.getCurrentPosition());
        video.postDelayed(tick,250);
    }

    @Override public void onStartTrackingTouch(SeekBar bar){
        dragging=true;
        if(playWhenReady)video.pause();
        video.removeCallbacks(tick);
    }

    @Override public void onProgressChanged(SeekBar bar,int progress,boolean fromUser){
        if(displayedSecond!=progress/1000){
            displayedSecond=progress/1000;
            elapsed.setText(DateUtils.formatElapsedTime(displayedSecond));
        }
        // Keyboard and accessibility actions can change progress without a touch gesture.
        if(fromUser&&!dragging)seek(progress);
    }

    @Override public void onStopTrackingTouch(SeekBar bar){
        dragging=false;
        seek(bar.getProgress());
    }

    private void seek(int position){
        if(media==null)return;
        finished=false;
        media.seekTo(position,MediaPlayer.SEEK_CLOSEST);
        if(playWhenReady)video.start();
        else showPlaying(false);
        video.removeCallbacks(tick);
        if(playWhenReady)video.postDelayed(tick,250);
    }

    void failed(){
        media=null;
        video.removeCallbacks(tick);
        enableControls(false);
        showPlaying(false);
        loading.setVisibility(View.GONE);
        message.setText("暂时无法播放，请关闭后重新打开。");
        message.setVisibility(View.VISIBLE);
    }

    void release(){
        media=null;
        video.removeCallbacks(tick);
        video.stopPlayback();
    }

    private int dp(int value){return Math.round(value*getContext().getResources().getDisplayMetrics().density);}

    private LinearLayout row(){
        LinearLayout row=new LinearLayout(getContext());
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(16),0,dp(16),0);
        return row;
    }

    private TextView text(String value,int size,int color){
        TextView view=new TextView(getContext());
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private GradientDrawable rounded(int color,int radius){
        GradientDrawable shape=new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    private Button button(String label,boolean primary,Runnable action){
        Button button=new Button(getContext());
        button.setText(label);
        button.setTextSize(15);
        button.setTextColor(primary?Color.WHITE:accent);
        button.setMinHeight(dp(48));
        button.setPadding(dp(4),0,dp(4),0);
        button.setStateListAnimator(null);
        int fill=primary?(night?0xff276d58:accent):(night?0xff304b41:0xffeaf3ed);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x22000000),rounded(fill,10),null));
        button.setOnClickListener(v->action.run());
        return button;
    }
}
