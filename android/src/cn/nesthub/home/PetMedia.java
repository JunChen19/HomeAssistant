package cn.nesthub.home;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import java.io.*;
import java.net.HttpURLConnection;
import java.nio.file.Files;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

final class PetMedia {
    static final int SAVE_PERMISSION=62;
    private static final String ROOT="petkit-media/\\d{1,16}/\\d{4}-\\d{2}-\\d{2}/";
    private static final String VIDEO="(?:clip-\\d{10}|original)";
    private static final String IMAGE="(?:photo-\\d{10}|thumb-\\d{10}|cover)";
    private static final String ALBUM="栖家";
    private static final String VIDEO_TYPE="video/mp4";
    private static final String SAVE_FAILED="视频保存失败，请重新打开相册后重试。";
    private final Activity activity;
    private final ExecutorService downloads=Executors.newSingleThreadExecutor();
    private Save pendingPermission;
    private Save saving;
    private AlertDialog saveDialog;
    private ProgressBar saveBar;
    private TextView saveStatus;

    private static final class Save {
        final String path, name, server, token;
        Save(String path,String name,JSONObject auth) throws Exception {
            this.path=path;
            this.name=name;
            server=auth.getString("server");
            token=auth.getString("token");
        }
    }

    PetMedia(Activity activity){this.activity=activity;}

    private static WebResourceResponse unavailable(){
        return new WebResourceResponse("text/plain","UTF-8",404,"Unavailable",new HashMap<>(),new ByteArrayInputStream(new byte[0]));
    }

    WebResourceResponse open(WebResourceRequest request,String path){
        boolean image=path.matches(ROOT+IMAGE);
        if((!image&&!path.matches(ROOT+VIDEO))||!(request.getMethod().equals("GET")||request.getMethod().equals("HEAD")))
            return unavailable();
        HttpURLConnection connection=null;
        try{
            JSONObject auth=Local.auth(activity);
            String mime=image?"image/jpeg":"video/mp4";
            connection=Net.open(auth.getString("server"),auth.getString("token"),path,request.getMethod(),mime);
            for(Map.Entry<String,String> header:request.getRequestHeaders().entrySet())
                if(header.getKey().equalsIgnoreCase("Range"))connection.setRequestProperty("Range",header.getValue());
            int status=connection.getResponseCode();
            if(status!=200&&status!=206&&status!=416){connection.disconnect();return unavailable();}
            Map<String,String> headers=new HashMap<>();
            for(String field:new String[]{"Content-Length","Content-Range","Accept-Ranges","Cache-Control"}){
                String value=connection.getHeaderField(field);
                if(value!=null)headers.put(field,value);
            }
            InputStream input=status==416?connection.getErrorStream():connection.getInputStream();
            HttpURLConnection streamConnection=connection;
            InputStream stream=new FilterInputStream(input==null?new ByteArrayInputStream(new byte[0]):input){
                @Override public void close() throws IOException {
                    try{super.close();}finally{streamConnection.disconnect();}
                }
            };
            return new WebResourceResponse(mime,null,status,status==206?"Partial Content":status==416?"Range Not Satisfiable":"OK",headers,stream);
        }catch(Exception e){if(connection!=null)connection.disconnect();return unavailable();}
    }

