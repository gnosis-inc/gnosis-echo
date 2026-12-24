package relay_test

import (
	"bufio"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gnosis-inc/gnosis-echo/packages/net/relay"
	"github.com/gnosis-inc/gnosis-echo/packages/net/testpeer"
)

// 試しの合言葉（本物は呼ぶ側が接続ごとに乱数で作る）
var password = strings.Repeat("test-pass-", 2)

// confToConfig は試しの相手が出す wg-quick の設定を relay.Config にする（本物は packages/core の net-config.ts が読む）。
func confToConfig(t *testing.T, conf string) relay.Config {
	t.Helper()
	cfg := relay.Config{Name: "test", Password: password}
	var peer *relay.Peer
	for _, line := range strings.Split(conf, "\n") {
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			if strings.TrimSpace(line) == "[Peer]" {
				cfg.Peers = append(cfg.Peers, relay.Peer{})
				peer = &cfg.Peers[len(cfg.Peers)-1]
			}
			continue
		}
		key, value = strings.TrimSpace(key), strings.TrimSpace(value)
		switch key {
		case "PrivateKey":
			cfg.PrivateKey = value
		case "Address":
			cfg.Addresses = append(cfg.Addresses, value)
		case "DNS":
			cfg.DNS = append(cfg.DNS, value)
		case "PublicKey":
			peer.PublicKey = value
		case "Endpoint":
			peer.Endpoint = value
		case "AllowedIPs":
			peer.AllowedIPs = append(peer.AllowedIPs, value)
		}
	}
	return cfg
}

func start(t *testing.T) (*testpeer.Peer, *relay.Running) {
	t.Helper()
	peer, err := testpeer.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(peer.Close)
	running, err := relay.Start(confToConfig(t, peer.Conf))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(running.Close)
	return peer, running
}

func client(port int, pass string) *http.Client {
	proxy := &url.URL{Scheme: "http", Host: fmt.Sprintf("127.0.0.1:%d", port), User: url.UserPassword(relay.User, pass)}
	return &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{Proxy: http.ProxyURL(proxy), TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
}

func waitHandshake(t *testing.T, r *relay.Running) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for r.Tunnel.Handshake().IsZero() {
		if time.Now().After(deadline) {
			t.Fatal("相手と握手できませんでした")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func get(t *testing.T, c *http.Client, target string) (int, string) {
	t.Helper()
	res, err := c.Get(target)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(body)
}

func TestReachesSiteOnlyInsideVPN(t *testing.T) {
	peer, running := start(t)
	// 握手は通信を待たずに keepalive で始まる（つながったかを先に確かめられる）
	waitHandshake(t, running)
	c := client(running.Port, password)

	// VPN の中の DNS でだけ引ける名前で届く
	status, body := get(t, c, peer.SiteURL)
	if status != 200 || !strings.Contains(body, testpeer.SiteTitle) {
		t.Fatalf("名前で届きません: %d %s", status, body)
	}
	// IP でも届く
	if status, body = get(t, c, peer.SiteIPURL); status != 200 || !strings.Contains(body, testpeer.SiteTitle) {
		t.Fatalf("IP で届きません: %d %s", status, body)
	}
}

func TestConnectTunnelsToSiteInsideVPN(t *testing.T) {
	_, running := start(t)
	waitHandshake(t, running)
	// ブラウザの https・WebSocket と同じ CONNECT を手で送る
	conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", running.Port))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	auth := base64.StdEncoding.EncodeToString([]byte(relay.User + ":" + password))
	fmt.Fprintf(conn, "CONNECT %s:80 HTTP/1.1\r\nHost: %s:80\r\nProxy-Authorization: Basic %s\r\n\r\n", testpeer.SiteName, testpeer.SiteName, auth)
	reader := bufio.NewReader(conn)
	res, err := http.ReadResponse(reader, nil)
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("CONNECT が通りません: %v %v", res, err)
	}
	fmt.Fprintf(conn, "GET / HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", testpeer.SiteName)
	inner, err := http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(inner.Body)
	if !strings.Contains(string(body), testpeer.SiteTitle) {
		t.Fatalf("CONNECT の先がサイトではありません: %s", body)
	}
}

func TestRefusesWithoutPassword(t *testing.T) {
	peer, running := start(t)
	for _, pass := range []string{"", "wrong-password-000000"} {
		var c *http.Client
		if pass == "" {
			c = &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: http.ProxyURL(&url.URL{Scheme: "http", Host: fmt.Sprintf("127.0.0.1:%d", running.Port)})}}
		} else {
			c = client(running.Port, pass)
		}
		if status, _ := get(t, c, peer.SiteIPURL); status != http.StatusProxyAuthRequired {
			t.Fatalf("合言葉 %q で 407 になりません: %d", pass, status)
		}
	}
	// 状態の道も合言葉が要る
	res, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d%s", running.Port, relay.StatusPath))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusProxyAuthRequired {
		t.Fatalf("状態の道が合言葉なしで開きます: %d", res.StatusCode)
	}
}

