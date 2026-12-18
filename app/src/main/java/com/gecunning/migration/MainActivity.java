package com.gecunning.migration;

import android.app.Activity;
import android.content.*;
import android.os.*;
import android.net.Uri;
import android.view.Gravity;
import android.widget.*;

public final class MainActivity extends Activity {
    private boolean bound;
    private TextView label;
    private final ServiceConnection connection = new ServiceConnection() {
        public void onServiceConnected(ComponentName name, IBinder service) {
            String url = ((GameService.LocalBinder)service).url();
            if (url == null) { label.setText("游戏加载失败，请退出后重试"); return; }
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage("com.pico.browser"));
                label.setText("迁徙正在 PICO 浏览器中运行");
            } catch (ActivityNotFoundException ex) {
                label.setText("请在安装了 PICO 浏览器的头显中运行");
                stopService(new Intent(MainActivity.this, GameService.class));
            }
        }
        public void onServiceDisconnected(ComponentName name) { label.setText("旅程已停止"); }
    };
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout view=new LinearLayout(this);
        view.setOrientation(LinearLayout.VERTICAL); view.setGravity(Gravity.CENTER);
        label=new TextView(this);label.setText("迁徙 · 正在进入 VR");label.setTextSize(23);
        view.addView(label);
        Button exit=new Button(this);exit.setText("结束旅程");
        exit.setOnClickListener(v->{stopService(new Intent(this,GameService.class));finishAndRemoveTask();});
        view.addView(exit);setContentView(view);
        launch();
    }
    @Override protected void onNewIntent(Intent i){super.onNewIntent(i);launch();}
    private void launch(){
        if(bound)unbindService(connection);
        Intent intent=new Intent(this,GameService.class);
        startForegroundService(intent);
        bound=bindService(intent,connection,BIND_AUTO_CREATE);
    }
    @Override protected void onDestroy(){if(bound)unbindService(connection);super.onDestroy();}
}
