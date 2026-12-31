package com.gnosisecho.app;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;

/**
 * ChatGPT のログインの戻りを受け取る口。OpenAI が認める戻り先は端末自身（127.0.0.1）だけなので、ログインの間だけ開ける。
 * 端末の中からだけ届く。state が合わない戻りは捨て、合うものを 1 度だけ画面（chatgpt.mjs）へ渡す。
 */
@CapacitorPlugin(name = "EchoLoopback")
public class EchoLoopbackPlugin extends Plugin {
    private ServerSocket server;
    private String state = "";
    private String page = "";

    @PluginMethod
    public void start(PluginCall call) {
        String state = call.getString("state");
        Integer port = call.getInt("port");
        if (state == null || state.isEmpty() || port == null) { call.reject("state と port が要ります"); return; }
        ServerSocket opened;
        synchronized (this) {
            close();
            try {
                InetAddress self = InetAddress.getByName("127.0.0.1");
                // 使われていれば空いている番号にする（変えてよいのは番号だけ）
                try { opened = new ServerSocket(port, 5, self); } catch (IOException e) { opened = new ServerSocket(0, 5, self); }
            } catch (IOException e) { call.reject("ログインの戻りを受け取る口を開けません"); return; }
            this.server = opened;
            this.state = state;
            this.page = call.getString("page", "");
        }
        ServerSocket mine = opened;
        new Thread(() -> {
            while (!mine.isClosed()) {
                try {
                    Socket socket = mine.accept();
                    // 何も送らずにつないだままの相手がいても、次を受けられるよう分ける
                    new Thread(() -> answer(mine, socket)).start();
                } catch (IOException e) { /* 閉じたら抜ける */ }
            }
        }).start();
        JSObject out = new JSObject();
        out.put("port", mine.getLocalPort());
        call.resolve(out);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        close();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() { close(); }

    private synchronized void close() {
        if (server != null) try { server.close(); } catch (IOException e) { /* もう閉じている */ }
        server = null;
        state = "";
    }

    private void answer(ServerSocket mine, Socket socket) {
        try (socket) {
            socket.setSoTimeout(10000);
            char[] buffer = new char[16384];
            int size = 0;
            BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
            String head = "";
            while (size < buffer.length && !head.contains("\r\n\r\n")) {
                int n = in.read(buffer, size, buffer.length - size);
                if (n < 0) break;
                size += n;
                head = new String(buffer, 0, size);
            }
            String[] parts = head.split("\r\n", 2)[0].split(" ");
            Uri url = parts.length == 3 && parts[0].equals("GET") && parts[1].startsWith("/") ? Uri.parse("http://127.0.0.1" + parts[1]) : null;
            OutputStream out = socket.getOutputStream();
            if (url == null || !"/auth/callback".equals(url.getPath())) { send(out, "404 Not Found", ""); return; }
            synchronized (this) {
                if (mine != server || state.isEmpty() || !state.equals(url.getQueryParameter("state"))) { send(out, "400 Bad Request", ""); return; }
                // 受け取るのは 1 度だけ
                state = "";
            }
            send(out, "200 OK", page);
            JSObject data = new JSObject();
            data.put("query", url.getEncodedQuery());
            notifyListeners("callback", data, true);
            // ログインの画面（Custom Tabs）を閉じて、echo を前に出す
            getActivity().runOnUiThread(() -> getActivity().startActivity(new Intent(getContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)));
        } catch (IOException e) { /* 途中で切れた */ }
    }

    private static void send(OutputStream out, String status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        out.write(("HTTP/1.1 " + status + "\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " + bytes.length + "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
    }
}
