package com.gecunning.migration;

import android.app.*;
import android.content.Intent;
import android.os.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.*;

public final class GameService extends Service {
    private ServerSocket listener;
    private final String prefix="/"+UUID.randomUUID()+"/";
    private final ExecutorService pool=Executors.newFixedThreadPool(6);
    public final class LocalBinder extends Binder {
        String url(){return listener==null?null:"http://127.0.0.1:"+listener.getLocalPort()+prefix+"index.html";}
    }
    @Override public IBinder onBind(Intent i){return new LocalBinder();}
    @Override public void onCreate(){
        super.onCreate();
        String id="journey";
        NotificationManager manager=getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(id,"迁徙",NotificationManager.IMPORTANCE_LOW));
        startForeground(1,new Notification.Builder(this,id).setContentTitle("迁徙").setContentText("正在提供头显本地游戏资源").setSmallIcon(R.drawable.migration).build());
        try {
            listener=new ServerSocket(0,32,InetAddress.getByName("127.0.0.1"));
        } catch(IOException e){stopSelf();return;}
        new Thread(()->{
            while(!listener.isClosed()){
                try{Socket socket=listener.accept();pool.execute(()->serve(socket));}
                catch(IOException|RejectedExecutionException e){break;}
            }
        },"migration-loopback").start();
    }
    @Override public int onStartCommand(Intent i,int flags,int startId){return START_NOT_STICKY;}
    @Override public void onDestroy(){
        if(listener!=null)try{listener.close();}catch(IOException ignored){}
        pool.shutdownNow();super.onDestroy();
    }
    private static String type(String name){
        String ext=name.substring(name.lastIndexOf('.')+1);
        switch(ext){
            case "html":return "text/html; charset=utf-8";
            case "js":return "text/javascript; charset=utf-8";
            case "css":return "text/css";
            case "json":return "application/json";
            case "glb":return "model/gltf-binary";
            case "woff2":return "font/woff2";
            case "webp":return "image/webp";
            case "png":return "image/png";
            case "mp3":return "audio/mpeg";
            case "ogg":return "audio/ogg";
            case "m4a":return "audio/mp4";
            default:return "application/octet-stream";
        }
    }
    private void serve(Socket client){
        try(Socket socket=client){
            socket.setSoTimeout(5000);
            InputStream in=socket.getInputStream();
            ByteArrayOutputStream headers=new ByteArrayOutputStream();
            int end=0;
            do{
                int b=in.read();if(b<0||headers.size()>16384)return;
                headers.write(b);end=end<<8|b;
            }while(end!=0x0d0a0d0a);
            String first=headers.toString("US-ASCII").split("\\r\\n",2)[0];
            String[] parts=first.split(" ");
            if(parts.length!=3||!parts[0].equals("GET")&&!parts[0].equals("HEAD"))return;
            String path=new URI(parts[1]).getPath();
            OutputStream out=socket.getOutputStream();
            if(path==null||!path.startsWith(prefix)||path.contains("..")||path.contains("\\")){missing(out);return;}
            String name=path.substring(prefix.length());
            try(InputStream file=getAssets().open(name)){
                String ok="HTTP/1.1 200 OK\r\nContent-Type: "+type(name)+"\r\nContent-Length: "+file.available()+"\r\nConnection: close\r\nReferrer-Policy: no-referrer\r\n\r\n";
                out.write(ok.getBytes(StandardCharsets.US_ASCII));
                if(parts[0].equals("GET")){
                    byte[] buf=new byte[32768];int n;
                    while((n=file.read(buf))!=-1)out.write(buf,0,n);
                }
            }catch(FileNotFoundException e){missing(out);}
        }catch(IOException|URISyntaxException ignored){}
    }
    private static void missing(OutputStream out)throws IOException{
        out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
    }
}
