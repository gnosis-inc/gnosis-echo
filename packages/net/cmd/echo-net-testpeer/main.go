// echo-net-testpeer: テストの中で使う試しの WireGuard の相手（配布物には入らない）。
//
// 起動すると標準出力に {"conf": "<echo 側の WireGuard の設定>", "siteUrl": "...", "siteIpUrl": "..."} を 1 行出し、
// 標準入力が閉じるまで動く（テストのプロセスが終われば一緒に終わる）。
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"

	"github.com/gnosis-inc/gnosis-echo/packages/net/testpeer"
)

func main() {
	peer, err := testpeer.Start()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	defer peer.Close()
	_ = json.NewEncoder(os.Stdout).Encode(map[string]string{"conf": peer.Conf, "siteUrl": peer.SiteURL, "siteIpUrl": peer.SiteIPURL})
	_, _ = io.Copy(io.Discard, os.Stdin)
}
