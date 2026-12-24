package relay

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// User は中継口の Basic 認証の名前（合言葉は Config.Password）。
const User = "echo"

// StatusPath は中継口の状態を返す道（プロキシの要求ではない、ふつうの GET）。
const StatusPath = "/__echo-net/status"

// StopPath は echo-net を終わらせる道（POST）。中身を入れ替えるときに呼ぶ側が使う。
const StopPath = "/__echo-net/stop"

// Status は StatusPath の返事。
type Status struct {
	Name string `json:"name"`
	// Handshake は相手と最後に握手した時刻（Unix 秒）。まだなら 0
	Handshake int64 `json:"handshake"`
	// Pid は echo-net のプロセス番号（呼ぶ側が台帳と突き合わせる）
	Pid int `json:"pid"`
	// Kind は接続の種類（wireguard / command）
	Kind string `json:"kind"`
	// Ready はコマンドで開く中継で、子のコマンドが生きていて上流の SOCKS につながるか（WireGuard は Handshake で見る）
	Ready bool `json:"ready"`
}

// Upstream は中継口の先。connect は CONNECT の要求か（コマンドで開く中継の例外のホストが CONNECT だけを直接つなぐため）。
type Upstream interface {
	Dial(ctx context.Context, address string, connect bool) (net.Conn, error)
}

// Dialer は宛先の IP で VPN か ふつうの道かを選んでつなぐ。
type Dialer struct {
	tunnel *Tunnel
	direct net.Dialer
	mu     sync.Mutex
	cache  map[string]cached
}

type cached struct {
	addrs []netip.Addr
	at    time.Time
}

const lookupTTL = time.Minute

func NewDialer(t *Tunnel) *Dialer {
	return &Dialer{tunnel: t, direct: net.Dialer{Timeout: 30 * time.Second}, cache: map[string]cached{}}
}

// resolve は名前を引く。VPN の中の DNS があればそれを先に使い（VPN の中でしか引けない名前のため）、引けなければ OS で引く。
func (d *Dialer) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	if ip, err := netip.ParseAddr(strings.Trim(host, "[]")); err == nil {
		return []netip.Addr{ip}, nil
	}
	key := strings.ToLower(host)
	d.mu.Lock()
	hit, ok := d.cache[key]
	d.mu.Unlock()
	if ok && time.Since(hit.at) < lookupTTL {
		return hit.addrs, nil
	}
	var addrs []netip.Addr
	if d.tunnel.HasDNS() {
		lctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		found, err := d.tunnel.Net.LookupContextHost(lctx, host)
		cancel()
		if err == nil {
			for _, s := range found {
				if ip, err := netip.ParseAddr(s); err == nil {
					addrs = append(addrs, ip)
				}
			}
		}
	}
	if len(addrs) == 0 {
		found, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if err != nil {
			return nil, err
		}
		addrs = found
	}
	d.mu.Lock()
	d.cache[key] = cached{addrs: addrs, at: time.Now()}
	d.mu.Unlock()
	return addrs, nil
}

// Dial は WireGuard の道（CONNECT かどうかで変わらない）。
func (d *Dialer) Dial(ctx context.Context, address string, _ bool) (net.Conn, error) {
	return d.DialContext(ctx, "tcp", address)
}

// DialContext は TCP だけ（中継口の CONNECT と HTTP が使う）。
func (d *Dialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, portText, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	port, err := net.LookupPort("tcp", portText)
	if err != nil {
		return nil, err
	}
	addrs, err := d.resolve(ctx, host)
	if err != nil {
		return nil, err
	}
	var last error = errors.New("宛先の IP がありません")
	for _, ip := range addrs {
		target := netip.AddrPortFrom(ip.Unmap(), uint16(port))
		var c net.Conn
		if d.tunnel.InTunnel(ip) {
			c, err = d.tunnel.Net.DialContextTCPAddrPort(ctx, target)
		} else {
			c, err = d.direct.DialContext(ctx, "tcp", target.String())
		}
		if err == nil {
			return c, nil
		}
		last = err
	}
	return nil, last
}

// Server は中継口。合言葉の無い要求は 407 で断る。
type Server struct {
	up       Upstream
	password string
	status   func() Status
	stop     func()
	proxy    *httputil.ReverseProxy
	last     atomic.Int64
}

