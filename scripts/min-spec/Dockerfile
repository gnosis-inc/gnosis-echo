# 最低動作スペックを測る入れ物（scripts/min-spec/run.sh が使う）。今のコミットの中身を Linux で組み立て、
# 本物のアプリ（Electron）と、アプリが流すテストのブラウザ（Chromium）が動く状態にする
FROM node:22-bookworm
RUN apt-get update && apt-get install -y xvfb procps git libgtk-3-0 libnss3 libxss1 libasound2 libgbm1 libnotify4 libsecret-1-0 xdg-utils \
  && rm -rf /var/lib/apt/lists/*
ARG GO_VERSION=1.26.0
RUN arch=$(dpkg --print-architecture) && curl -fsSL "https://go.dev/dl/go${GO_VERSION}.linux-${arch}.tar.gz" | tar -C /usr/local -xz
ENV PATH=/usr/local/go/bin:$PATH LC_ALL=C.UTF-8 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY repo /repo
WORKDIR /repo
# echo-test/desktop は git のリポジトリを前提にする（試験のテスト先を git で作る）
RUN git init -q && git add -A && git -c user.email=min-spec@localhost -c user.name=min-spec commit -qm snapshot
RUN npm ci && npx playwright install --with-deps chromium && node node_modules/electron/install.js
RUN npm run build && npm run build -w @gnosis-echo/desktop
# アプリは root では sandbox を外さないと動かないので node ユーザーで動かす。sandbox は SUID の chrome-sandbox に頼る（CI と同じ #709）
RUN chown -R node:node /repo /ms-playwright \
  && chown root:root node_modules/electron/dist/chrome-sandbox && chmod 4755 node_modules/electron/dist/chrome-sandbox \
  && mkdir /out && chown node /out
COPY measure.sh /measure.sh
