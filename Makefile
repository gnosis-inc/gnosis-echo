# 配布パッケージを手元で作る（apps/desktop/release/ に出る。未署名・更新の配信先なし）。
# Windows 版・Linux 版は mac からも作れる。中身は apps/desktop/scripts/package-for.mjs
.PHONY: package-win package-mac package-linux package-linux-arm64 package-all

package-win:
	node apps/desktop/scripts/package-for.mjs win

package-mac:
	node apps/desktop/scripts/package-for.mjs mac

package-linux:
	node apps/desktop/scripts/package-for.mjs linux

package-linux-arm64:
	node apps/desktop/scripts/package-for.mjs linux arm64

package-all: package-mac package-win package-linux