    void saveToGallery(String path,String name){
        if(path==null||name==null||!path.matches(ROOT+VIDEO+"/download")||!name.matches("[a-z0-9-]{1,70}\\.mp4"))return;
        if(saving!=null){
            if(saveDialog!=null&&!saveDialog.isShowing())showSaveProgress();
            return;
        }
        try{
            Save save=new Save(path,name,Local.auth(activity));
            if(Build.VERSION.SDK_INT<29&&activity.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)!=PackageManager.PERMISSION_GRANTED){
                if(pendingPermission!=null)return;
                pendingPermission=save;
                activity.requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},SAVE_PERMISSION);
                return;
            }
            download(save);
        }catch(Exception e){pendingPermission=null;toast(SAVE_FAILED);}
    }

    void galleryPermissionReturned(boolean granted){
        Save save=pendingPermission;
        pendingPermission=null;
        if(save==null)return;
        if(granted)download(save);
        else toast("请允许栖家访问存储空间，再保存到系统相册。");
    }

    private void download(Save save){
        if(activity.isDestroyed())return;
        saving=save;
        showSaveProgress();
        downloads.execute(()->{
            HttpURLConnection connection=null;
            try{
                requireCurrent(save);
                connection=Net.open(save.server,save.token,save.path,"GET",VIDEO_TYPE);
                connection.setRequestProperty("Accept-Encoding","identity");
                if(connection.getResponseCode()!=200||!VIDEO_TYPE.equalsIgnoreCase(connection.getContentType()))throw new IOException("Missing video");
                if(Build.VERSION.SDK_INT>=29)saveMediaStore(connection,save);
                else saveLegacyGallery(connection,save);
            }catch(Exception e){finishSave(save,false);}
            finally{if(connection!=null)connection.disconnect();}
        });
    }

    private void showSaveProgress(){
        // The user can change appearance while a download runs in the background.
        CharSequence status=saveStatus==null?"正在连接家庭服务器…":saveStatus.getText();
        int percent=saveBar==null||saveBar.isIndeterminate()?-1:saveBar.getProgress();
        AlertDialog.Builder builder=AppTheme.dialog(activity);
        Context context=builder.getContext();
        LinearLayout body=new LinearLayout(context);
        body.setOrientation(LinearLayout.VERTICAL);
        int padding=Math.round(24*activity.getResources().getDisplayMetrics().density);
        body.setPadding(padding,padding/2,padding,0);
        saveStatus=new TextView(context);
        saveStatus.setText(status);
        body.addView(saveStatus);
        saveBar=new ProgressBar(context,null,android.R.attr.progressBarStyleHorizontal);
        saveBar.setMax(100);
        saveBar.setIndeterminate(percent<0);
        if(percent>=0)saveBar.setProgress(percent);
        body.addView(saveBar,new LinearLayout.LayoutParams(-1,-2));
        saveDialog=builder.setTitle("正在保存到相册").setView(body)
            .setNegativeButton("后台保存",null).create();
        saveDialog.setCanceledOnTouchOutside(false);
        saveDialog.show();
    }

    private void progress(Save save,int percent){
        activity.runOnUiThread(()->{
            if(saving!=save||activity.isDestroyed())return;
            saveBar.setIndeterminate(percent<0);
            if(percent>=0)saveBar.setProgress(percent);
            saveStatus.setText(percent==100?"正在写入系统相册…":percent<0?"正在传输视频…":"正在传输视频 · "+percent+"%");
        });
    }

    private void finishSave(Save save,boolean success){
        activity.runOnUiThread(()->{
            if(saving!=save)return;
            saving=null;
            if(saveDialog!=null){saveDialog.dismiss();saveDialog=null;}
            saveBar=null;saveStatus=null;
            toast(success?"视频已保存到系统相册。":SAVE_FAILED);
        });
    }

    private void saveMediaStore(HttpURLConnection connection,Save save) throws IOException {
        ContentResolver resolver=activity.getContentResolver();
        ContentValues values=new ContentValues();
        values.put(MediaStore.Video.Media.DISPLAY_NAME,save.name);
        values.put(MediaStore.Video.Media.MIME_TYPE,VIDEO_TYPE);
        values.put(MediaStore.Video.Media.RELATIVE_PATH,Environment.DIRECTORY_MOVIES+"/"+ALBUM);
        values.put(MediaStore.Video.Media.IS_PENDING,1);
        Uri collection=MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        Uri item=resolver.insert(collection,values);
        if(item==null)throw new IOException("Gallery unavailable");
        boolean published=false;
        try{
            writeVideo(connection,resolver.openOutputStream(item,"w"),save);
            requireCurrent(save);
            values.clear();
            values.put(MediaStore.Video.Media.IS_PENDING,0);
            published=resolver.update(item,values,null,null)==1;
            if(!published)throw new IOException("Gallery unavailable");
            finishSave(save,true);
        }finally{
            if(!published)resolver.delete(item,null,null);
        }
    }

    private void saveLegacyGallery(HttpURLConnection connection,Save save) throws IOException {
        File directory=new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),ALBUM);
        if(!directory.isDirectory()&&!directory.mkdirs())throw new IOException("Gallery unavailable");
        File temp=File.createTempFile(".petkit-",".part",directory);
        try{
            writeVideo(connection,new FileOutputStream(temp),save);
            requireCurrent(save);
            File file=new File(directory,save.name);
            String stem=save.name.substring(0,save.name.length()-4);
            for(int number=2;file.exists();number++)file=new File(directory,stem+"-"+number+".mp4");
            Files.move(temp.toPath(),file.toPath());
            try{
                MediaScannerConnection.scanFile(activity,new String[]{file.getAbsolutePath()},new String[]{VIDEO_TYPE},(path,uri)->{
                    if(uri==null)new File(path).delete();
                    finishSave(save,uri!=null);
                });
            }catch(RuntimeException e){file.delete();throw e;}
        }finally{temp.delete();}
    }

    private void requireCurrent(Save save) throws IOException {
        if(Thread.currentThread().isInterrupted())throw new InterruptedIOException();
        JSONObject auth=Local.auth(activity);
        if(!save.server.equals(auth.optString("server"))||!save.token.equals(auth.optString("token")))throw new IOException("Session changed");
    }

    private void writeVideo(HttpURLConnection connection,OutputStream output,Save save) throws IOException {
        if(output==null)throw new IOException("Gallery unavailable");
        long expected=connection.getHeaderFieldLong("Content-Length",-1);
        long received=0;
        int last=expected>0?0:-1;
        progress(save,last);
        try(OutputStream out=output;InputStream in=connection.getInputStream()){
            byte[] buffer=new byte[64*1024];
            int length;
            while((length=in.read(buffer))!=-1){
                if(Thread.currentThread().isInterrupted())throw new InterruptedIOException();
                out.write(buffer,0,length);
                received+=length;
                if(expected>0){
                    int percent=(int)Math.min(99,received*100.0/expected);
                    if(percent!=last){progress(save,percent);last=percent;}
                }
            }
        }
        if(received==0||(expected>=0&&expected!=received))throw new IOException("Incomplete video");
        progress(save,100);
    }

    private void toast(String text){activity.runOnUiThread(()->{if(!activity.isDestroyed())Toast.makeText(activity,text,Toast.LENGTH_LONG).show();});}
    void hideSaveProgress(){if(saveDialog!=null)saveDialog.dismiss();}
    void close(){
        if(saveDialog!=null){saveDialog.dismiss();saveDialog=null;}
        downloads.shutdownNow();
    }
}
