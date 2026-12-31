package com.gnosisecho.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // アプリに入れた自前のプラグイン（#1439）
        registerPlugin(EchoKeysPlugin.class);
        registerPlugin(EchoStorePlugin.class);
        registerPlugin(EchoApprovePlugin.class);
        registerPlugin(EchoPagePlugin.class);
        registerPlugin(EchoLoopbackPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
