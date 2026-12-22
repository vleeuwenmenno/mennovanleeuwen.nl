# syntax=docker/dockerfile:1

# The artifact viewer for Agents (README "Looking at artifacts"): headless Chromium and a small Node
# server on a Unix socket. It is a separate image from the site's and only runs with
# COMPOSE_PROFILES=browser (compose.yml).
FROM node:24-trixie-slim
# Chromium's headless shell, the build pinned by this playwright-core version (amd64 and arm64), with
# the Debian libraries and fonts it needs. Playwright itself is only the installer: server.ts speaks
# the DevTools protocol over a pipe and needs no npm package.
ARG PLAYWRIGHT_VERSION=1.66.1
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
RUN npx -y "playwright-core@$PLAYWRIGHT_VERSION" install --with-deps --only-shell chromium \
 && apt-get update \
 && apt-get install -y --no-install-recommends fonts-dejavu-core fonts-liberation fonts-noto-color-emoji tini \
 && rm -rf /var/lib/apt/lists/* /root/.npm \
 && shell="$(find /opt/browsers -type f \( -name chrome-headless-shell -o -name headless_shell \) | head -n 1)" \
 && test -n "$shell" && ln -s "$shell" /usr/local/bin/headless_shell
COPY server.ts /opt/browser/server.ts
# Its own user (the site's is 1000, the runner's 10001). /run/browser holds the socket, on a volume
# shared with the site; /tmp is a tmpfs in compose.yml (each view's profile, removed after it).
RUN useradd --uid 10002 --no-create-home --shell /usr/sbin/nologin browser \
 && mkdir -p /run/browser \
 && chown browser:browser /run/browser \
 && chmod 0755 /run/browser
USER browser
ENV BROWSER_SOCKET=/run/browser/browser.sock
# tini reaps the browser processes each view leaves behind.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/browser/server.ts"]
