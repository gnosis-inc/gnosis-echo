// Package relay は echo-net の中身。WireGuard を OS ではなくこのプログラムの中（gVisor の netstack）で張り、
// 127.0.0.1 にだけ開く合言葉つきの HTTP プロキシ（中継口）から、VPN の中へ通信を流す。
//
// OS の VPN・経路・DNS には触らない（管理者権限が要らず、ほかのアプリに影響しない）。
package relay

import (
	"bufio"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

// Peer は WireGuard の相手 1 つ（設定ファイルの [Peer]）。
type Peer struct {
	PublicKey    string   `json:"publicKey"`
	PresharedKey string   `json:"presharedKey,omitempty"`
	Endpoint     string   `json:"endpoint"`
	AllowedIPs   []string `json:"allowedIPs"`
	// Keepalive は秒。0 なら DefaultKeepalive（起動してすぐ握手を始め、NAT の対応を切らさないため）
	Keepalive int `json:"keepalive,omitempty"`
}

// Config は echo-net が標準入力で受け取る中身。鍵は base64（WireGuard の設定ファイルと同じ形）。
type Config struct {
	// Name は接続の名前（状態の返事に載せるだけ）
	Name string `json:"name"`
	// Kind は接続の種類。空か KindWireGuard なら WireGuard（下の鍵など）、KindCommand ならコマンドで開く中継（Command など）
	Kind       string   `json:"kind,omitempty"`
	PrivateKey string   `json:"privateKey"`
	Addresses  []string `json:"addresses"`
	DNS        []string `json:"dns,omitempty"`
	MTU        int      `json:"mtu,omitempty"`
	Peers      []Peer   `json:"peers"`
	// Password は中継口の合言葉（Basic 認証の echo:<Password>）。呼ぶ側が接続ごとに使い捨てで作る
	Password string `json:"password"`
	// IdleSeconds だけ通信が無ければ終わる。0 なら DefaultIdle
	IdleSeconds int `json:"idleSeconds,omitempty"`

	// Command は起動するコマンド（argv。シェルは通さない）。どこかに {port} を書き、echo-net が選んだ空きポートに置き換える。
	// そのポートの 127.0.0.1 にコマンドが SOCKS5 を開く（ssh -D・gcloud compute ssh --tunnel-through-iap -- -D など）
	Command []string `json:"command,omitempty"`
	// Direct は上流を通さずこの PC から直接つなぐホスト（完全一致。CONNECT の 443 番だけ）
	Direct []string `json:"direct,omitempty"`
	// ReadyTimeoutSeconds だけ SOCKS が開くのを待つ。0 なら DefaultReady
	ReadyTimeoutSeconds int `json:"readyTimeoutSeconds,omitempty"`
	// OutputGrace はコマンドの最後の出力から待つ長さ（試験が短くする。0 なら outputGrace）
	OutputGrace time.Duration `json:"-"`
}

// 接続の種類（Config.Kind）
const (
	KindWireGuard = "wireguard"
	KindCommand   = "command"
)

const (
	DefaultKeepalive = 25
	DefaultMTU       = 1420
	DefaultIdle      = 15 * 60
)

// Tunnel は張った WireGuard 1 本。
type Tunnel struct {
	dev     *device.Device
	Net     *netstack.Net
	allowed []netip.Prefix
	dns     []netip.Addr
}

func decodeKey(text, what string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(text))
	if err != nil || len(raw) != 32 {
		return "", fmt.Errorf("%s が WireGuard の鍵の形ではありません", what)
	}
	return hex.EncodeToString(raw), nil
}

// parseAddress は "10.0.0.2/32" も "10.0.0.2" も受ける。
func parseAddress(text string) (netip.Addr, error) {
	text = strings.TrimSpace(text)
	if p, err := netip.ParsePrefix(text); err == nil {
		return p.Addr(), nil
	}
	return netip.ParseAddr(text)
}

// resolveEndpoint は相手の入口（名前:ポート）を IP:ポートにする。wireguard-go は名前を受けない。
func resolveEndpoint(endpoint string) (string, error) {
	host, _, err := net.SplitHostPort(strings.TrimSpace(endpoint))
	if err != nil || host == "" {
		return "", fmt.Errorf("相手の入口（%s）は「名前か IP:ポート」の形です", endpoint)
	}
	addr, err := net.ResolveUDPAddr("udp", strings.TrimSpace(endpoint))
	if err != nil {
		return "", fmt.Errorf("相手の入口（%s）を引けません: %w", endpoint, err)
	}
	ip, ok := netip.AddrFromSlice(addr.IP)
	if !ok || addr.Port == 0 {
		return "", fmt.Errorf("相手の入口（%s）を引けません", endpoint)
	}
	return netip.AddrPortFrom(ip.Unmap(), uint16(addr.Port)).String(), nil
}

