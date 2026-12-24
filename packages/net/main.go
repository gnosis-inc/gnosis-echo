// echo-net: echo に同梱する小さなプログラム。WireGuard を OS ではなくこのプログラムの中で張り、
// 127.0.0.1 にだけ開く合言葉つきの中継口（HTTP プロキシ）から VPN の中へ通信を流す。
//
// 使い方（呼ぶのは echo のアプリ・CLI。packages/core の net-relay.ts）:
//
//	標準入力に設定（relay.Config の JSON）を渡して閉じる → 標準出力に {"port":N} を 1 行出す（失敗なら {"error":"..."}）
//
// 鍵と合言葉は引数に載せない（ほかの利用者のプロセスの一覧に見えるため）。標準出力に書くのは最初の 1 行だけで、
// あとは呼ぶ側が閉じてもよい。通信が無いまま IdleSeconds たつか、StopPath を POST されたら終わる。
package main

import (
	"encoding/json"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gnosis-inc/gnosis-echo/packages/net/relay"
)

func reply(v any) {
	_ = json.NewEncoder(os.Stdout).Encode(v)
	// この後は書かない（呼ぶ側が読み終えて閉じても、書かなければ止まらない）
	_ = os.Stdout.Close()
}

func main() {
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 1<<20))
	if err != nil {
		reply(map[string]string{"error": "設定を読めません: " + err.Error()})
		os.Exit(1)
	}
	var cfg relay.Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		reply(map[string]string{"error": "設定の形が違います: " + err.Error()})
		os.Exit(1)
	}
	running, err := relay.Start(cfg)
	if err != nil {
		reply(map[string]string{"error": err.Error()})
		os.Exit(1)
	}
	reply(map[string]int{"port": running.Port, "pid": os.Getpid()})
	// 止める合図（OS の終了・Ctrl-C）でも、子のコマンドを残さずに終わる
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	go func() { <-signals; running.Close() }()
	idle := cfg.IdleSeconds
	if idle <= 0 {
		idle = relay.DefaultIdle
	}
	running.WaitIdle(time.Duration(idle) * time.Second)
}