func TestOutsideAllowedIPsGoesDirect(t *testing.T) {
	_, running := start(t)
	// AllowedIPs（10.77.0.0/24）の外の 127.0.0.1 はふつうの道で届く（お客さんの網あてだけ VPN に流す）
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "direct") }))
	defer site.Close()
	if status, body := get(t, client(running.Port, password), site.URL); status != 200 || body != "direct" {
		t.Fatalf("ふつうの道で届きません: %d %s", status, body)
	}
}

func TestStatusAndStop(t *testing.T) {
	_, running := start(t)
	waitHandshake(t, running)
	req, _ := http.NewRequest(http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d%s", running.Port, relay.StatusPath), nil)
	req.SetBasicAuth(relay.User, password)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var s relay.Status
	_ = json.NewDecoder(res.Body).Decode(&s)
	res.Body.Close()
	if s.Name != "test" || s.Handshake == 0 || s.Pid == 0 {
		t.Fatalf("状態が違います: %+v", s)
	}
	req, _ = http.NewRequest(http.MethodPost, fmt.Sprintf("http://127.0.0.1:%d%s", running.Port, relay.StopPath), nil)
	req.SetBasicAuth(relay.User, password)
	if res, err = http.DefaultClient.Do(req); err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	select {
	case <-running.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("止める合図で終わりません")
	}
}

func TestIdleEnds(t *testing.T) {
	_, running := start(t)
	done := make(chan struct{})
	go func() { running.WaitIdle(time.Second); close(done) }()
	select {
	case <-done:
	case <-time.After(15 * time.Second):
		t.Fatal("通信が無いのに終わりません")
	}
}

func TestRejectsBrokenConfig(t *testing.T) {
	cases := map[string]relay.Config{
		"相手が無い":    {Password: password, PrivateKey: base64.StdEncoding.EncodeToString(make([]byte, 32)), Addresses: []string{"10.0.0.2/32"}},
		"鍵の形が違う":   {Password: password, PrivateKey: "abc", Addresses: []string{"10.0.0.2/32"}, Peers: []relay.Peer{{}}},
		"合言葉が短い":   {Password: "short"},
		"入口に名前が無い": {Password: password, PrivateKey: base64.StdEncoding.EncodeToString(make([]byte, 32)), Addresses: []string{"10.0.0.2/32"}, Peers: []relay.Peer{{PublicKey: base64.StdEncoding.EncodeToString(make([]byte, 32)), Endpoint: ":51820", AllowedIPs: []string{"10.0.0.0/24"}}}},
	}
	for name, cfg := range cases {
		if _, err := relay.Start(cfg); err == nil {
			t.Errorf("%s: 始まってしまいました", name)
		}
	}
}

func TestProxyRequestsNeedProxyAuthorization(t *testing.T) {
	peer, running := start(t)
	waitHandshake(t, running)
	auth := "Basic " + base64.StdEncoding.EncodeToString([]byte(relay.User+":"+password))
	// 代理の要求に Authorization で合言葉を付けても通さない（サイト自身の Authorization と取り違えない）
	conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", running.Port))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fmt.Fprintf(conn, "GET %s HTTP/1.1\r\nHost: %s\r\nAuthorization: %s\r\nConnection: close\r\n\r\n", peer.SiteIPURL, testpeer.PeerIP, auth)
	res, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusProxyAuthRequired {
		t.Fatalf("Authorization だけの代理の要求が通りました: %d", res.StatusCode)
	}
	// サイト自身の Authorization は宛先へそのまま届き、中継口の合言葉（Proxy-Authorization）は届かない
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "%s|%s", r.Header.Get("Authorization"), r.Header.Get("Proxy-Authorization"))
	}))
	defer site.Close()
	req, _ := http.NewRequest(http.MethodGet, site.URL, nil)
	req.Header.Set("Authorization", "Bearer site-token")
	got, err := client(running.Port, password).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(got.Body)
	got.Body.Close()
	if string(body) != "Bearer site-token|" {
		t.Fatalf("宛先に届いた認証が違います: %q", body)
	}
}

func TestCloseTwiceAtOnce(t *testing.T) {
	_, running := start(t)
	// 止める合図が重なっても落ちない
	done := make(chan struct{})
	for i := 0; i < 4; i++ {
		go func() { running.Close(); done <- struct{}{} }()
	}
	for i := 0; i < 4; i++ {
		<-done
	}
}

func TestIdleEndsWithQuietConnect(t *testing.T) {
	_, running := start(t)
	waitHandshake(t, running)
	// CONNECT を開いたまま何も流さない（ブラウザが残す接続）。データが流れなければ無通信として終わる
	conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", running.Port))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	auth := base64.StdEncoding.EncodeToString([]byte(relay.User + ":" + password))
	fmt.Fprintf(conn, "CONNECT %s:80 HTTP/1.1\r\nHost: %s:80\r\nProxy-Authorization: Basic %s\r\n\r\n", testpeer.PeerIP, testpeer.PeerIP, auth)
	if res, err := http.ReadResponse(bufio.NewReader(conn), nil); err != nil || res.StatusCode != 200 {
		t.Fatalf("CONNECT が通りません: %v %v", res, err)
	}
	done := make(chan struct{})
	go func() { running.WaitIdle(time.Second); close(done) }()
	select {
	case <-done:
	case <-time.After(15 * time.Second):
		t.Fatal("開いたままの静かな CONNECT があると終わりません")
	}
}
