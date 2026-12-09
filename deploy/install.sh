#!/usr/bin/env bash
# 极光圣诞树 · 裸机安装脚本（Ubuntu / Debian）
#
#   sudo ./install.sh noel.example.com
#
# 前提：已安装 Node >= 20 与 Caddy（脚本会检查，缺了给出安装命令）。
# 幂等：重复执行只会更新文件与重启服务，不会动已有分享数据。

set -euo pipefail

DOMAIN="${1:-}"
if [[ -z "$DOMAIN" ]]; then
  echo "用法: sudo ./install.sh <域名>   例: sudo ./install.sh noel.example.com" >&2
  exit 1
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SITE_SRC="$HERE/site"
API_SRC="$HERE/server"
SITE_DIR=/srv/aurora
API_DIR=/srv/aurora-api
DATA_DIR=/var/lib/aurora-gifts

echo "==> 检查依赖"
command -v node >/dev/null || { echo "缺 node。装：curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs"; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$NODE_MAJOR" -ge 20 ]] || { echo "node 版本太低：$(node -v)，需要 >= 20" >&2; exit 1; }
command -v caddy >/dev/null || { echo "缺 caddy。装：sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl && curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg && curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt | sudo tee /etc/apt/sources.list.d/caddy-stable.list && sudo apt update && sudo apt install -y caddy"; exit 1; }

echo "==> 用户与目录"
id -u aurora >/dev/null 2>&1 || useradd --system --home "$API_DIR" --shell /usr/sbin/nologin aurora
mkdir -p "$SITE_DIR" "$API_DIR" "$DATA_DIR"

echo "==> 静态站 -> $SITE_DIR"
rm -rf "$SITE_DIR"/*
cp -r "$SITE_SRC"/. "$SITE_DIR"/

echo "==> 服务端 -> $API_DIR"
install -m 0644 "$API_SRC/server.mjs" "$API_DIR/server.mjs"
install -m 0644 "$API_SRC/package.json" "$API_DIR/package.json"
if [[ ! -f "$API_DIR/.env" ]]; then
  install -m 0600 "$API_SRC/.env.example" "$API_DIR/.env"
  sed -i "s|^PUBLIC_DIR=.*|PUBLIC_DIR=$SITE_DIR|" "$API_DIR/.env"
  sed -i "s|^DATA_DIR=.*|DATA_DIR=$DATA_DIR|" "$API_DIR/.env"
fi

chown -R aurora:aurora "$API_DIR" "$DATA_DIR"
chmod 0755 "$SITE_DIR"

echo "==> systemd"
install -m 0644 "$HERE/deploy/aurora-api.service" /etc/systemd/system/aurora-api.service
# node 不一定在 /usr/bin（nvm/volta 装的会不一样），按实际路径改 unit
NODE_BIN="$(command -v node)"
sed -i "s|^ExecStart=.*|ExecStart=$NODE_BIN $API_DIR/server.mjs|" /etc/systemd/system/aurora-api.service
systemctl daemon-reload
systemctl enable --now aurora-api
sleep 1
systemctl restart aurora-api
systemctl --no-pager --lines=0 status aurora-api || true

echo "==> Caddy"
if grep -q "aurora.example.com" /etc/caddy/Caddyfile 2>/dev/null || [[ ! -f /etc/caddy/Caddyfile ]]; then
  install -m 0644 "$HERE/deploy/Caddyfile" /etc/caddy/Caddyfile
fi
sed -i "s/aurora.example.com/$DOMAIN/g" /etc/caddy/Caddyfile
mkdir -p /var/log/caddy && chown -R caddy:caddy /var/log/caddy 2>/dev/null || true
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy 2>/dev/null || systemctl restart caddy

echo
echo "==> 完成。检查："
echo "    curl -s https://$DOMAIN/api/health"
echo "    curl -sI https://$DOMAIN/ | head -3"
echo "    浏览器打开 https://$DOMAIN （首次会自动签证书，约 10 秒）"
echo
echo "分享数据在 $DATA_DIR/gifts，备份：tar -czf ~/gifts-\$(date +%F).tgz -C $DATA_DIR gifts"
