// Package testpeer は試しの WireGuard の相手。テストの中だけで使う（配布物には入らない）。
//
// 相手も OS ではなくプログラムの中（netstack）で張り、その中にだけ試しのサイト（HTTP）と DNS を置く。
// 127.0.0.1 の UDP で待つので、同じ PC の echo-net から「VPN の中にだけあるサイト」として届く。
package testpeer

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"

	"golang.org/x/crypto/curve25519"
	"golang.org/x/net/dns/dnsmessage"
	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

const (
	// PeerIP は相手の VPN の中の IP（サイトと DNS がここにある）
	PeerIP = "10.77.0.1"
	// ClientIP は echo 側に割り当てる IP
	ClientIP = "10.77.0.2"
	// SiteName は VPN の中の DNS でだけ引ける名前
	SiteName = "site.echo-vpn.test"
	// SiteTitle は試しのサイトのページの題
	SiteTitle = "VPN の中のサイト"
)

// Peer は動いている試しの相手。
type Peer struct {
	// Conf は echo 側の WireGuard の設定ファイル（wg-quick の形）
	Conf string
	// SiteURL は名前で開くサイトの URL（VPN の中の DNS で引く）
	SiteURL string
	// SiteIPURL は IP で開くサイトの URL
	SiteIPURL string
	dev       *device.Device
}

func keyPair() (private, public [32]byte, err error) {
	if _, err = rand.Read(private[:]); err != nil {
		return
	}
	private[0] &= 248
	private[31] = (private[31] & 127) | 64
	pub, err := curve25519.X25519(private[:], curve25519.Basepoint)
	copy(public[:], pub)
	return
}

func b64(k [32]byte) string { return base64.StdEncoding.EncodeToString(k[:]) }
func hx(k [32]byte) string  { return hex.EncodeToString(k[:]) }

// Start は相手を立てる。
func Start() (*Peer, error) {
	peerPriv, peerPub, err := keyPair()
	if err != nil {
		return nil, err
	}
	clientPriv, clientPub, err := keyPair()
	if err != nil {
		return nil, err
	}
	tdev, tnet, err := netstack.CreateNetTUN([]netip.Addr{netip.MustParseAddr(PeerIP)}, nil, 1420)
	if err != nil {
		return nil, err
	}
	dev := device.NewDevice(tdev, conn.NewDefaultBind(), device.NewLogger(device.LogLevelSilent, ""))
	// 127.0.0.1 の空いた UDP のポートを選ぶ（listen_port に入れる）
	probe, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		return nil, err
	}
	port := probe.LocalAddr().(*net.UDPAddr).Port
	probe.Close()
	uapi := fmt.Sprintf("private_key=%s\nlisten_port=%d\npublic_key=%s\nallowed_ip=%s/32\n", hx(peerPriv), port, hx(clientPub), ClientIP)
	if err := dev.IpcSet(uapi); err != nil {
		dev.Close()
		return nil, err
	}
	if err := dev.Up(); err != nil {
		dev.Close()
		return nil, err
	}

	ln, err := tnet.ListenTCP(&net.TCPAddr{IP: net.ParseIP(PeerIP), Port: 80})
	if err != nil {
		dev.Close()
		return nil, err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<!doctype html><html><head><meta charset=\"utf-8\"><title>%s</title></head><body><h1>VPN の中だけにあるサイト</h1><p id=\"host\">%s</p></body></html>", SiteTitle, r.Host)
	})
	go func() { _ = http.Serve(ln, mux) }()

	udp, err := tnet.ListenUDP(&net.UDPAddr{IP: net.ParseIP(PeerIP), Port: 53})
	if err != nil {
		dev.Close()
		return nil, err
	}
	go serveDNS(udp)

	conf := strings.Join([]string{
		"[Interface]",
		"PrivateKey = " + b64(clientPriv),
		"Address = " + ClientIP + "/32",
		"DNS = " + PeerIP,
		"",
		"[Peer]",
		"PublicKey = " + b64(peerPub),
		fmt.Sprintf("Endpoint = 127.0.0.1:%d", port),
		"AllowedIPs = 10.77.0.0/24",
		"",
	}, "\n")
	return &Peer{Conf: conf, SiteURL: "http://" + SiteName + "/", SiteIPURL: "http://" + PeerIP + "/", dev: dev}, nil
}

// Close は相手を閉じる。
func (p *Peer) Close() { p.dev.Close() }

// serveDNS は SiteName の A だけを答える小さな DNS（ほかの名前は「無い」）。
func serveDNS(c net.PacketConn) {
	buf := make([]byte, 1500)
	for {
		n, from, err := c.ReadFrom(buf)
		if err != nil {
			return
		}
		var p dnsmessage.Parser
		header, err := p.Start(buf[:n])
		if err != nil {
			continue
		}
		q, err := p.Question()
		if err != nil {
			continue
		}
		answer := dnsmessage.Message{
			Header:    dnsmessage.Header{ID: header.ID, Response: true, Authoritative: true, RecursionAvailable: true},
			Questions: []dnsmessage.Question{q},
		}
		name := strings.TrimSuffix(strings.ToLower(q.Name.String()), ".")
		switch {
		case name != SiteName:
			answer.Header.RCode = dnsmessage.RCodeNameError
		case q.Type == dnsmessage.TypeA:
			answer.Answers = []dnsmessage.Resource{{
				Header: dnsmessage.ResourceHeader{Name: q.Name, Type: dnsmessage.TypeA, Class: dnsmessage.ClassINET, TTL: 60},
				Body:   &dnsmessage.AResource{A: [4]byte{10, 77, 0, 1}},
			}}
		}
		out, err := answer.Pack()
		if err != nil {
			continue
		}
		_, _ = c.WriteTo(out, from)
	}
}
