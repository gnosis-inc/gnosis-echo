package relay_test

import (
	"bufio"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/gnosis-inc/gnosis-echo/packages/net/relay"
)

// 試験の中の偽の踏み台: この試験のプログラム自身を「コマンド」として起動し直すと、ssh -D の代わりに SOCKS5 を開く
// （手元の ssh・gcloud は使わない）。どの名前を頼まれても FAKE_SOCKS_TARGET へつなぎ、頼まれた宛先を FAKE_SOCKS_LOG に書く。
const helperEnv = "ECHO_NET_TEST_HELPER"

func TestMain(m *testing.M) {
	switch os.Getenv(helperEnv) {
	case "socks":
		fakeSocks(os.Args[len(os.Args)-1])
	case "fail":
		fmt.Fprintln(os.Stderr, "ERROR: (gcloud) 踏み台に入れません")
		os.Exit(3)
	case "progress", "progress-hang":
		// 認証のやり直しの代わり: 途中経過を 1 行出して、待ち時間（1 秒）より長くかかる
		fmt.Fprintln(os.Stderr, "認証をやり直しています")
		if os.Getenv(helperEnv) == "progress-hang" {
			time.Sleep(time.Minute)
			os.Exit(0)
		}
		time.Sleep(2500 * time.Millisecond)
		fakeSocks(os.Args[len(os.Args)-1])
	case "sleep":
		time.Sleep(time.Minute)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

var logMu sync.Mutex

func logLine(line string) {
	logMu.Lock()
	defer logMu.Unlock()
	f, err := os.OpenFile(os.Getenv("FAKE_SOCKS_LOG"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err == nil {
		fmt.Fprintln(f, line)
		f.Close()
	}
}

func fakeSocks(port string) {
	ln, err := net.Listen("tcp", "127.0.0.1:"+port)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	logLine(fmt.Sprintf("pid %d", os.Getpid()))
	for {
		c, err := ln.Accept()
		if err != nil {
			os.Exit(1)
		}
		go serveSocks(c)
	}
}

func serveSocks(c net.Conn) {
	defer c.Close()
	r := bufio.NewReader(c)
	head := make([]byte, 2)
	if _, err := io.ReadFull(r, head); err != nil || head[0] != 5 {
		return
	}
	if _, err := io.ReadFull(r, make([]byte, head[1])); err != nil {
		return
	}
	c.Write([]byte{5, 0})
	req := make([]byte, 4)
	if _, err := io.ReadFull(r, req); err != nil {
		return
	}
	var host string
	switch req[3] {
	case 1, 4:
		ip := make([]byte, map[byte]int{1: 4, 4: 16}[req[3]])
		io.ReadFull(r, ip)
		host = net.IP(ip).String()
	case 3:
		n, _ := r.ReadByte()
		name := make([]byte, n)
		io.ReadFull(r, name)
		host = string(name)
	}
	portBytes := make([]byte, 2)
	io.ReadFull(r, portBytes)
	logLine(net.JoinHostPort(host, strconv.Itoa(int(binary.BigEndian.Uint16(portBytes)))))
	up, err := net.Dial("tcp", os.Getenv("FAKE_SOCKS_TARGET"))
	if err != nil {
		c.Write([]byte{5, 5, 0, 1, 0, 0, 0, 0, 0, 0})
		return
	}
	defer up.Close()
	c.Write([]byte{5, 0, 0, 1, 0, 0, 0, 0, 0, 0})
	go io.Copy(up, r)
	io.Copy(c, up)
}

type fakeBastion struct {
	log  string
	site *httptest.Server
}

// lines は偽の踏み台に届いた宛先（と起動ごとの "pid N"）。
func (b fakeBastion) lines() []string {
	data, _ := os.ReadFile(b.log)
	return strings.Fields(strings.ReplaceAll(string(data), "pid ", "pid:"))
}

func startBastion(t *testing.T, mode string) fakeBastion {
	t.Helper()
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "via-bastion") }))
	t.Cleanup(site.Close)
	b := fakeBastion{log: filepath.Join(t.TempDir(), "socks.log"), site: site}
	t.Setenv(helperEnv, mode)
	t.Setenv("FAKE_SOCKS_LOG", b.log)
	t.Setenv("FAKE_SOCKS_TARGET", site.Listener.Addr().String())
	return b
}

func startCommand(t *testing.T, argv []string, direct ...string) *relay.Running {
	t.Helper()
	running, err := relay.Start(relay.Config{Name: "cmd", Kind: relay.KindCommand, Command: argv, Direct: direct, ReadyTimeoutSeconds: 10, Password: password})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(running.Close)
	return running
}

