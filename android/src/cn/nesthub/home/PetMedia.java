package cn.nesthub.home;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.widget.Toast;
import java.io.*;
import java.net.HttpURLConnection;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

final class PetMedia {
    static final int SAVE_REQUEST=62;
    private static final String ROOT="petkit-media/\\d{1,16}/\\d{4}-\\d{2}-\\d{2}/";
    private static final String VIDEO="(?:clip-\\d{10}|original|review)";
    private final Activity activity;
    private final ExecutorService downloads=Executors.newSingleThreadExecutor();
    private String pendingPath;
    private String pendingToken;

    PetMedia(Activity activity){this.activity=activity;}

    private static WebResourceResponse unavailable(){
        return new WebResourceResponse("text/plain","UTF-8",404,"Unavailable",new HashMap<>(),new ByteArrayInputStream(new byte[0]));
    }

    WebResourceResponse open(WebResourceRequest request,String path){
        if(!path.matches(ROOT+"(?:"+VIDEO+"|cover)")||!(request.getMethod().equals("GET")||request.getMethod().equals("HEAD")))
            return unavailable();
        HttpURLConnection connection=null;
        try{
            JSONObject auth=Local.auth(activity);
            String mime=path.endsWith("/cover")?"image/jpeg":"video/mp4";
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

    void chooseDestination(String path,String name){
        if(!path.matches(ROOT+VIDEO+"/download")||!name.matches("[a-z0-9-]{1,70}\\.mp4"))return;
        try{
            pendingToken=Local.auth(activity).getString("token");
            pendingPath=path;
            Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("video/mp4").putExtra(Intent.EXTRA_TITLE,name);
            activity.startActivityForResult(intent,SAVE_REQUEST);
        }catch(Exception e){pendingPath=null;pendingToken=null;toast("无法打开文件保存位置。");}
    }

    void save(Uri target){
        String path=pendingPath, token=pendingToken;
        pendingPath=null;pendingToken=null;
        if(target==null||path==null||token==null)return;
        downloads.execute(()->{
            HttpURLConnection connection=null;
            File temp=null;
            try{
                JSONObject auth=Local.auth(activity);
                if(!token.equals(auth.optString("token")))throw new IOException("Session changed");
                connection=Net.open(auth.getString("server"),token,path,"GET","video/mp4");
                if(connection.getResponseCode()!=200||!"video/mp4".equals(connection.getContentType()))throw new IOException("Missing video");
                temp=File.createTempFile("petkit-",".mp4",activity.getCacheDir());
                try(InputStream in=connection.getInputStream();OutputStream out=new FileOutputStream(temp)){copy(in,out);}
                if(temp.length()==0||!token.equals(Local.auth(activity).optString("token")))throw new IOException("Empty or expired");
                try(InputStream in=new FileInputStream(temp);OutputStream out=activity.getContentResolver().openOutputStream(target,"wt")){
                    if(out==null)throw new IOException("Destination unavailable");
                    copy(in,out);
                }
                toast("视频已保存。");
            }catch(Exception e){toast("视频保存失败，请重新打开相册后重试。");}
            finally{if(connection!=null)connection.disconnect();if(temp!=null)temp.delete();}
        });
    }

    private static void copy(InputStream in,OutputStream out) throws IOException {
        byte[] buffer=new byte[64*1024];
        int length;
        while((length=in.read(buffer))!=-1){
            if(Thread.currentThread().isInterrupted())throw new InterruptedIOException();
            out.write(buffer,0,length);
        }
    }

    private void toast(String text){activity.runOnUiThread(()->{if(!activity.isDestroyed())Toast.makeText(activity,text,Toast.LENGTH_LONG).show();});}
    void close(){downloads.shutdownNow();}
}
