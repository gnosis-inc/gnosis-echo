package relay

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/proxy"
)

// DefaultReady はコマンドの SOCKS が開くのを待つ長さ（秒。IAP・SSH の認証に数十秒かかることがある）。
const DefaultReady = 60

// コマンドが標準エラーに途中経過を出している間は、ready を過ぎても待つ（認証のやり直しなどの途中で止めると、
// 起動し直すたびに認証も最初からになって終わらない。コマンドが最後に出す直し方も見せられない）。
const (
	// outputGrace は最後の出力から、次の出力か SOCKS を待つ長さ。
	outputGrace = 90 * time.Second
	// MaxOutputWait は出力が続くときに、起動から待つ上限（ready のほうが長ければ ready）。core の net-relay.ts の MAX_OUTPUT_WAIT_S と同じ。
	MaxOutputWait = 180 * time.Second
)

// PortPlaceholder は Config.Command の中で、echo-net が選んだ空きポートに置き換える文字。
const PortPlaceholder = "{port}"

// Command は「コマンドで開く中継」: 指定のコマンドを子として起動し、それが 127.0.0.1 に開く SOCKS5 を上流にする。
// 名前は相手側で引く（socks5h）。上流が使えないときは中継口がエラーを返し、直接つなぐことには切り替えない
// （Direct のホストの CONNECT 443 だけが例外）。
type Command struct {
	argv   []string
	direct map[string]bool
	ready  time.Duration
	grace  time.Duration
	local  net.Dialer

	// spawn は起動し直しを 1 つずつにする（待つ間も Ready・Dial が止まらないよう、状態の mu とは分ける）
	spawn sync.Mutex
	mu    sync.Mutex
	proc  *exec.Cmd
	port  int
	gen   int
	ended chan struct{}
	shut  bool
	// starting は起動して SOCKS を待っている途中のコマンド（その間に Close されても残さないため）
	starting      *exec.Cmd
	startingEnded chan struct{}
	// failed は最後に起動し直せなかった時刻と理由（続けて失敗する通信のたびに待たせない）
	failedAt time.Time
	failed   error
}

// retryAfter は起動し直しに失敗してから、次に試すまでの間。
const retryAfter = 15 * time.Second

// StartCommand はコマンドを起動し、SOCKS が受け付けるまで待つ。先に終わったら、標準エラーの末尾を付けて返す。
func StartCommand(cfg Config) (*Command, error) {
	if len(cfg.Command) == 0 {
		return nil, errors.New("起動するコマンドがありません")
	}
	if !strings.Contains(strings.Join(cfg.Command, "\x00"), PortPlaceholder) {
		return nil, fmt.Errorf("コマンドに %s がありません（SOCKS を開くポートを echo-net が決めて入れます）", PortPlaceholder)
	}
	ready := cfg.ReadyTimeoutSeconds
	if ready <= 0 {
		ready = DefaultReady
	}
	grace := cfg.OutputGrace
	if grace <= 0 {
		grace = outputGrace
	}
	c := &Command{argv: cfg.Command, direct: map[string]bool{}, ready: time.Duration(ready) * time.Second, grace: grace, local: net.Dialer{Timeout: 30 * time.Second}}
	for _, h := range cfg.Direct {
		c.direct[normalHost(h)] = true
	}
	if err := c.restart(0); err != nil {
		return nil, err
	}
	return c, nil
}

func normalHost(h string) string {
	return strings.TrimSuffix(strings.ToLower(strings.Trim(h, "[]")), ".")
}

// Program は記録に出してよい呼び名（実行ファイルの名前だけ。引数は出さない）。
func (c *Command) Program() string { return filepath.Base(c.argv[0]) }

func freePort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port, nil
}

func accepting(port int) bool {
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), time.Second)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

// restart は今のコマンドを止めて起動し直す。seen は呼ぶ側が見た世代で、その間にほかが起動し直していれば何もしない
// （同時に失敗した通信が、それぞれ起動し直さないため）。
func (c *Command) restart(seen int) error {
	c.spawn.Lock()
	defer c.spawn.Unlock()
	c.mu.Lock()
	if c.shut {
		c.mu.Unlock()
		return errors.New("中継は止まっています")
	}
	if c.gen != seen {
		c.mu.Unlock()
		return nil
	}
	if c.failed != nil && time.Since(c.failedAt) < retryAfter {
		err := c.failed
		c.mu.Unlock()
		return err
	}
	c.mu.Unlock()
	err := c.launch()
	if err != nil {
		c.mu.Lock()
		c.failed, c.failedAt = err, time.Now()
		c.mu.Unlock()
	}
	return err
}

