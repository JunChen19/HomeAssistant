package cn.nesthub.home;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.os.*;
import android.graphics.Color;
import android.net.Uri;
import android.view.*;
import android.webkit.*;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import org.json.*;

public class Main extends Activity {
    private WebView web;
    private AppUpdate updates;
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
        web=new WebView(this);web.setBackgroundColor(Color.rgb(244,247,244));
        FrameLayout container=new FrameLayout(this);
        container.setBackgroundColor(Color.rgb(244,247,244));
        container.addView(web,new FrameLayout.LayoutParams(-1,-1));
        if(Build.VERSION.SDK_INT>=35){
            getWindow().setDecorFitsSystemWindows(false);
            container.setOnApplyWindowInsetsListener((v,i)->{
                android.graphics.Insets bars=i.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
                v.setPadding(bars.left,bars.top,bars.right,bars.bottom);return WindowInsets.CONSUMED;
            });
        }
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR|View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        getWindow().setStatusBarColor(Color.rgb(244,247,244));
        web.getSettings().setJavaScriptEnabled(true);web.getSettings().setDomStorageEnabled(false);
        web.getSettings().setAllowFileAccess(false);web.getSettings().setAllowContentAccess(false);
        web.getSettings().setSupportMultipleWindows(false);web.setWebChromeClient(new WebChromeClient());
        petMedia=new PetMedia(this);
        petPlayback=new PetPlayback(this,worker,petMedia);
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
                String path=r.getUrl().getPath();
                if("https".equals(r.getUrl().getScheme())&&"appassets.androidplatform.net".equals(r.getUrl().getHost())&&path!=null&&path.matches("/[a-zA-Z0-9_/.-]+")&&!path.contains("..")){
                    if(path.startsWith("/api/petkit-media/"))return petMedia.open(r,path.substring(5));
                    String mime=path.endsWith(".js")?"application/javascript":path.endsWith(".css")?"text/css":path.endsWith(".svg")?"image/svg+xml":path.endsWith(".jpg")?"image/jpeg":"text/html";
                    try{return new WebResourceResponse(mime,"UTF-8",getAssets().open(path.substring(1)));}catch(IOException ignored){}
                }
                return new WebResourceResponse("text/plain","UTF-8",new ByteArrayInputStream(new byte[0]));
            }
        });
        updates=new AppUpdate(this,()->web.evaluateJavascript("window.nestUpdateChanged && window.nestUpdateChanged()",null));
        voice=new VoiceInput(this,()->web.evaluateJavascript("window.nestVoiceChanged && window.nestVoiceChanged()",null));
        web.addJavascriptInterface(new Bridge(),"NestAndroid");setContentView(container);
        web.loadUrl("https://appassets.androidplatform.net/index.html");
        if(Local.prefs(this).getBoolean("enabled",false)&&Listener.permitted(this))
            startForegroundService(new Intent(this,Listener.class));
    }
    final class Bridge {
        @JavascriptInterface public String account(){return Local.auth(Main.this).optString("name");}
        @JavascriptInterface public String address(){return Local.prefs(Main.this).getString("address","");}
        @JavascriptInterface public String updateInfo(){return updates.info();}
        @JavascriptInterface public void updateAction(){runOnUiThread(updates::action);}
        @JavascriptInterface public String voiceInfo(){return voice.info();}
        @JavascriptInterface public void voicePress(){runOnUiThread(voice::press);}
        @JavascriptInterface public void voiceRelease(){runOnUiThread(voice::release);}
        @JavascriptInterface public void voiceSpeak(String reply){runOnUiThread(()->voice.speak(reply));}
        @JavascriptInterface public void voiceCancel(){runOnUiThread(voice::cancel);}
        @JavascriptInterface public String pushStatus(){
            boolean enabled=Local.prefs(Main.this).getBoolean("enabled",false);
            if(!Listener.permitted(Main.this))return "通知权限或告警通知类别未开启";
            return enabled?Local.prefs(Main.this).getString("status","正在连接家庭服务器"):"此手机尚未开启持续接收";
        }
        @JavascriptInterface public void signOut(){
            Local.clear(Main.this);stopService(new Intent(Main.this,Listener.class));
            getSystemService(NotificationManager.class).cancelAll();
            runOnUiThread(()->{voice.cancel();voice.refreshVocabulary();pendingVoiceCsv=null;petPlayback.close();updates.signedOut();});
        }
        @JavascriptInterface public void notificationAction(String action){runOnUiThread(()->notifications(action));}
        @JavascriptInterface public void playPetkitMedia(String path){runOnUiThread(()->{if(!isDestroyed()&&!isFinishing())petPlayback.play(path);});}
        @JavascriptInterface public void playPetkitPlaylist(String raw,int index){runOnUiThread(()->{if(!isDestroyed()&&!isFinishing())petPlayback.playlist(raw,index);});}
        @JavascriptInterface public void savePetkitToGallery(String path,String name){runOnUiThread(()->petMedia.saveToGallery(path,name));}
        @JavascriptInterface public void saveVoiceReviewCsv(String csv){
            runOnUiThread(()->{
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
            runOnUiThread(()->{
                try{
                    Uri page=Uri.parse(Net.address(server)).buildUpon().encodedPath("/config/devices/device/"+id).build();
                    startActivity(new Intent(Intent.ACTION_VIEW,page));
                }catch(Exception e){message("请在 Home Assistant 中打开喂食器直播。");}
            });
        }
        @JavascriptInterface public void openIntegration(String domain,String configured){
            if(!domain.matches("xiaomi_home|petkit|neakasa|roborock"))return;
            runOnUiThread(()->{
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
                int status=503;String body="{\"error\":\"无法连接家庭服务器，请检查地址、网络和证书。\"}";boolean start=false;
                try{
                    if(!(method.equals("GET")&&path.matches("home|voice/settings|voice/learning")||method.equals("POST")&&path.matches("login|logout|bridge|sync|control|device-map|device-name|device-visibility|petkit-action|petkit-care|petkit-camera|petkit-album|washer-history|voice/command|voice/habits/reset|voice/settings|voice/learning/remove|voice/unsupported/status")))throw new IOException();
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
                final String script="window.nestReply("+id+","+status+",JSON.parse("+JSONObject.quote(body)+"))";
                final boolean enable=start;
                final boolean refreshWords=status==200&&method.equals("POST")&&
                    (enable||path.equals("device-name")||path.equals("voice/command")||path.equals("voice/settings")||path.equals("voice/learning/remove"));
                runOnUiThread(()->{
                    if(isDestroyed())return;
                    web.evaluateJavascript(script,null);
                    if(refreshWords)voice.refreshVocabulary();
                    if(enable){notifications("start");updates.check(false);}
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
            if(!Listener.permitted(this)){message("请在系统设置中允许栖家通知并开启「设备告警」类别。");return;}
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
        if(code==PetMedia.SAVE_PERMISSION)petMedia.galleryPermissionReturned(granted);
        if(code==VoiceInput.RECORD_PERMISSION)voice.permissionReturned(granted);
        if(code==61){
            if(granted)notifications(permissionAction);
            else message("通知权限未开启，可在设置页重新启用。");
        }
    }
    @Override public void onBackPressed(){web.evaluateJavascript("window.nestBack && window.nestBack()",v->{if(!"true".equals(v))super.onBackPressed();});}
    @Override protected void onActivityResult(int request,int result,Intent payload){
        super.onActivityResult(request,result,payload);
        if(request==AppUpdate.INSTALL_PERMISSION)updates.permissionReturned();
        if(request==EXPORT_VOICE_REVIEW){
            String csv=pendingVoiceCsv;
            pendingVoiceCsv=null;
            if(result!=RESULT_OK||payload==null||payload.getData()==null)return;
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
    @Override public void onResume(){
        super.onResume();
        if(voice!=null)voice.refreshVocabulary();
        if(web!=null)web.evaluateJavascript("window.nestResume && window.nestResume()",null);
        if(updates!=null)updates.check(false);
    }
    @Override protected void onStop(){voice.cancel();petPlayback.close();super.onStop();}
    @Override public void onDestroy(){voice.close();updates.close();petMedia.close();worker.shutdownNow();web.removeJavascriptInterface("NestAndroid");web.destroy();super.onDestroy();}
}