func connect(t *testing.T, port int, target string) int {
	t.Helper()
	conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	auth := base64.StdEncoding.EncodeToString([]byte(relay.User + ":" + password))
	fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\nProxy-Authorization: Basic %s\r\n\r\n", target, target, auth)
	res, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode
}

func contains(list []string, want string) bool {
	for _, l := range list {
		if l == want {
			return true
		}
	}
	return false
}

func TestCommandRelaysThroughSocksWithRemoteNames(t *testing.T) {
	b := startBastion(t, "socks")
	running := startCommand(t, []string{os.Args[0], "{port}"})
	// 手元では引けない名前でも届く（名前は踏み台の側で引く = socks5h）
	if status, body := get(t, client(running.Port, password), "http://site.example.test/"); status != 200 || body != "via-bastion" {
		t.Fatalf("踏み台を通って届きません: %d %s", status, body)
	}
	if status := connect(t, running.Port, "secure.example.test:443"); status != 200 {
		t.Fatalf("CONNECT が踏み台を通りません: %d", status)
	}
	got := b.lines()
	if !contains(got, "site.example.test:80") || !contains(got, "secure.example.test:443") {
		t.Fatalf("踏み台に名前のまま届いていません: %v", got)
	}
	req, _ := http.NewRequest(http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d%s", running.Port, relay.StatusPath), nil)
	req.SetBasicAuth(relay.User, password)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var s relay.Status
	_ = json.NewDecoder(res.Body).Decode(&s)
	res.Body.Close()
	if s.Kind != relay.KindCommand || !s.Ready || s.Handshake != 0 {
		t.Fatalf("状態が違います: %+v", s)
	}
}

func TestCommandRefusesInternalTargetsBeforeSocks(t *testing.T) {
	b := startBastion(t, "socks")
	running := startCommand(t, []string{os.Args[0], "{port}"})
	for _, target := range []string{"169.254.169.254:80", "10.0.0.1:443", "127.0.0.1:443", "[::1]:443", "[fe80::1]:443", "metadata.google.internal:443", "metadata:80", "localhost:443", "printer.local:443", "127.1:80", "2130706433:80", "0x7f.1:80", "instance-1:80", "0.1.2.3:80", "100.100.100.100:80"} {
		if status := connect(t, running.Port, target); status != http.StatusBadGateway {
			t.Errorf("%s が断られません: %d", target, status)
		}
	}
	for _, l := range b.lines() {
		if !strings.HasPrefix(l, "pid:") {
			t.Fatalf("内部の宛先が踏み台に送られました: %s", l)
		}
	}
}

func TestCommandDirectOnlyConnect443(t *testing.T) {
	b := startBastion(t, "socks")
	running := startCommand(t, []string{os.Args[0], "{port}"}, "login.example.test", "localhost")
	// 例外のホストでも 443 以外・CONNECT 以外は直接つながない（ここでは踏み台に送られるか、内部として断る）
	if status := connect(t, running.Port, "login.example.test:80"); status != 200 {
		t.Fatalf("443 以外が踏み台を通りません: %d", status)
	}
	if !contains(b.lines(), "login.example.test:80") {
		t.Fatalf("443 以外の例外のホストが直接つながりました: %v", b.lines())
	}
	if status, _ := get(t, client(running.Port, password), "http://login.example.test:443/"); status != 200 || !contains(b.lines(), "login.example.test:443") {
		t.Fatalf("CONNECT でない要求が踏み台を通りません: %d", status)
	}
	// CONNECT の 443 だけはこの PC から直接（443 を開けない手元では飛ばす）
	ln, err := net.Listen("tcp", "127.0.0.1:443")
	if err != nil {
		// mac は全部の宛先（:443）なら管理者でなくても開ける
		ln, err = net.Listen("tcp", ":443")
	}
	if err != nil {
		t.Skipf("443 番を開けないので直接の道は確かめません: %v", err)
	}
	defer ln.Close()
	go func() {
		if c, err := ln.Accept(); err == nil {
			c.Close()
		}
	}()
	if status := connect(t, running.Port, "localhost:443"); status != 200 {
		t.Fatalf("例外のホストが直接つながりません: %d", status)
	}
	if contains(b.lines(), "localhost:443") {
		t.Fatal("例外のホストが踏み台に送られました")
	}
}

func TestCommandEndsEarlyWithStderr(t *testing.T) {
	startBastion(t, "fail")
	_, err := relay.Start(relay.Config{Kind: relay.KindCommand, Command: []string{os.Args[0], "{port}"}, Password: password})
	if err == nil || !strings.Contains(err.Error(), "踏み台に入れません") || !strings.Contains(err.Error(), "exit status 3") {
		t.Fatalf("標準エラーの末尾が返りません: %v", err)
	}
}

func TestCommandReadyTimeout(t *testing.T) {
	startBastion(t, "sleep")
	start := time.Now()
	_, err := relay.Start(relay.Config{Kind: relay.KindCommand, Command: []string{os.Args[0], "{port}"}, ReadyTimeoutSeconds: 1, Password: password})
	if err == nil || !strings.Contains(err.Error(), "1 秒たっても") || time.Since(start) > 10*time.Second {
		t.Fatalf("待ちきれないコマンドで止まりません: %v", err)
	}
}

func TestCommandWaitsWhileItReportsProgress(t *testing.T) {
	startBastion(t, "progress")
	running, err := relay.Start(relay.Config{Kind: relay.KindCommand, Command: []string{os.Args[0], "{port}"}, ReadyTimeoutSeconds: 1, Password: password})
	if err != nil {
		t.Fatalf("途中経過を出しているコマンドを待たずに止めました: %v", err)
	}
	t.Cleanup(running.Close)
	if !running.Command.Ready() {
		t.Fatal("SOCKS につながりません")
	}
}

func TestCommandProgressThenSilenceTimesOut(t *testing.T) {
	startBastion(t, "progress-hang")
	start := time.Now()
	_, err := relay.Start(relay.Config{Kind: relay.KindCommand, Command: []string{os.Args[0], "{port}"}, ReadyTimeoutSeconds: 1, OutputGrace: 3 * time.Second, Password: password})
	if took := time.Since(start); err == nil || !strings.Contains(err.Error(), "認証をやり直しています") || took < 3*time.Second || took > 15*time.Second {
		t.Fatalf("途中経過のあと黙ったコマンドの止まり方が違います（%v）: %v", took, err)
	}
}

func TestCommandNeedsPortPlaceholder(t *testing.T) {
	for _, argv := range [][]string{nil, {"ssh", "-D", "1080", "bastion"}} {
		if _, err := relay.Start(relay.Config{Kind: relay.KindCommand, Command: argv, Password: password}); err == nil {
			t.Errorf("%v: 始まってしまいました", argv)
		}
	}

}

func TestCommandRestartsOnceWhenSocksDies(t *testing.T) {
	b := startBastion(t, "socks")
	running := startCommand(t, []string{os.Args[0], "{port}"})
	c := client(running.Port, password)
	if status, _ := get(t, c, "http://site.example.test/first"); status != 200 {
		t.Fatalf("届きません: %d", status)
	}
	// 踏み台が切れる（コマンドが終わる）
	for _, l := range b.lines() {
		if strings.HasPrefix(l, "pid:") {
			pid, _ := strconv.Atoi(strings.TrimPrefix(l, "pid:"))
			proc, _ := os.FindProcess(pid)
			_ = proc.Kill()
		}
	}
	deadline := time.Now().Add(10 * time.Second)
	for running.Command.Ready() {
		if time.Now().After(deadline) {
			t.Fatal("コマンドが終わったのに ready のままです")
		}
		time.Sleep(50 * time.Millisecond)
	}
	// 次の要求で 1 回だけ起動し直して届く
	if status, body := get(t, c, "http://site.example.test/again"); status != 200 || body != "via-bastion" {
		t.Fatalf("起動し直して届きません: %d %s", status, body)
	}
	starts := 0
	for _, l := range b.lines() {
		if strings.HasPrefix(l, "pid:") {
			starts++
		}
	}
	if starts != 2 {
		t.Fatalf("起動の回数が違います: %d %v", starts, b.lines())
	}
}

func TestCommandCloseStopsProcessGroup(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("プロセスグループは mac・Linux で確かめる")
	}
	b := startBastion(t, "socks")
	// シェルの子（孫）が SOCKS を開く。グループごと止めなければ孫が残る
	running := startCommand(t, []string{"/bin/sh", "-c", fmt.Sprintf("'%s' {port} & wait", os.Args[0])})
	var pid int
	for _, l := range b.lines() {
		if strings.HasPrefix(l, "pid:") {
			pid, _ = strconv.Atoi(strings.TrimPrefix(l, "pid:"))
		}
	}
	if pid == 0 {
		t.Fatalf("孫の pid がありません: %v", b.lines())
	}
	running.Close()
	deadline := time.Now().Add(10 * time.Second)
	proc, _ := os.FindProcess(pid)
	for proc.Signal(syscall.Signal(0)) == nil {
		if time.Now().After(deadline) {
			t.Fatal("止めたのに孫のコマンドが残っています")
		}
		time.Sleep(50 * time.Millisecond)
	}
}
