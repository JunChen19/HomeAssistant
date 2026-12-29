package cn.nesthub.home;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.os.*;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.view.*;
import android.view.inputmethod.InputMethodManager;
import android.webkit.*;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import org.json.*;

public class Main extends Activity {
    private FrameLayout container;
    private WebView web;
    private AppUpdate updates;
    private UpdateGate updateGate;
    private boolean webLoaded;
    private boolean webCommitted;
    private AlertDialog webConfirmation;
    private View liveFullscreen;
    private WebChromeClient.CustomViewCallback liveFullscreenCallback;
    private int liveSystemUi;
    private Runnable pendingLoginReply;
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final SharedPreferences.OnSharedPreferenceChangeListener updateListener=(prefs,key)->{
        if(AppUpdate.REQUIRED_UPDATE.equals(key))ui.post(()->{if(!isDestroyed())updates.requiredChanged();});
    };
    private PetMedia petMedia;
    private PetPlayback petPlayback;
    private VoiceInput voice;
    private static final int EXPORT_VOICE_REVIEW = 73;
    private String pendingVoiceCsv;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private String permissionAction="";
    private void message(String value){Toast.makeText(this,value,Toast.LENGTH_LONG).show();}
    @Override public void onCreate(Bundle state){
        super.onCreate(state);Listener.channels(this);
        pendingVoiceCsv=(String)getLastNonConfigurationInstance();
        web=new WebView(this);web.setVisibility(View.GONE);
        container=new FrameLayout(this);
        container.addView(web,new FrameLayout.LayoutParams(-1,-1));
        if(Build.VERSION.SDK_INT>=35){
            getWindow().setDecorFitsSystemWindows(false);
            container.setOnApplyWindowInsetsListener((v,i)->{
                android.graphics.Insets bars=i.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
                v.setPadding(bars.left,bars.top,bars.right,bars.bottom);return WindowInsets.CONSUMED;
            });
        }
        web.getSettings().setJavaScriptEnabled(true);web.getSettings().setDomStorageEnabled(false);
        web.getSettings().setAllowFileAccess(false);web.getSettings().setAllowContentAccess(false);
        web.getSettings().setSupportMultipleWindows(false);
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.setWebChromeClient(new WebChromeClient(){
            @Override public void onShowCustomView(View view,CustomViewCallback callback){
                if(updates.blocksUse()||liveFullscreen!=null){callback.onCustomViewHidden();return;}
                liveFullscreen=view;
                liveFullscreenCallback=callback;
                View decor=getWindow().getDecorView();
                liveSystemUi=decor.getSystemUiVisibility();
                decor.setSystemUiVisibility(liveSystemUi|View.SYSTEM_UI_FLAG_FULLSCREEN|
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION|View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
                container.addView(view,new FrameLayout.LayoutParams(-1,-1));
            }
            @Override public void onHideCustomView(){hideLiveFullscreen();}
            @Override public boolean onJsConfirm(WebView view,String url,String text,JsResult result){
                if(updates.blocksUse()){result.cancel();return true;}
                AlertDialog dialog=AppTheme.dialog(Main.this).setTitle("栖家").setMessage(text)
                    .setPositiveButton(android.R.string.ok,(ignored,which)->result.confirm())
                    .setNegativeButton(android.R.string.cancel,(ignored,which)->result.cancel()).create();
                dialog.setOnCancelListener(ignored->result.cancel());
                dialog.setOnDismissListener(ignored->{if(webConfirmation==dialog)webConfirmation=null;});
                webConfirmation=dialog;
                dialog.show();
                return true;
            }
        });
        petMedia=new PetMedia(this);
        petPlayback=new PetPlayback(this,worker,petMedia);
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return true;}
            @Override public void onPageCommitVisible(WebView v,String url){
                webCommitted=true;
                if(!updates.blocksUse())web.setVisibility(View.VISIBLE);
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
                String path=r.getUrl().getPath();
                if("https".equals(r.getUrl().getScheme())&&"appassets.androidplatform.net".equals(r.getUrl().getHost())&&path!=null&&path.matches("/[a-zA-Z0-9_/.-]+")&&!path.contains("..")){
                    if(path.startsWith("/api/petkit-live/")){
                        if(updates.blocksUse())return PetLive.unavailable(426);
                        return PetLive.open(r,path.substring(5),Local.auth(Main.this));
                    }
                    if(path.startsWith("/api/petkit-media/")){
                        if(updates.blocksUse())return new WebResourceResponse("text/plain","UTF-8",null);
                        return petMedia.open(r,path.substring(5));
                    }
                    String mime=path.endsWith(".js")?"application/javascript":path.endsWith(".css")?"text/css":path.endsWith(".svg")?"image/svg+xml":path.endsWith(".jpg")?"image/jpeg":"text/html";
                    try{return new WebResourceResponse(mime,"UTF-8",getAssets().open(path.substring(1)));}catch(IOException ignored){}
                }
                return new WebResourceResponse("text/plain","UTF-8",new ByteArrayInputStream(new byte[0]));
            }
        });
        updates=new AppUpdate(this,this::renderUpdateGate,this::updateSessionExpired);
        updateGate=new UpdateGate(this,updates::action,()->{if(updates.canChangeServer())returnToLogin();});
        container.addView(updateGate,new FrameLayout.LayoutParams(-1,-1));
        voice=new VoiceInput(this,()->web.evaluateJavascript("window.nestVoiceChanged && window.nestVoiceChanged()",null));
        AppUpdate.prefs(this).registerOnSharedPreferenceChangeListener(updateListener);
        web.addJavascriptInterface(new Bridge(),"NestAndroid");
        setContentView(container);
        applyAppearance();
        if(Local.prefs(this).getBoolean("enabled",false)&&Listener.canReceive(this))
            startForegroundService(new Intent(this,Listener.class));
    }
    private void applyAppearance(){
        if(isDestroyed()||isFinishing())return;
        AppTheme theme=AppTheme.current(this);
        Window window=getWindow();
        window.setBackgroundDrawable(new ColorDrawable(theme.background));
        web.setBackgroundColor(theme.background);
        container.setBackgroundColor(theme.background);
        updateGate.applyAppearance(theme);
        if(Build.VERSION.SDK_INT<35){
            window.setStatusBarColor(theme.background);
            window.setNavigationBarColor(theme.background);
        }
        // Keep any immersive flags and restore the right icon colors on leaving live video.
        View decor=window.getDecorView();
        int flags=View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR|View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        int icons=theme==AppTheme.DAY?flags:0;
        if(liveFullscreen!=null)liveSystemUi=(liveSystemUi&~flags)|icons;
        if(Build.VERSION.SDK_INT>=30){
            int mask=WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS|WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            window.getInsetsController().setSystemBarsAppearance(theme==AppTheme.DAY?mask:0,mask);
        }else{
            decor.setSystemUiVisibility((decor.getSystemUiVisibility()&~flags)|icons);
        }
    }
    private void hideLiveFullscreen(){
        if(liveFullscreen==null)return;
        View view=liveFullscreen;
        WebChromeClient.CustomViewCallback callback=liveFullscreenCallback;
        liveFullscreen=null;
        liveFullscreenCallback=null;
        if(view.getParent() instanceof ViewGroup)((ViewGroup)view.getParent()).removeView(view);
        getWindow().getDecorView().setSystemUiVisibility(liveSystemUi);
        callback.onCustomViewHidden();
    }
    private void closePetLive(){
        hideLiveFullscreen();
        web.evaluateJavascript("typeof petkitLive !== 'undefined' && petkitLive.close()",null);
    }
    private void renderUpdateGate(){
        if(isDestroyed())return;
        boolean wasBlocked=updateGate.getVisibility()==View.VISIBLE;
        updateGate.show(updates);
        if(updates.blocksUse()){
            if(!wasBlocked){
                getSystemService(InputMethodManager.class).hideSoftInputFromWindow(web.getWindowToken(),0);
                if(webConfirmation!=null)webConfirmation.cancel();
                voice.cancel();
                petPlayback.close();
                closePetLive();
                petMedia.hideSaveProgress();
            }
            web.setVisibility(View.GONE);
            return;
        }
        if(!webLoaded){
            webLoaded=true;
            webCommitted=false;
            web.setVisibility(View.INVISIBLE);
            web.loadUrl("https://appassets.androidplatform.net/index.html");
        }else if(webCommitted){
            web.setVisibility(View.VISIBLE);
        }
        if(pendingLoginReply!=null){
            Runnable reply=pendingLoginReply;pendingLoginReply=null;reply.run();
        }else if(wasBlocked)resumeWeb();
        web.evaluateJavascript("window.nestUpdateChanged && window.nestUpdateChanged()",null);
    }
    private void resumeWeb(){
        voice.refreshVocabulary();
        web.evaluateJavascript("window.nestResume && window.nestResume()",null);
    }
    private void clearSession(){
        Local.clear(this);stopService(new Intent(this,Listener.class));
        getSystemService(NotificationManager.class).cancelAll();
    }
    private void resetSessionViews(){
        voice.cancel();voice.refreshVocabulary();pendingVoiceCsv=null;petPlayback.close();closePetLive();
        pendingLoginReply=null;updates.signedOut();
    }
    private void returnToLogin(){
        clearSession();
        webLoaded=false;
        resetSessionViews();
    }
    private void updateSessionExpired(){
        returnToLogin();
        message("家庭登录已过期，请重新登录。");
    }
    private void whenUsable(Runnable action){
        runOnUiThread(()->{
            if(!isDestroyed()&&!isFinishing()&&!updates.blocksUse())action.run();
        });
    }
    private void reply(int id,int status,String body){
        web.evaluateJavascript("window.nestReply("+id+","+status+",JSON.parse("+JSONObject.quote(body)+"))",null);
    }
    final class Bridge {
        @JavascriptInterface public String getTheme(){return AppTheme.current(Main.this).value;}
        @JavascriptInterface public void setTheme(String mode){
            if(AppTheme.save(Main.this,mode))runOnUiThread(Main.this::applyAppearance);
        }
        @JavascriptInterface public String account(){return Local.auth(Main.this).optString("name");}
        @JavascriptInterface public String address(){return Local.prefs(Main.this).getString("address","");}
        @JavascriptInterface public String updateInfo(){return updates.info();}
        @JavascriptInterface public void updateAction(){whenUsable(updates::action);}
        @JavascriptInterface public String voiceInfo(){return voice.info();}
        @JavascriptInterface public void voicePress(){whenUsable(voice::press);}
        @JavascriptInterface public void voiceRelease(){whenUsable(voice::release);}
        @JavascriptInterface public void voiceSpeak(String reply){whenUsable(()->voice.speak(reply));}
        @JavascriptInterface public void voiceCancel(){runOnUiThread(voice::cancel);}
        @JavascriptInterface public String pushStatus(){
            boolean enabled=Local.prefs(Main.this).getBoolean("enabled",false);
            if(!Listener.canReceive(Main.this))return "通知权限或通知类别未开启";
            return enabled?Local.prefs(Main.this).getString("status","正在连接家庭服务器"):"此手机尚未开启持续接收";
        }
        @JavascriptInterface public void signOut(){
            runOnUiThread(()->{
                if(!isDestroyed()){clearSession();resetSessionViews();}
            });
        }
        @JavascriptInterface public void notificationAction(String action){whenUsable(()->notifications(action));}
        @JavascriptInterface public void playPetkitMedia(String path){whenUsable(()->petPlayback.play(path));}
        @JavascriptInterface public void playPetkitPlaylist(String raw,int index){whenUsable(()->petPlayback.playlist(raw,index));}
        @JavascriptInterface public void savePetkitToGallery(String path,String name){whenUsable(()->petMedia.saveToGallery(path,name));}
        @JavascriptInterface public void openPetkitApp(){
            whenUsable(()->{
                if(!hasWindowFocus()||!Local.auth(Main.this).has("token"))return;
                final String packageName="com.petkit.android";
                try{
                    Intent launch=getPackageManager().getLaunchIntentForPackage(packageName);
                    if(launch==null||launch.getComponent()==null||!packageName.equals(launch.getComponent().getPackageName())){
                        message("未找到可打开的小佩 App。请安装或启用中国版小佩宠物。");
                        return;
                    }
                    startActivity(launch);
                }catch(ActivityNotFoundException|SecurityException error){
                    message("暂时无法打开小佩 App，请从手机桌面打开。");
                }
            });
        }
        @JavascriptInterface public void saveVoiceReviewCsv(String csv){
            whenUsable(()->{
                if(!Local.auth(Main.this).has("token") || pendingVoiceCsv!=null) return;
                if(csv==null||csv.isEmpty()||csv.length()>4*1024*1024){message("表格无法导出，请刷新后重试。");return;}
                Intent picker=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("text/csv").putExtra(Intent.EXTRA_TITLE,"栖家语音待确认功能.csv");
                pendingVoiceCsv=csv;
                try{startActivityForResult(picker,EXPORT_VOICE_REVIEW);}
                catch(ActivityNotFoundException error){pendingVoiceCsv=null;message("未找到可保存文件的应用。");}
            });
        }
        @JavascriptInterface public void viewPetkitCamera(String server,String id){
            if(!id.matches("[a-f0-9]{32}"))return;
            whenUsable(()->{
                try{
                    Uri page=Uri.parse(Net.address(server)).buildUpon().encodedPath("/config/devices/device/"+id).build();
                    startActivity(new Intent(Intent.ACTION_VIEW,page));
                }catch(Exception e){message("请在 Home Assistant 中打开喂食器直播。");}
            });
        }
        @JavascriptInterface public void openIntegration(String domain,String configured){
            if(!domain.matches("xiaomi_home|petkit|neakasa|roborock"))return;
            whenUsable(()->{
                try{
                    JSONObject auth=Local.auth(Main.this);
                    if(!auth.has("token"))return;
                    String base=configured.isEmpty()
                        ?Uri.parse(Net.address(auth.getString("server"))).buildUpon().encodedAuthority(
                            Uri.parse(auth.getString("server")).getHost()).build().toString()
                        :Net.address(configured);
                    Uri page=Uri.parse(Net.address(base)).buildUpon().encodedPath("/config/integrations/dashboard/add")
                        .appendQueryParameter("domain",domain).build();
                    startActivity(new Intent(Intent.ACTION_VIEW,page));
                }catch(Exception e){message("请在浏览器中打开 Home Assistant 添加集成。");}
            });
        }
        @JavascriptInterface public void request(int id,String path,String method,String raw){
            worker.execute(()->{
                String updateBlocked="{\"error\":\"请完成版本校验并更新后继续使用栖家。\"}";
                if(updates.blocksUse()&&!(method.equals("POST")&&path.equals("petkit-live/stop"))){
                    runOnUiThread(()->{if(!isDestroyed())reply(id,426,updateBlocked);});
                    return;
                }
                int status=503;String body="{\"error\":\"无法连接家庭服务器，请检查地址、网络和证书。\"}";boolean start=false;
                try{
                    if(!(method.equals("GET")&&path.matches("home|alert-email|voice/settings|voice/learning")||method.equals("POST")&&path.matches("login|logout|alert-email|alert-email/test|bridge|sync|control|home-layout|device-map|device-name|device-visibility|petkit-action|petkit-care|petkit-camera|petkit-live/(start|stop)|petkit-album|petkit-highlights(/sync)?|washer-history|voice/command|voice/habits/reset|voice/settings|voice/learning/remove|voice/unsupported/status")))throw new IOException();
                    JSONObject payload=new JSONObject(raw),auth=Local.auth(Main.this);
                    String server=path.equals("login")?Net.address(payload.getString("server")):auth.getString("server");
                    payload.remove("server");
                    Net.Reply r=Net.call(server,path.equals("login")?"":auth.optString("token"),path,method,payload);
                    Object parsed=new JSONTokener(r.text).nextValue();
                    if(!(parsed instanceof JSONObject||parsed instanceof JSONArray))throw new IOException();
                    body=r.text;status=r.status;
                    if(path.equals("login")&&status==200){
                        JSONObject session=new JSONObject(body);session.put("server",server);Local.save(Main.this,session);
                        body=new JSONObject().put("name",session.getString("name")).toString();start=true;
                    }
                }catch(Exception ex){status=503;}
                final String response=body;
                final int responseStatus=status;
                final boolean enable=start;
                final boolean refreshWords=status==200&&method.equals("POST")&&
                    (path.equals("device-name")||path.equals("voice/command")||path.equals("voice/settings")||path.equals("voice/learning/remove"));
                runOnUiThread(()->{
                    if(isDestroyed())return;
                    if(enable){
                        pendingLoginReply=()->{reply(id,responseStatus,response);voice.refreshVocabulary();};
                        updates.check();
                        notifications("start");
                    }else{
                        reply(id,responseStatus,response);
                        if(refreshWords&&!updates.blocksUse())voice.refreshVocabulary();
                    }
                });
            });
        }
    }
    private void notifications(String action){
        if("stop".equals(action)){
            Local.prefs(this).edit().putBoolean("enabled",false).apply();stopService(new Intent(this,Listener.class));
        }else if("start".equals(action)||"test".equals(action)){
            if(Build.VERSION.SDK_INT>=33&&checkSelfPermission("android.permission.POST_NOTIFICATIONS")!=PackageManager.PERMISSION_GRANTED){
                permissionAction=action;requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},61);return;
            }
            if(!("test".equals(action)?Listener.permitted(this):Listener.canReceive(this))){
                message("请在系统设置中允许栖家通知并开启相应类别。");return;
            }
            if("test".equals(action))Listener.notify(this,7,"栖家 · 测试通知","此消息仅验证手机显示通知。真实告警需要连接家庭服务器。",System.currentTimeMillis());
            else if(Local.auth(this).has("token")){
                Local.prefs(this).edit().putBoolean("enabled",true).apply();startForegroundService(new Intent(this,Listener.class));
            }
        }
        web.evaluateJavascript("window.nestPushChanged && window.nestPushChanged()",null);
    }
    @Override public void onRequestPermissionsResult(int code,String[] perms,int[] results){
        super.onRequestPermissionsResult(code,perms,results);
        boolean granted=results.length>0&&results[0]==PackageManager.PERMISSION_GRANTED;
        if(code==PetMedia.SAVE_PERMISSION){
            petMedia.galleryPermissionReturned(granted);
            if(updates.blocksUse())petMedia.hideSaveProgress();
        }
        if(code==VoiceInput.RECORD_PERMISSION)voice.permissionReturned(granted);
        if(code==61){
            if(granted)notifications(permissionAction);
            else message("通知权限未开启，可在设置页重新启用。");
        }
    }
    @Override public void onBackPressed(){
        if(liveFullscreen!=null){hideLiveFullscreen();return;}
        if(updates.blocksUse()){super.onBackPressed();return;}
        web.evaluateJavascript("window.nestBack && window.nestBack()",v->{if(!"true".equals(v))super.onBackPressed();});
    }
    @Override protected void onActivityResult(int request,int result,Intent payload){
        super.onActivityResult(request,result,payload);
        if(request==AppUpdate.INSTALL_PERMISSION)updates.permissionReturned();
        if(request==EXPORT_VOICE_REVIEW){
            String csv=pendingVoiceCsv;
            pendingVoiceCsv=null;
            if(updates.blocksUse()||result!=RESULT_OK||payload==null||payload.getData()==null)return;
            if(csv==null){message("请重新导出语音表格。");return;}
            Uri destination=payload.getData();
            worker.execute(()->{
                try(OutputStream out=getContentResolver().openOutputStream(destination,"wt")){
                    if(out==null)throw new IOException();
                    out.write(csv.getBytes(StandardCharsets.UTF_8));
                }catch(Exception error){runOnUiThread(()->message("表格保存失败，请重试。"));return;}
                runOnUiThread(()->message("语音功能表已保存。"));
            });
        }
    }
    @Override public Object onRetainNonConfigurationInstance(){return pendingVoiceCsv;}
    @Override protected void onNewIntent(Intent intent){
        super.onNewIntent(intent);
        setIntent(intent);
        updates.check();
    }
    @Override public void onResume(){
        super.onResume();
        updates.check();
        if(!updates.blocksUse()){renderUpdateGate();resumeWeb();}
    }
    @Override protected void onStop(){voice.cancel();petPlayback.close();closePetLive();super.onStop();}
    @Override public void onDestroy(){
        AppUpdate.prefs(this).unregisterOnSharedPreferenceChangeListener(updateListener);
        if(webConfirmation!=null)webConfirmation.cancel();
        voice.close();updates.close();petMedia.close();worker.shutdownNow();
        web.removeJavascriptInterface("NestAndroid");web.destroy();super.onDestroy();
    }
}
