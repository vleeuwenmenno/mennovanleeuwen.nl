#!/bin/bash
# Tries the app in a container with its own display, session bus, sound and fake server:
#
#   docker build -t mvl-agents-desktop-test desktop/test
#   docker run --rm -u 0 --shm-size=1g --tmpfs /tmp:exec --add-host mvl.test:127.0.0.1 --add-host artifacts.test:127.0.0.1 \
#     --add-host other.test:127.0.0.1 -v "$PWD:$PWD:ro" -v <node_modules>:<node_modules>:ro \
#     -v <app>:/app/mvl-agents:ro -v <folder>:/out -w "$PWD" mvl-agents-desktop-test desktop/test/run.sh
#
# The app has to be built with `--features e2e`. Screenshots and results go to /out.
set -u
export HOME=/tmp/home OUT=/out XDG_RUNTIME_DIR=/tmp/run XDG_CURRENT_DESKTOP=test LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1
mkdir -p $HOME/.local/bin $XDG_RUNTIME_DIR /tmp/certs && chmod 700 $XDG_RUNTIME_DIR
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=mvl-test-ca -keyout /tmp/certs/ca.key -out /tmp/certs/ca.pem -addext basicConstraints=critical,CA:TRUE 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj /CN=mvl.test -keyout /tmp/certs/key.pem -out /tmp/certs/csr.pem 2>/dev/null
openssl x509 -req -in /tmp/certs/csr.pem -CA /tmp/certs/ca.pem -CAkey /tmp/certs/ca.key -days 2 -out /tmp/certs/cert.pem \
  -extfile <(printf 'subjectAltName=DNS:mvl.test,DNS:artifacts.test,DNS:other.test\nextendedKeyUsage=serverAuth') 2>/dev/null
if [ -d /etc/ca-certificates/trust-source ]; then cp /tmp/certs/ca.pem /etc/ca-certificates/trust-source/anchors/mvl.pem && update-ca-trust
elif [ -d /etc/pki/ca-trust ]; then cp /tmp/certs/ca.pem /etc/pki/ca-trust/source/anchors/mvl.pem && update-ca-trust
else cp /tmp/certs/ca.pem /usr/local/share/ca-certificates/mvl.crt && update-ca-certificates >/dev/null; fi

chmod -R a+rX /tmp/certs && chown -R 1000 $HOME $XDG_RUNTIME_DIR
cat > /tmp/inner.sh <<'INNER'
# "The browser": follows the sign-in like a person would, and presses the page's button.
cat > $HOME/.local/bin/fake-browser <<'B'
#!/bin/bash
echo "$1" >> /out/browser.log
case "$1" in https://mvl.test/api/auth/app/start*)
  curl -sL -c /tmp/jar -b /tmp/jar "$1" > /out/signin.html
  link=$(grep -o 'href="nl.mvlos[^"]*"' /out/signin.html | sed 's/href="//;s/"$//;s/&\(amp\|#38\);/\&/g')
  xdg-open "$link" ;;
esac
B
chmod +x $HOME/.local/bin/fake-browser
mkdir -p $HOME/.local/share/applications $HOME/.config/nl.mvlos.agents
printf '[Desktop Entry]\nType=Application\nName=Browser\nExec=%s/.local/bin/fake-browser %%u\nMimeType=x-scheme-handler/https;x-scheme-handler/http;x-scheme-handler/mailto;\n' $HOME > $HOME/.local/share/applications/browser.desktop
printf '[Default Applications]\nx-scheme-handler/https=browser.desktop\nx-scheme-handler/mailto=browser.desktop\n' > $HOME/.config/mimeapps.list
echo '{ "server": "https://mvl.test" }' > $HOME/.config/nl.mvlos.agents/config.json

printf 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n' > $HOME/.config/user-dirs.dirs && mkdir -p $HOME/Downloads
node desktop/test/server.ts /tmp/certs > /out/server.log 2>&1 &
Xvfb :9 -screen 0 1400x1000x24 >/dev/null 2>&1 &
export DISPLAY=:9
sleep 1
exec dbus-run-session -- bash -c '
  openbox >/dev/null 2>&1 &
  dunst -print > /out/notifications.log 2>/dev/null &
  # A microphone that hums: a sine tone into a null sink, its monitor as the microphone.
  pulseaudio --start --exit-idle-time=-1 --disallow-exit 2>/dev/null
  pactl load-module module-null-sink sink_name=hum norewinds=1 >/dev/null
  pactl load-module module-sine sink=hum frequency=440 >/dev/null
  # (norewinds: 50 ms of latency instead of 2 s.) WebKit leaves monitors out of the microphones, so the monitor gets a source of its own.
  pactl load-module module-remap-source master=hum.monitor source_name=mic source_properties=device.description=Mic >/dev/null
  pactl set-default-source mic
  '"${*:-node desktop/test/e2e.ts}"
INNER
exec setpriv --reuid 1000 --regid 1000 --clear-groups bash /tmp/inner.sh "$@"
