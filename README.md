<p align="center">
  <img src="web/icon.png" width="96" alt="iFreeTrans">
</p>

<h1 align="center">iFreeTrans · 文件传输助手</h1>

<p align="center">在局域网里，像微信传文件一样给自己和同事传文件。<br>
单文件 Python，零第三方依赖，数据全在自己机器上。</p>

---

## 它是什么

一个自建的「文件传输助手」：打开网页就能发文字、发文件、发图片和视频，聊天式界面，账号之间完全隔离。
适合放在家里的 NAS、公司内网的一台小主机，或者 Docker 里跑一份。

- **聊天式收发**：文字（超长自动转 TXT）、图片、视频、任意文件，拖拽 / 粘贴 / 多选上传
- **账号隔离**：每个账号只能看到自己的消息与文件，管理员可另建/删除账号
- **文件库**：按大小 / 时间排序，多选 + 全选 / 反选，批量删除
- **全局搜索**：文字与文件名一起搜，结果里直接下载或删除
- **已清理消息**：文件删了但聊天记录还在，显示一张模糊小图 + 「已清理」，不会留下空白幽灵消息
- **自动清理**：按保留天数 / 容量上限，谁先到按谁裁
- **备份与恢复**：一键导出数据库，换机器/重装后一键还原（含账号、聊天记录、设置）
- **在线更新**：「关于」里检查更新，下载加速源可配，装到覆盖层后自动重启，数据不丢
- **界面**：浅色/深色、自定义主题色、聊天背景（可上传壁纸 / 必应每日壁纸）、玻璃拟态

## 快速开始（Docker，推荐）

```bash
mkdir -p ifreetrans && cd ifreetrans
curl -O https://raw.githubusercontent.com/lelewin/ifreetrans/main/docker-compose.yml
docker compose up -d
```

打开 `http://<你的机器IP>:23123`，第一次访问会引导你创建管理员账号。

目录就两个，按需备份即可：

| 挂载点 | 里面是什么 | 要不要备份 |
| --- | --- | --- |
| `./config` | 数据库、设置、头像、模糊小图、日志 | **要**（可用「导出备份」代替） |
| `./data` | 上传的文件本体，按 `账号/年月/` 分目录 | 要（文件多就直接备份整个目录） |

不想用 compose：

```bash
docker run -d --name ifreetrans \
  -p 23123:23123 \
  -e PUID=1000 -e PGID=1000 -e TZ=Asia/Shanghai \
  -v $(pwd)/config:/config \
  -v $(pwd)/data:/data \
  --restart unless-stopped \
  lelewin/ifreetrans:latest
```

### 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `LT_PORT` | `23123` | 容器内监听端口，改的话 compose 里映射左边一起改 |
| `LT_CONFIG` | `/config` | 配置目录（数据库/日志/头像/小图） |
| `LT_STORAGE` | `/data` | 文件根目录；设了之后界面里的「存储目录」就固定成它，不让改 |
| `PUID` / `PGID` | `1000` | 容器里跑的用户，和宿主机挂载目录的属主对齐 |
| `TZ` | `Asia/Shanghai` | 时区 |

## 直接跑（不用 Docker）

只要有 Python 3.8+（标准库就够，可选装 ffmpeg 生成模糊小图）：

```bash
python3 main.py --port 23123 --data ./config
# 文件默认落在 ./config/files；想放到大盘上：
LT_STORAGE=/mnt/pool/transfer python3 main.py --port 23123 --data ./config
```

## 飞牛 fnOS 安装

Release 里提供 `ifreetrans-<版本>-all.fpk`，应用中心 → 手动安装 → 上传即可。
安装向导默认端口 `23123`，可以在向导里改；卸载默认保留数据，勾选清除才会删。

## 备份与恢复

设置 → 存储设置 → 「备份与恢复」：

- **导出备份**：下载一个 zip，里面是 `app.db`（账号、聊天记录、文件清单、全部设置）+ 清单。
  **不含文件本体**，换机器时请把 `data` 目录一起拷走。
- **恢复备份**：上传这个 zip，服务校验后自动重启换库；旧库留成 `app.db.bak-<时间>`（保留最近 3 份），
  确认没问题再手动删。

命令行也能做（容器里）：

```bash
docker exec ifreetrans python3 -c "import sqlite3;s=sqlite3.connect('/config/app.db');d=sqlite3.connect('/config/copy.db');s.backup(d)"
```

## 安全说明

- 密码用 PBKDF2-SHA256（200k 次）加盐存储，会话令牌只存哈希
- Cookie 为 `HttpOnly` + `SameSite=Lax`，跨站 POST 拿不到会话
- 登录失败按 IP 限速（10 分钟 8 次），挡住在线爆破
- 所有文件接口都校验归属；路径一律做白名单与根目录校验，防穿越
- 用户上传的 html / svg / xml 一律以附件下载（`application/octet-stream` + `attachment` + CSP 沙箱），不会在同源下被当页面渲染
- **它是给内网用的**：默认没有 HTTPS。要放到公网，请套一层反向代理（Nginx / Lucky / Caddy）加证书，并先在设置里把密码改强

## 在线更新

「关于」里可以检查更新：读 GitHub Release 的 `ifreetrans-<版本>-code.zip`（内含 `main.py` + `web/`），
校验 sha256 后解到 `config/runtime/` 覆盖层，然后 `execv` 重启，PID 不变，数据不丢。
国内直连慢可以在「下载加速源」里填 `https://gh-proxy.com/` 之类的前缀，按顺序试、失败回落直连。

## 目录结构

```
main.py              # 整个后端（单文件）
web/                 # 前端：index.html / app.js / style.css / icon.png
Dockerfile
docker-compose.yml
docker-entrypoint.sh
```

部署后生成的数据：

```
config/
  app.db             # SQLite：users / messages / files / settings / sessions
  files/             # 没用 LT_STORAGE 时的默认文件根
  avatars/ wallpapers/ thumbs/
  runtime/           # 在线更新的代码覆盖层
  service.log
data/                # 容器里 LT_STORAGE 指向这里
  <账号>/<YYYYMM>/<id>_<原文件名>
```

## License

MIT