// launch は今のコマンドを止めて、新しく起動する（spawn を持って呼ぶ）。
func (c *Command) launch() error {
	c.mu.Lock()
	old, oldEnded := c.proc, c.ended
	c.mu.Unlock()
	if old != nil {
		stopGroup(old, oldEnded)
	}

	port, err := freePort()
	if err != nil {
		return err
	}
	argv := make([]string, len(c.argv))
	for i, a := range c.argv {
		argv[i] = strings.ReplaceAll(a, PortPlaceholder, strconv.Itoa(port))
	}
	stderr := &tail{max: 2048}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Stderr = stderr
	setGroup(cmd)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("コマンド（%s）を起動できません: %w", c.Program(), err)
	}
	ended := make(chan struct{})
	go func() { _ = cmd.Wait(); close(ended) }()
	c.mu.Lock()
	c.starting, c.startingEnded = cmd, ended
	shut := c.shut
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.starting, c.startingEnded = nil, nil
		c.mu.Unlock()
	}()
	if shut {
		stopGroup(cmd, ended)
		return errors.New("中継は止まっています")
	}

	started := time.Now()
	for !accepting(port) {
		select {
		case <-ended:
			return fmt.Errorf("コマンド（%s）が SOCKS を開く前に終わりました（%s）%s", c.Program(), cmd.ProcessState, stderr.suffix())
		case <-time.After(200 * time.Millisecond):
		}
		if time.Now().After(c.deadline(started, stderr.lastWrite())) {
			stopGroup(cmd, ended)
			return fmt.Errorf("コマンド（%s）が %d 秒たっても SOCKS を開きません%s", c.Program(), int(time.Since(started).Seconds()), stderr.suffix())
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.shut {
		stopGroup(cmd, ended)
		return errors.New("中継は止まっています")
	}
	c.proc, c.port, c.ended = cmd, port, ended
	c.gen++
	c.failed = nil
	return nil
}

// deadline は SOCKS を待つのをやめる時刻。wrote はコマンドが最後に標準エラーへ書いた時刻（まだなら zero）。
func (c *Command) deadline(started, wrote time.Time) time.Time {
	ready := started.Add(c.ready)
	if wrote.IsZero() {
		return ready
	}
	until := wrote.Add(c.grace)
	if limit := started.Add(MaxOutputWait); until.After(limit) {
		until = limit
	}
	if until.After(ready) {
		return until
	}
	return ready
}

func (c *Command) current() (port, gen int, alive bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.ended == nil {
		return c.port, c.gen, false
	}
	select {
	case <-c.ended:
		return c.port, c.gen, false
	default:
		return c.port, c.gen, true
	}
}

// Ready は子のコマンドが生きていて、その SOCKS に TCP でつながるか。
func (c *Command) Ready() bool {
	port, _, alive := c.current()
	return alive && accepting(port)
}

var (
	// 0.0.0.0/8（「この網」。0.0.0.0 以外も手元の機械を指すことがある）と 100.64.0.0/10（通信事業者・踏み台の側の内部の網）
	thisNetwork = netip.MustParsePrefix("0.0.0.0/8")
	sharedSpace = netip.MustParsePrefix("100.64.0.0/10")
)

// refuseInternal は上流へ送る前に、踏み台の中（メタデータ・内部の網）を指す宛先を断る。
// 名前は相手側で引くので、名前が内部の IP になるものまでは止められない（IP の書き方と内部の名前だけを見る）。
func refuseInternal(host string) error {
	if ip, err := netip.ParseAddr(host); err == nil {
		ip = ip.Unmap()
		if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsPrivate() || ip.IsUnspecified() || ip.IsMulticast() || ip.IsInterfaceLocalMulticast() || thisNetwork.Contains(ip) || sharedSpace.Contains(ip) {
			return fmt.Errorf("内部の宛先（%s）へは中継しません", host)
		}
		return nil
	}
	last := host[strings.LastIndex(host, ".")+1:]
	// 点の無い名前（metadata・instance-1 など）は、踏み台の側の検索ドメインで内部のホストになる
	if !strings.Contains(host, ".") || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".local") {
		return fmt.Errorf("内部の宛先（%s）へは中継しません", host)
	}
	// 127.1・2130706433・0x7f.1 のような IP の別の書き方（相手側の名前引きが IP として読む）。数字だけの最上位の名前は無い
	if _, err := strconv.ParseUint(last, 0, 64); err == nil || strings.HasPrefix(last, "0x") {
		return fmt.Errorf("IP の書き方として読めない宛先（%s）へは中継しません", host)
	}
	return nil
}

