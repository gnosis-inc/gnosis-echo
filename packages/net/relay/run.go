package relay

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"sync"
	"time"
)

// Running は張った上流（WireGuard かコマンド）と開いた中継口。
type Running struct {
	// Tunnel は WireGuard のとき、Command はコマンドで開く中継のとき（もう片方は nil）
	Tunnel  *Tunnel
	Command *Command
	Server  *Server
	Port    int
	ln      net.Listener
	http    *http.Server
	done    chan struct{}
	once    sync.Once
}

// Start は上流（WireGuard を張る・コマンドを起動して SOCKS が開くのを待つ）を用意し、127.0.0.1 の空いたポートに中継口を開く。
func Start(cfg Config) (*Running, error) {
	if len(cfg.Password) < 16 {
		return nil, errors.New("中継口の合言葉が短すぎます")
	}
	r := &Running{done: make(chan struct{})}
	var up Upstream
	var status func() Status
	switch cfg.Kind {
	case "", KindWireGuard:
		tunnel, err := StartTunnel(cfg)
		if err != nil {
			return nil, err
		}
		r.Tunnel, up = tunnel, NewDialer(tunnel)
		status = func() Status {
			s := Status{Name: cfg.Name, Pid: os.Getpid(), Kind: KindWireGuard}
			if at := tunnel.Handshake(); !at.IsZero() {
				s.Handshake = at.Unix()
			}
			return s
		}
	case KindCommand:
		command, err := StartCommand(cfg)
		if err != nil {
			return nil, err
		}
		r.Command, up = command, command
		status = func() Status {
			return Status{Name: cfg.Name, Pid: os.Getpid(), Kind: KindCommand, Ready: command.Ready()}
		}
	default:
		return nil, fmt.Errorf("接続の種類（%s）を知りません", cfg.Kind)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		r.closeUpstream()
		return nil, err
	}
	r.ln, r.Port = ln, ln.Addr().(*net.TCPAddr).Port
	r.Server = NewServer(up, cfg.Password, status, r.Close)
	r.http = &http.Server{Handler: r.Server, ReadHeaderTimeout: 30 * time.Second}
	go func() { _ = r.http.Serve(ln) }()
	return r, nil
}

// WaitIdle は通信が idle だけ無くなるか Close されるまで待つ。
func (r *Running) WaitIdle(idle time.Duration) {
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-r.done:
			// 閉じ終わる（子のコマンドを止め終わる）まで待つ。先に返ると、呼んだ main が終わって子が残る
			r.Close()
			return
		case <-tick.C:
			if r.Server.Idle() >= idle {
				r.Close()
				return
			}
		}
	}
}

// Close は中継口と上流（WireGuard・子のコマンド）を閉じる（何度呼んでも・同時に呼んでもよい）。
func (r *Running) Close() {
	r.once.Do(func() {
		close(r.done)
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = r.http.Shutdown(ctx)
		cancel()
		r.closeUpstream()
	})
}

func (r *Running) closeUpstream() {
	if r.Tunnel != nil {
		r.Tunnel.Close()
	}
	if r.Command != nil {
		r.Command.Close()
	}
}

// Done は閉じたら閉じる。
func (r *Running) Done() <-chan struct{} { return r.done }
