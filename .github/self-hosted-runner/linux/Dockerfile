FROM ubuntu:24.04

ARG TARGETARCH
ARG VERSION=2.339.1
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git gh jq sudo unzip xz-utils zip build-essential \
    libicu74 libssl3t64 libkrb5-3 zlib1g liblttng-ust1t64 xvfb fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -s /bin/bash gnosis-runner \
    && echo 'gnosis-runner ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/gnosis-runner

WORKDIR /home/gnosis-runner/actions-runner
# actions/runner v2.339.1 のリリースにある SHA-256 と照合する
RUN case "$TARGETARCH" in \
      arm64) arch=arm64; sha=e281e58381a03c67a5f4387b0323ac57c879e24872a46e14570b1ef0690f49d0 ;; \
      amd64) arch=x64; sha=54f810059f43463d2caf9d57fec2fc04fab8f57fd207c6d77be57ff7f07ba11f ;; \
      *) exit 1 ;; \
    esac \
    && curl -fsSL "https://github.com/actions/runner/releases/download/v$VERSION/actions-runner-linux-$arch-$VERSION.tar.gz" -o /tmp/runner.tar.gz \
    && echo "$sha  /tmp/runner.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/runner.tar.gz && rm /tmp/runner.tar.gz \
    && chown -R gnosis-runner:gnosis-runner .

COPY --chown=gnosis-runner:gnosis-runner --chmod=700 cleanup.sh hooks/cleanup.sh
RUN echo 'ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/home/gnosis-runner/actions-runner/hooks/cleanup.sh' > .env \
    && chown gnosis-runner:gnosis-runner .env
# ARM64 のネイティブ部品と Electron（Chromium の依存だけでは GTK 3 が入らない）。
RUN apt-get update && apt-get install -y --no-install-recommends python3 pkg-config libudev-dev libgtk-3-0t64 \
    && rm -rf /var/lib/apt/lists/*
USER gnosis-runner
# 初回は setup.sh が別プロセスで登録するまで待つ。再起動時はそのまま接続する
CMD ["bash", "-c", "while [ ! -f .configured ]; do sleep 1; done; exec ./run.sh"]