// Dial は宛先へつなぐ。Direct のホストの CONNECT 443 だけはこの PC から直接、ほかは子のコマンドの SOCKS を通す。
// SOCKS につながらなければ（コマンドが落ちた・切れた）、1 回だけ起動し直してもう一度試す。
func (c *Command) Dial(ctx context.Context, address string, connect bool) (net.Conn, error) {
	host, portText, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	host = normalHost(host)
	port, err := strconv.Atoi(portText)
	if err != nil || port <= 0 || port > 65535 {
		return nil, fmt.Errorf("ポート（%s）を読めません", portText)
	}
	if connect && port == 443 && c.direct[host] {
		return c.local.DialContext(ctx, "tcp", net.JoinHostPort(host, portText))
	}
	if err := refuseInternal(host); err != nil {
		return nil, err
	}
	target := net.JoinHostPort(host, portText)
	socksPort, gen, alive := c.current()
	conn, err := c.socks(ctx, socksPort, target)
	if err == nil {
		return conn, nil
	}
	// SOCKS は答えた（宛先に届かなかった）なら、起動し直しても変わらない
	if alive && accepting(socksPort) {
		return nil, err
	}
	if rerr := c.restart(gen); rerr != nil {
		return nil, fmt.Errorf("中継のコマンドにつながりません: %w", rerr)
	}
	socksPort, _, _ = c.current()
	return c.socks(ctx, socksPort, target)
}

func (c *Command) socks(ctx context.Context, port int, target string) (net.Conn, error) {
	d, err := proxy.SOCKS5("tcp", fmt.Sprintf("127.0.0.1:%d", port), nil, &net.Dialer{Timeout: 10 * time.Second})
	if err != nil {
		return nil, err
	}
	// 名前のままの宛先を渡す（x/net の SOCKS5 は名前を手元で引かずに送る = socks5h）
	return d.(proxy.ContextDialer).DialContext(ctx, "tcp", target)
}

// Close は子のコマンドをプロセスグループごと止める（何度呼んでもよい）。
func (c *Command) Close() {
	c.mu.Lock()
	c.shut = true
	cmd, ended := c.proc, c.ended
	starting, startingEnded := c.starting, c.startingEnded
	c.mu.Unlock()
	if cmd != nil {
		stopGroup(cmd, ended)
	}
	if starting != nil {
		stopGroup(starting, startingEnded)
	}
}

// stopGroup は止める合図を送り、3 秒で終わらなければ強く止める。
func stopGroup(cmd *exec.Cmd, ended chan struct{}) {
	terminateGroup(cmd)
	select {
	case <-ended:
		return
	case <-time.After(3 * time.Second):
	}
	killGroup(cmd)
	select {
	case <-ended:
	case <-time.After(3 * time.Second):
	}
}

// tail は標準エラーの末尾だけを持つ（失敗の理由に付ける）。
type tail struct {
	mu  sync.Mutex
	max int
	buf []byte
	at  time.Time
}

func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.at = time.Now()
	t.buf = append(t.buf, p...)
	if len(t.buf) > t.max {
		t.buf = t.buf[len(t.buf)-t.max:]
	}
	return len(p), nil
}

// lastWrite は最後に書かれた時刻（まだなら zero）。
func (t *tail) lastWrite() time.Time {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.at
}

// suffix は末尾の数行（300 文字まで）を「: 」付きで返す。無ければ空。
func (t *tail) suffix() string {
	t.mu.Lock()
	text := strings.TrimSpace(strings.ToValidUTF8(string(t.buf), ""))
	t.mu.Unlock()
	if r := []rune(text); len(r) > 300 {
		text = "…" + string(r[len(r)-300:])
	}
	if text == "" {
		return ""
	}
	return ": " + strings.Join(strings.Fields(text), " ")
}
