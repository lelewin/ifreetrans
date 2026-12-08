#!/bin/sh
# 容器入口：修正挂载目录属主，然后以 PUID:PGID 跑起来（拿不到 root 就当前用户直接跑）
set -e

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
PORT="${LT_PORT:-23123}"

mkdir -p /config /data 2>/dev/null || true

if [ "$(id -u)" = "0" ]; then
    # 只改挂载点本身的属主，不递归——数据多的时候递归会慢很久
    chown "$PUID:$PGID" /config /data 2>/dev/null || true
    exec su-exec "$PUID:$PGID" python3 /app/main.py --data /config --port "$PORT" "$@"
fi

exec python3 /app/main.py --data /config --port "$PORT" "$@"