// StartTunnel は WireGuard を張る。相手との握手は keepalive で始まる（返事を待たずに返る。Handshake で見る）。
func StartTunnel(cfg Config) (*Tunnel, error) {
	if len(cfg.Peers) == 0 {
		return nil, errors.New("相手（[Peer]）がありません")
	}
	private, err := decodeKey(cfg.PrivateKey, "PrivateKey")
	if err != nil {
		return nil, err
	}
	var locals []netip.Addr
	for _, a := range cfg.Addresses {
		addr, err := parseAddress(a)
		if err != nil {
			return nil, fmt.Errorf("Address（%s）を読めません", a)
		}
		locals = append(locals, addr)
	}
	if len(locals) == 0 {
		return nil, errors.New("Address がありません")
	}
	var dns []netip.Addr
	for _, d := range cfg.DNS {
		addr, err := netip.ParseAddr(strings.TrimSpace(d))
		if err != nil {
			return nil, fmt.Errorf("DNS（%s）を読めません", d)
		}
		dns = append(dns, addr)
	}
	mtu := cfg.MTU
	if mtu <= 0 {
		mtu = DefaultMTU
	}

	var uapi strings.Builder
	fmt.Fprintf(&uapi, "private_key=%s\n", private)
	var allowed []netip.Prefix
	for i, p := range cfg.Peers {
		public, err := decodeKey(p.PublicKey, fmt.Sprintf("相手 %d の PublicKey", i+1))
		if err != nil {
			return nil, err
		}
		fmt.Fprintf(&uapi, "public_key=%s\n", public)
		if p.PresharedKey != "" {
			psk, err := decodeKey(p.PresharedKey, fmt.Sprintf("相手 %d の PresharedKey", i+1))
			if err != nil {
				return nil, err
			}
			fmt.Fprintf(&uapi, "preshared_key=%s\n", psk)
		}
		if p.Endpoint == "" {
			return nil, fmt.Errorf("相手 %d の Endpoint がありません", i+1)
		}
		endpoint, err := resolveEndpoint(p.Endpoint)
		if err != nil {
			return nil, err
		}
		fmt.Fprintf(&uapi, "endpoint=%s\n", endpoint)
		keepalive := p.Keepalive
		if keepalive <= 0 {
			keepalive = DefaultKeepalive
		}
		fmt.Fprintf(&uapi, "persistent_keepalive_interval=%d\n", keepalive)
		for _, a := range p.AllowedIPs {
			prefix, err := netip.ParsePrefix(strings.TrimSpace(a))
			if err != nil {
				return nil, fmt.Errorf("相手 %d の AllowedIPs（%s）を読めません", i+1, a)
			}
			allowed = append(allowed, prefix.Masked())
			fmt.Fprintf(&uapi, "allowed_ip=%s\n", prefix.Masked())
		}
	}

	tdev, tnet, err := netstack.CreateNetTUN(locals, dns, mtu)
	if err != nil {
		return nil, fmt.Errorf("プログラムの中の網を作れません: %w", err)
	}
	dev := device.NewDevice(tdev, conn.NewDefaultBind(), device.NewLogger(device.LogLevelSilent, ""))
	// 先に上げておく。上がっている間に keepalive を入れると、すぐ 1 つ送られて握手が始まる
	if err := dev.Up(); err != nil {
		dev.Close()
		return nil, fmt.Errorf("WireGuard を始められません: %w", err)
	}
	if err := dev.IpcSet(uapi.String()); err != nil {
		dev.Close()
		return nil, fmt.Errorf("WireGuard の設定を入れられません: %w", err)
	}
	return &Tunnel{dev: dev, Net: tnet, allowed: allowed, dns: dns}, nil
}

// Handshake は相手と最後に握手した時刻（どの相手でも一番新しいもの）。まだなら 0。
func (t *Tunnel) Handshake() time.Time {
	text, err := t.dev.IpcGet()
	if err != nil {
		return time.Time{}
	}
	var latest time.Time
	scanner := bufio.NewScanner(strings.NewReader(text))
	for scanner.Scan() {
		key, value, ok := strings.Cut(scanner.Text(), "=")
		if !ok || key != "last_handshake_time_sec" {
			continue
		}
		sec, err := strconv.ParseInt(value, 10, 64)
		if err != nil || sec == 0 {
			continue
		}
		if at := time.Unix(sec, 0); at.After(latest) {
			latest = at
		}
	}
	return latest
}

// InTunnel はその IP あての通信を VPN に流すか（AllowedIPs の中か）。
func (t *Tunnel) InTunnel(ip netip.Addr) bool {
	ip = ip.Unmap()
	for _, p := range t.allowed {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// HasDNS は VPN の中の DNS があるか。
func (t *Tunnel) HasDNS() bool { return len(t.dns) > 0 }

// Close は WireGuard を閉じる。
func (t *Tunnel) Close() { t.dev.Close() }