func NewServer(up Upstream, password string, status func() Status, stop func()) *Server {
	s := &Server{up: up, password: password, status: status, stop: stop}
	s.proxy = &httputil.ReverseProxy{
		// 宛先は要求の絶対 URL のまま。X-Forwarded-For などは足さない（本物のブラウザと同じに見せる）
		Rewrite: func(r *httputil.ProxyRequest) {
			r.Out.URL = r.In.URL
			r.Out.Host = r.In.Host
		},
		Transport: &http.Transport{
			DialContext:         func(ctx context.Context, _, address string) (net.Conn, error) { return up.Dial(ctx, address, false) },
			Proxy:               nil,
			DisableCompression:  true,
			MaxIdleConnsPerHost: 8,
			IdleConnTimeout:     90 * time.Second,
		},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			http.Error(w, "echo-net: "+err.Error(), http.StatusBadGateway)
		},
	}
	s.last.Store(time.Now().Unix())
	return s
}

// authorized は合言葉を確かめる。代理の要求（CONNECT・絶対 URL）は Proxy-Authorization だけを見る
// （Authorization はサイト自身の認証なので、受け取らずにそのまま宛先へ渡す）。状態・止める合図はどちらでもよい
func (s *Server) authorized(r *http.Request) bool {
	want := "Basic " + base64.StdEncoding.EncodeToString([]byte(User+":"+s.password))
	headers := []string{"Proxy-Authorization"}
	if r.Method != http.MethodConnect && !r.URL.IsAbs() {
		headers = append(headers, "Authorization")
	}
	for _, h := range headers {
		if got := r.Header.Get(h); got != "" && subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1 {
			return true
		}
	}
	return false
}

// Idle は最後にデータが流れてからの長さ。開いたままの CONNECT（ブラウザが残す接続・静かな WebSocket）は数えない
// （データが流れなければ無通信。アプリはタブを開いている間、状態を見に来るのでこれでも切れない）。
func (s *Server) Idle() time.Duration {
	return time.Since(time.Unix(s.last.Load(), 0))
}

// touch は流れたデータを数える書き口（CONNECT の中身が流れるたびに、最後の通信の時刻を進める）。
type touch struct {
	w io.Writer
	s *Server
}

func (t touch) Write(p []byte) (int, error) {
	t.s.last.Store(time.Now().Unix())
	return t.w.Write(p)
}

func (s *Server) begin() func() {
	s.last.Store(time.Now().Unix())
	return func() { s.last.Store(time.Now().Unix()) }
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !s.authorized(r) {
		w.Header().Set("Proxy-Authenticate", `Basic realm="echo-net"`)
		http.Error(w, "echo-net: proxy authentication required", http.StatusProxyAuthRequired)
		return
	}
	end := s.begin()
	defer end()
	switch {
	case r.Method == http.MethodConnect:
		s.tunnel(w, r)
	case !r.URL.IsAbs():
		s.control(w, r)
	default:
		r.Header.Del("Proxy-Authorization")
		s.proxy.ServeHTTP(w, r)
	}
}

func (s *Server) control(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == StatusPath && r.Method == http.MethodGet:
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(s.status())
	case r.URL.Path == StopPath && r.Method == http.MethodPost:
		w.WriteHeader(http.StatusNoContent)
		go s.stop()
	default:
		http.NotFound(w, r)
	}
}

func (s *Server) tunnel(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	upstream, err := s.up.Dial(ctx, r.Host, true)
	cancel()
	if err != nil {
		http.Error(w, "echo-net: "+err.Error(), http.StatusBadGateway)
		return
	}
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		upstream.Close()
		http.Error(w, "echo-net: hijack unsupported", http.StatusInternalServerError)
		return
	}
	client, buf, err := hijacker.Hijack()
	if err != nil {
		upstream.Close()
		return
	}
	defer client.Close()
	defer upstream.Close()
	if _, err := client.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n")); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() {
		// 読み込み済みの分も含めて流す（buf.Reader は残りを client から読む）
		_, _ = io.Copy(touch{upstream, s}, buf.Reader)
		closeWrite(upstream)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(touch{client, s}, upstream)
		closeWrite(client)
		done <- struct{}{}
	}()
	<-done
	<-done
}

func closeWrite(c net.Conn) {
	if cw, ok := c.(interface{ CloseWrite() error }); ok {
		_ = cw.CloseWrite()
	} else {
		_ = c.Close()
	}
}
