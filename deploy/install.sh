#!/usr/bin/env bash
set -euo pipefail

# Run on the explicitly selected Debian server as root. The application itself
# runs as an unprivileged account and listens on loopback only.
APP_ROOT=/opt/pc-build-assistant
APP_DIR=$APP_ROOT/app
RUNTIME=$APP_ROOT/runtime
ARCHIVE=${1:?Usage: install.sh /absolute/path/to/pc-build-assistant.tar.gz}
SITE=/etc/nginx/sites-available/newfuture-license
SNIPPET=/etc/nginx/snippets/pc-build-assistant.conf
ACCESS_FILE=/root/pc-build-assistant-access.txt

test "$(id -u)" = 0
test -f "$ARCHIVE"
test -f "$SITE"
mkdir -p "$APP_DIR" "$RUNTIME" "$APP_ROOT/downloads"

if ! test -x "$RUNTIME/bin/node"; then
  cd "$APP_ROOT/downloads"
  curl --fail --silent --show-error --location --retry 2 --max-time 60 https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt -o SHASUMS256.txt
  NODE_ARCHIVE=$(awk '/ node-v[0-9.]+-linux-x64.tar.xz$/ {print $2}' SHASUMS256.txt)
  case "$NODE_ARCHIVE" in
    node-v22.*-linux-x64.tar.xz) ;;
    *) echo 'Unexpected Node archive name.' >&2; exit 1 ;;
  esac
  curl --fail --silent --show-error --location --retry 2 --max-time 180 "https://nodejs.org/dist/latest-v22.x/$NODE_ARCHIVE" -o "$NODE_ARCHIVE"
  grep " $NODE_ARCHIVE$" SHASUMS256.txt | sha256sum -c -
  tar -xJf "$NODE_ARCHIVE" --strip-components=1 -C "$RUNTIME"
fi

if ! id pcbuild >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/pc-build-assistant --shell /usr/sbin/nologin pcbuild
fi
tar -xzf "$ARCHIVE" -C "$APP_DIR"
chown -R root:pcbuild "$APP_DIR"
chmod -R o-w "$APP_DIR"
install -d -m 700 -o pcbuild -g pcbuild /var/lib/pc-build-assistant
if ! test -f /var/lib/pc-build-assistant/offers.json; then
  printf '[]\n' > /var/lib/pc-build-assistant/offers.json
  chown pcbuild:pcbuild /var/lib/pc-build-assistant/offers.json
  chmod 600 /var/lib/pc-build-assistant/offers.json
fi

if ! test -f /etc/pc-build-assistant.env; then
  python3 - <<'PY'
import os, secrets
password = secrets.token_urlsafe(18)
content = '\n'.join([
    'NODE_ENV=production', 'HOST=127.0.0.1', 'PORT=3100',
    'APP_BASE_PATH=/pc-build/', 'OFFERS_FILE=/var/lib/pc-build-assistant/offers.json',
    'APP_PASSWORD=' + password, 'SESSION_SECRET=' + secrets.token_urlsafe(48),
    'PDD_CLIENT_ID=', 'PDD_CLIENT_SECRET=', 'PDD_PID=',
    'AI_SETTINGS_FILE=/var/lib/pc-build-assistant/ai-settings.json', ''
])
with open('/etc/pc-build-assistant.env', 'x', encoding='utf-8') as output:
    os.chmod(output.name, 0o600)
    output.write(content)
with open('/root/pc-build-assistant-access.txt', 'x', encoding='utf-8') as output:
    os.chmod(output.name, 0o600)
    output.write('网站：https://1.95.122.113/pc-build/\n访问密码：' + password + '\n')
PY
fi

cat > /etc/systemd/system/pc-build-assistant.service <<'UNIT'
[Unit]
Description=Personal PC Build Assistant
After=network.target

[Service]
Type=simple
User=pcbuild
Group=pcbuild
WorkingDirectory=/opt/pc-build-assistant/app
EnvironmentFile=/etc/pc-build-assistant.env
ExecStart=/opt/pc-build-assistant/runtime/bin/node /opt/pc-build-assistant/app/server.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/pc-build-assistant
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT

cd "$APP_DIR"
"$RUNTIME/bin/node" --test
systemctl daemon-reload
systemctl enable pc-build-assistant.service
systemctl restart pc-build-assistant.service

STAMP=$(date +%Y%m%d%H%M%S)
cp -a "$SITE" "$SITE.before-pc-build-$STAMP"
if test -f "$SNIPPET"; then cp -a "$SNIPPET" "$SNIPPET.before-$STAMP"; fi
cat > "$SNIPPET" <<'NGINX'
location = /pc-build {
    return 308 /pc-build/;
}
location ^~ /pc-build/ {
    proxy_pass http://127.0.0.1:3100/;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Connection "";
    proxy_connect_timeout 3s;
    proxy_read_timeout 130s;
    proxy_send_timeout 15s;
    proxy_intercept_errors off;
    client_max_body_size 256k;
}
NGINX

python3 - <<'PY'
from pathlib import Path
site = Path('/etc/nginx/sites-available/newfuture-license')
text = site.read_text()
include = '    include /etc/nginx/snippets/pc-build-assistant.conf;\n'
if include not in text:
    position = text.rfind('    location / {')
    if position < 0 or position < text.find('ssl_certificate '):
        raise SystemExit('HTTPS server block not recognized; stopped without modifying site.')
    site.write_text(text[:position] + include + text[position:])
PY

if ! nginx -t; then
  cp -a "$SITE.before-pc-build-$STAMP" "$SITE"
  if test -f "$SNIPPET.before-$STAMP"; then
    cp -a "$SNIPPET.before-$STAMP" "$SNIPPET"
  fi
  echo 'Nginx validation failed; previous site restored.' >&2
  exit 1
fi
if ! systemctl reload nginx; then
  cp -a "$SITE.before-pc-build-$STAMP" "$SITE"
  if test -f "$SNIPPET.before-$STAMP"; then
    cp -a "$SNIPPET.before-$STAMP" "$SNIPPET"
  else
    rm -f "$SNIPPET"
  fi
  nginx -t && systemctl reload nginx || true
  echo 'Nginx reload failed; previous site configuration restored.' >&2
  exit 1
fi
systemctl is-active pc-build-assistant.service
curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:3100/ -o /dev/null
printf 'Installed: https://1.95.122.113/pc-build/\nAccess credentials: %s (not printed)\n' "$ACCESS_FILE"
