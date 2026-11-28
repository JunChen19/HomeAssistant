package cn.nesthub.home;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import org.json.*;

final class Net {
    static String address(String value) throws Exception {
        URL url=new URL(value.trim());
        String host=url.getHost();
        if(url.getUserInfo()!=null || url.getQuery()!=null || url.getRef()!=null || host.isEmpty()) throw new IOException("家庭服务地址格式无效。");
        boolean lan=host.matches("10\\.(\\d{1,3}\\.){2}\\d{1,3}|192\\.168\\.\\d{1,3}\\.\\d{1,3}|172\\.(1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3}|127\\.0\\.0\\.1")||host.equals("localhost")||host.endsWith(".local");
        if (!url.getProtocol().equals("https") && !(url.getProtocol().equals("http")&&lan)) throw new IOException("外网地址必须使用 HTTPS。局域网 HTTP 请填写 NAS 私网 IP。");
        return url.toExternalForm().replaceAll("/+$","");
    }
    static final class Reply {
        final int status; final String text;
        Reply(int status,String text){this.status=status;this.text=text;}
    }
    static HttpURLConnection open(String server,String token,String path,String method,String accept) throws Exception {
        HttpURLConnection c=(HttpURLConnection)new URL(address(server)+"/api/"+path).openConnection();
        c.setConnectTimeout(9000);c.setReadTimeout(40000);c.setInstanceFollowRedirects(false);
        c.setRequestMethod(method);c.setRequestProperty("Accept",accept);
        if(!token.isEmpty())c.setRequestProperty("Authorization","Bearer "+token);
        return c;
    }
    static Reply call(String server,String token,String path,String method,JSONObject payload) throws Exception {
        HttpURLConnection c=open(server,token,path,method,"application/json");
        try {
            if(method.equals("POST")){
                c.setRequestProperty("Content-Type","application/json");
                c.setDoOutput(true);
                try(OutputStream out=c.getOutputStream()){out.write(payload.toString().getBytes(StandardCharsets.UTF_8));}
            }
            int status=c.getResponseCode();
            if(status>=300&&status<400)throw new IOException("请直接填写最终服务地址。");
            try(InputStream in=status<400?c.getInputStream():c.getErrorStream();ByteArrayOutputStream bytes=new ByteArrayOutputStream()){
                if(in==null)throw new IOException("家庭服务没有响应。");
                byte[] buf=new byte[8192];int n;
                while((n=in.read(buf))!=-1){if(bytes.size()+n>12000000)throw new IOException("数据量过大。");bytes.write(buf,0,n);}
                return new Reply(status,bytes.toString("UTF-8"));
            }
        }finally{c.disconnect();}
    }
}
