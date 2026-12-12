package cn.nesthub.home;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONObject;

final class PetLive {
    private static final String PATH="petkit-live/[a-f0-9]{32}/(?:master_playlist\\.m3u8|playlist\\.m3u8|init\\.mp4|segment/\\d{1,12}(?:\\.\\d{1,6})?\\.m4s)";

    static WebResourceResponse unavailable(int status){
        return new WebResourceResponse("text/plain","UTF-8",status,"Unavailable",
            Collections.singletonMap("Cache-Control","no-store"),new ByteArrayInputStream(new byte[0]));
    }

    static WebResourceResponse open(WebResourceRequest request,String path,JSONObject auth){
        if(!"GET".equals(request.getMethod())||!path.matches(PATH))return unavailable(404);
        Uri uri=request.getUrl();
        if(uri.getEncodedQuery()!=null){
            if(!path.endsWith("/playlist.m3u8"))return unavailable(400);
            String sequence=uri.getQueryParameter("_HLS_msn"),part=uri.getQueryParameter("_HLS_part");
            if(sequence==null||!sequence.matches("\\d{1,12}")||uri.getQueryParameters("_HLS_msn").size()!=1||
                uri.getQueryParameterNames().size()!=(part==null?1:2)||
                (part!=null&&(!part.matches("\\d{1,6}")||uri.getQueryParameters("_HLS_part").size()!=1)))return unavailable(400);
            path+="?_HLS_msn="+sequence+(part==null?"":"&_HLS_part="+part);
        }
        HttpURLConnection connection=null;
        try{
            String mime=path.contains(".m3u8")?"application/vnd.apple.mpegurl":"video/mp4";
            connection=Net.open(auth.getString("server"),auth.getString("token"),path,"GET",mime);
            connection.setReadTimeout(25000);
            int status=connection.getResponseCode();
            if(status!=200){
                connection.disconnect();
                return unavailable(status>=400&&status<=599?status:502);
            }
            Map<String,String> headers=new HashMap<>();
            headers.put("Cache-Control","private, no-store");
            String length=connection.getHeaderField("Content-Length");
            if(length!=null)headers.put("Content-Length",length);
            HttpURLConnection current=connection;
            InputStream stream=new FilterInputStream(connection.getInputStream()){
                @Override public void close() throws IOException {
                    try{super.close();}finally{current.disconnect();}
                }
            };
            return new WebResourceResponse(mime,null,status,"OK",headers,stream);
        }catch(Exception error){
            if(connection!=null)connection.disconnect();
            return unavailable(502);
        }
    }
}
