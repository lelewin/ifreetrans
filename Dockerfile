# iFreeTrans / 文件传输助手
# 纯标准库 Python 应用，镜像里唯一的额外依赖是 ffmpeg（给「已清理」图片生成模糊小图）
FROM python:3.12-alpine

ARG VERSION=1.0.62

LABEL org.opencontainers.image.title="iFreeTrans" \
      org.opencontainers.image.description="局域网 / 私有部署的聊天式文件传输助手" \
      org.opencontainers.image.source="https://github.com/lelewin/ifreetrans" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}"

# ffmpeg：模糊小图；tzdata：容器里时间要是本地时区
RUN apk add --no-cache ffmpeg tzdata su-exec \
    && rm -rf /var/cache/apk/*

WORKDIR /app
COPY main.py ./
COPY web ./web
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
    && addgroup -g 1000 app \
    && adduser -D -u 1000 -G app -h /app -s /sbin/nologin app \
    && mkdir -p /config /data \
    && chown -R app:app /app /config /data

# 配置目录（数据库/设置/头像/缩略图/日志）与文件目录分开挂
ENV LT_CONFIG=/config \
    LT_STORAGE=/data \
    LT_PORT=23123 \
    TZ=Asia/Shanghai \
    PUID=1000 \
    PGID=1000

VOLUME ["/config", "/data"]
EXPOSE 23123

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:23123/api/health',timeout=4)" || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD []
