#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
LanTransfer — 局域网私人文件传输助手

单文件、零第三方依赖（Python 3.8+ 标准库）：
    python3 main.py --port 28910 --data /path/to/data

设计要点：
  * 用户账号完全隔离：每个账号只看得到自己发的消息与文件
  * 文件按用户名分目录落盘：<storage_root>/<用户名>/<YYYYMM>/<id>_<原名>
  * 聊天式收发：当前设备靠右、同账号其他设备靠左（device_id 区分）
  * 文字 / 图片 / 视频 / 任意文件，服务端落盘；>1000 字由前端转 TXT 上传
  * 账号头像：DATA_DIR/avatars 下按 uid 落盘，接口 /api/avatar/<uid>；默认管理员=机器人、普通用户=灰色人形，支持自定义上传（不支持移除）
  * 聊天消息支持删除：文字直接删，文件消息连同磁盘文件一起删（/api/message/delete）
  * 文件库：按大小/时间排序、多选删除
  * 定期清理：按保留天数 / 容量上限，谁先到按谁裁；按账号隔离，每个用户只清自己的文件
  * 记住密码（会话有效期）+ 非局域网访问提醒
"""

import argparse
import base64
import hashlib
import hmac
import ipaddress
import json
import mimetypes
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

APP_NAME = "LanTransfer"
VERSION = "1.0.73"
UA = "%s/%s" % (APP_NAME, VERSION)

MAX_CONN = 24                  # 并发连接上限（每线程一个 sqlite 连接）
CHUNK = 256 * 1024             # 文件读写块
MAX_TEXT = 200000              # 单条文字上限（字符）

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(BASE_DIR, "web")
# 免登录可访问的静态资源（精确匹配，避免路径穿越）
STATIC_FILES = {
    "/":             ("index.html", "text/html; charset=utf-8"),
    "/index.html":   ("index.html", "text/html; charset=utf-8"),
    "/style.css":    ("style.css",  "text/css; charset=utf-8"),
    "/app.js":       ("app.js",     "application/javascript; charset=utf-8"),
    "/icon.png":     ("icon.png",   "image/png"),
}
# 配置目录（数据库 / 日志 / 头像 / 壁纸 / 小图 / 覆盖层 / 备份）：
#   容器部署映射成 /config，原生部署默认在程序上级的 data/ 下
DATA_DIR = os.path.abspath(
    os.environ.get("LT_CONFIG") or os.environ.get("APP_DATA")
    or os.path.join(os.path.dirname(BASE_DIR), "data"))
DB_PATH = os.path.join(DATA_DIR, "app.db")
# 文件根目录：容器里由 LT_STORAGE 固定成 /data；不设则由设置里的「存储目录」决定
STORAGE_ENV = (os.environ.get("LT_STORAGE") or "").strip()
if STORAGE_ENV and not os.path.isabs(STORAGE_ENV):
    STORAGE_ENV = os.path.abspath(STORAGE_ENV)


def _env_int(name, default):
    try:
        return int(str(os.environ.get(name) or "").strip())
    except Exception:
        return default


DEFAULT_PORT = _env_int("LT_PORT", 28910)

DEFAULT_SETTINGS = {
    # 登录有效期（小时）：勾选"记住密码"后该浏览器免登录的时长
    # 只允许 5 / 24 / 72 / 168；0 为历史值（10 年），仅兼容旧数据、不再作为可选项
    "session_hours": "24",
    # 不勾"记住密码"时的兜底会话时长（小时），关浏览器即失效，这里只防长期挂着
    "temp_session_hours": "12",
    "lan_guard": "1",          # 非局域网访问时弹安全提醒
    "cleanup_days": "0",       # 文件保留天数，0 = 不限
    "cleanup_max_mb": "0",     # 文件总容量上限（MB），0 = 不限
    "cleanup_interval_hours": "24",
    "max_upload_mb": "500",    # 单文件上传上限（MB）
    "thumb_keep": "1",         # 已清理的图片保留模糊小图（1 开 / 0 关）
    # GitHub 下载加速前缀（国内直连慢时用 gh-proxy 这类反代）；一行一个，留空＝直连
    "update_mirrors": "https://gh-proxy.com/",
}

# 静态资源进程内缓存：{文件名: (mtime_ns, size, bytes)}
# 只在文件未变时复用，改文件（热部署）后自动重读，兼顾省读盘与热更新
_STATIC_CACHE = {}

_lock = threading.RLock()
_local = threading.local()
_STOP = threading.Event()
_CLEAN_AT = [0.0]
_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")


# --------------------------------------------------------------------------- #
# 基础工具
# --------------------------------------------------------------------------- #
def now_ts():
    return int(time.time())


def log(msg, level="info"):
    try:
        line = "%s [%s] %s\n" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), level, msg)
        with open(os.path.join(DATA_DIR, "service.log"), "a", encoding="utf-8") as fh:
            fh.write(line)
    except Exception:
        pass
    try:
        sys.stderr.write(line)
    except Exception:
        pass


def to_int(v, default=0):
    try:
        return int(float(str(v).strip()))
    except Exception:
        return default


def safe_name(s, maxlen=120):
    s = re.sub(r"[^\w.\-+]+", "_", str(s or "").strip())
    return s.strip("._")[:maxlen] or "x"


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", str(password).encode("utf-8"), bytes.fromhex(salt), 200000)
    return salt, dk.hex()


def verify_password(password, salt, digest):
    _, calc = hash_password(password, salt)
    return hmac.compare_digest(calc, str(digest or ""))


# --- 登录限速：同一 IP 10 分钟内失败超过 8 次就先挡住，防在线爆破 ---
LOGIN_WINDOW = 600
LOGIN_MAX_FAIL = 8
_LOGIN_FAIL = {}
_LOGIN_FAIL_LOCK = threading.Lock()


def login_block_left(ip):
    """返回还需等待的秒数；0 表示可以尝试。"""
    now = time.time()
    with _LOGIN_FAIL_LOCK:
        arr = [t for t in _LOGIN_FAIL.get(ip, ()) if now - t < LOGIN_WINDOW]
        if arr:
            _LOGIN_FAIL[ip] = arr
        else:
            _LOGIN_FAIL.pop(ip, None)
        if len(arr) < LOGIN_MAX_FAIL:
            return 0
        return max(1, int(LOGIN_WINDOW - (now - arr[0])) + 1)


def login_fail(ip):
    with _LOGIN_FAIL_LOCK:
        if len(_LOGIN_FAIL) > 2000:          # 防止被大量假来源撑爆内存
            _LOGIN_FAIL.clear()
        _LOGIN_FAIL.setdefault(ip, []).append(time.time())


def login_ok(ip):
    with _LOGIN_FAIL_LOCK:
        _LOGIN_FAIL.pop(ip, None)


RISKY_MIME = {
    "text/html", "application/xhtml+xml", "image/svg+xml", "application/xml",
    "text/xml", "application/javascript", "text/javascript",
    "application/x-javascript", "application/x-shockwave-flash",
}
INLINE_MIME_EXACT = {"application/pdf", "text/plain"}
INLINE_MIME_PREFIX = ("image/", "video/", "audio/")


def serve_mime(mime, name):
    """决定下载时的 Content-Type 与是否强制另存。

    用户上传什么类型都能带上来，html / svg / xml 这类如果在同源下 inline 打开，
    就等于把 XSS 装进自己站点（Cookie 虽是 HttpOnly，但照样能以本人身份调接口）。
    所以这些一律改成 application/octet-stream + attachment。
    """
    m = (mime or "").split(";")[0].strip().lower()
    guess = (mimetypes.guess_type(name or "")[0] or "").lower()
    for v in (m, guess):
        if v in RISKY_MIME or v.endswith("+xml") or v.startswith("text/x-"):
            return "application/octet-stream", True
    m = m or guess or "application/octet-stream"
    inline = m in INLINE_MIME_EXACT or any(m.startswith(p) for p in INLINE_MIME_PREFIX)
    return m, not inline


def is_lan_ip(ip):
    """局域网 / VPN 可信来源判定；解析失败按内网处理，宁可少弹提示。"""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return True
    return (a.is_private or a.is_loopback or a.is_link_local or
            a.is_unspecified or a in _CGNAT_NET)


# --------------------------------------------------------------------------- #
# 数据库
# --------------------------------------------------------------------------- #
def db():
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=30000")
        _local.conn = conn
    return conn


def q(sql, args=()):
    return db().execute(sql, args).fetchall()


def q1(sql, args=()):
    return db().execute(sql, args).fetchone()


def ex(sql, args=()):
    with _lock:
        cur = db().execute(sql, args)
        db().commit()
        return cur


def settings():
    cfg = dict(DEFAULT_SETTINGS)
    for r in q("SELECT key,value FROM settings"):
        cfg[r["key"]] = r["value"]
    root = STORAGE_ENV or (cfg.get("storage_root") or "").strip()
    if not root:
        root = os.path.abspath(os.environ.get("APP_STORAGE_ROOT") or os.path.join(DATA_DIR, "files"))
    cfg["storage_root"] = root
    # 容器里文件目录跟着挂载点走，不让界面改
    cfg["storage_locked"] = "1" if STORAGE_ENV else "0"
    return cfg


def set_settings(patch):
    with _lock:
        for k, v in patch.items():
            db().execute("INSERT INTO settings(key,value) VALUES(?,?) "
                         "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, str(v)))
        db().commit()


def init_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    c = db()
    c.executescript("""
    CREATE TABLE IF NOT EXISTS users(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        pass_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        is_admin INTEGER NOT NULL DEFAULT 0,
        avatar TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions(
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        remember INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS files(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        owner_name TEXT NOT NULL,
        name TEXT NOT NULL,
        rel TEXT NOT NULL,
        size INTEGER NOT NULL,
        mime TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        device_id TEXT NOT NULL,
        device_name TEXT NOT NULL,
        kind TEXT NOT NULL,           -- text | file
        text TEXT NOT NULL DEFAULT '',
        file_id INTEGER,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS devices(
        token TEXT PRIMARY KEY,          -- 浏览器设备令牌（存在 HttpOnly Cookie 里）
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_user ON messages(user_id, id);
    CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id, id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    """)
    c.commit()
    # 老库升级：users 补 avatar 列（2026-12-08 之前建的库没有这一列）
    if "avatar" not in [r["name"] for r in q("PRAGMA table_info(users)")]:
        ex("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''")
    # 老库升级：users 补 chatbg 列（聊天背景：'' / 'preset:gray|paper|green' / 'img:<文件名>'）
    if "chatbg" not in [r["name"] for r in q("PRAGMA table_info(users)")]:
        ex("ALTER TABLE users ADD COLUMN chatbg TEXT NOT NULL DEFAULT ''")
    # 老库升级：users 补 quota_mb 列（每用户独立空间配额，单位 MB；0 = 不限）
    ucols = [r["name"] for r in q("PRAGMA table_info(users)")]
    if "quota_mb" not in ucols:
        ex("ALTER TABLE users ADD COLUMN quota_mb INTEGER NOT NULL DEFAULT 0")
    # 老库升级：users 补 is_owner 列（第一管理员；迁移时把当前 id 最小的管理员标记为 owner）
    if "is_owner" not in ucols:
        ex("ALTER TABLE users ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0")
        first_admin = q1("SELECT id FROM users WHERE is_admin=1 ORDER BY id LIMIT 1")
        if first_admin:
            ex("UPDATE users SET is_owner=1 WHERE id=?", (first_admin["id"],))
    # 2026-12-10：只剩 1 位第一管理员 + 若干普通用户，历史「普通管理员」一律降为普通用户
    ex("UPDATE users SET is_admin=0 WHERE is_admin=1 AND is_owner=0")
    # 每用户独立的清理偏好表（定期清理像"清手机缓存"：人人可改，只作用于自己的文件）
    ex("CREATE TABLE IF NOT EXISTS user_prefs ("
       "username TEXT PRIMARY KEY,"
       "cleanup_days INTEGER NOT NULL DEFAULT 0,"
       "cleanup_max_mb INTEGER NOT NULL DEFAULT 0,"
       "cleanup_interval_hours INTEGER NOT NULL DEFAULT 24,"
       "max_upload_mb INTEGER NOT NULL DEFAULT 0,"
       "thumb_keep INTEGER NOT NULL DEFAULT 1,"
       "last_cleanup_at INTEGER NOT NULL DEFAULT 0,"
       "session_hours INTEGER NOT NULL DEFAULT 0,"
       "lan_guard INTEGER NOT NULL DEFAULT -1)")
    # 存量迁移：按老的全局清理设置为每个用户初始化一份偏好
    if q1("SELECT count(*) n FROM user_prefs")["n"] == 0 and to_int(q1("SELECT count(*) n FROM users")["n"], 0) > 0:
        cfg0 = settings()
        ex("INSERT INTO user_prefs(username,cleanup_days,cleanup_max_mb,cleanup_interval_hours,"
           "max_upload_mb,thumb_keep) SELECT username,?,?,?,?,? FROM users",
           (to_int(cfg0.get("cleanup_days"), 0), to_int(cfg0.get("cleanup_max_mb"), 0),
            max(1, to_int(cfg0.get("cleanup_interval_hours"), 24)),
            to_int(cfg0.get("max_upload_mb"), 500),
            1 if to_int(cfg0.get("thumb_keep"), 1) == 1 else 0))
    # 老库升级：user_prefs 补「访问与安全」两列（0 / -1 = 跟随全局默认）
    pcols = [r["name"] for r in q("PRAGMA table_info(user_prefs)")]
    if "session_hours" not in pcols:
        ex("ALTER TABLE user_prefs ADD COLUMN session_hours INTEGER NOT NULL DEFAULT 0")
    if "lan_guard" not in pcols:
        ex("ALTER TABLE user_prefs ADD COLUMN lan_guard INTEGER NOT NULL DEFAULT -1")
    # 老库升级：messages 补文件快照列。
    # 文件库删文件 / 定时清理只清文件，聊天记录留着，靠这三列还能显示“是哪个文件被清理了”
    mcols = [r["name"] for r in q("PRAGMA table_info(messages)")]
    for col, ddl in (("file_name", "TEXT NOT NULL DEFAULT ''"),
                     ("file_size", "INTEGER NOT NULL DEFAULT 0"),
                     ("file_mime", "TEXT NOT NULL DEFAULT ''")):
        if col not in mcols:
            ex("ALTER TABLE messages ADD COLUMN %s %s" % (col, ddl))
    ex("UPDATE messages SET "
       "file_name=(SELECT name FROM files f WHERE f.id=messages.file_id),"
       "file_size=(SELECT size FROM files f WHERE f.id=messages.file_id),"
       "file_mime=(SELECT mime FROM files f WHERE f.id=messages.file_id) "
       "WHERE kind='file' AND file_id IS NOT NULL AND file_name=''")
    # 首次启动：把运行时的存储根写进设置（空值时）
    cfg = settings()
    try:
        os.makedirs(cfg["storage_root"], exist_ok=True)
    except OSError as e:
        log("存储目录不可用（%s）：%s" % (cfg["storage_root"], e), "error")
    if not q1("SELECT 1 FROM settings WHERE key='storage_root'"):
        set_settings({"storage_root": cfg["storage_root"]})


# --------------------------------------------------------------------------- #
# 账号头像（默认：管理员=机器人、普通用户=灰色人形；可自定义上传，不支持移除）
# --------------------------------------------------------------------------- #
AVATAR_MAX_BYTES = 2 * 1024 * 1024          # 头像图片上限 2MB
AVATAR_MIME = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp", "gif": "image/gif"}

def avatar_dir():
    d = os.path.join(DATA_DIR, "avatars")
    os.makedirs(d, exist_ok=True)
    return d

def avatar_info(row):
    """返回 (头像文件名或'', 版本号)。版本号取文件 mtime，供浏览器缓存刷新。"""
    name = ""
    try:
        name = row["avatar"] or ""
    except (KeyError, IndexError):
        pass
    if not name:
        return "", 0
    path = os.path.join(avatar_dir(), name)
    if not os.path.isfile(path):
        return "", 0
    try:
        return name, int(os.path.getmtime(path))
    except OSError:
        return name, 0

def user_payload(row):
    """统一的用户 JSON 结构（带头像版本号）。"""
    _, av = avatar_info(row)
    keys = row.keys()
    return {"id": row["id"], "username": row["username"],
            "is_admin": bool(row["is_admin"]),
            "is_owner": bool(row["is_owner"]) if "is_owner" in keys else False,
            "quota_mb": to_int(row["quota_mb"], 0) if "quota_mb" in keys else 0,
            "avatar": av,
            "chatbg": (row["chatbg"] if "chatbg" in keys else "") or ""}

# --------------------------------------------------------------------------- #
# 聊天背景 / 壁纸库
#   * 壁纸库目录 DATA_DIR/wallpapers：自己上传的图与存下来的必应壁纸都放这里，可浏览、可删除
#   * 文件名：u<uid>_<hex>.<ext> = 某账号上传（只有本人能看到/删除）
#             bing_<yyyymmdd>.jpg = 必应每日壁纸（全站共用一份，登录用户都能用/删）
#   * users.chatbg 取值：'' | 'preset:gray|paper|green' | 'file:<壁纸库文件名>'
# --------------------------------------------------------------------------- #
WALL_MAX_BYTES = 6 * 1024 * 1024            # 单张上限 6MB（前端会先压缩，正常几百 KB）
WALL_NAME_RE = re.compile(r"^(?:u\d+_[0-9a-f]{4,16}|bing_\d{8})\.(?:jpg|jpeg|png|webp)$")
WALL_MIME = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}
CHATBG_PRESETS = ("gray", "paper", "green")

def wall_dir():
    d = os.path.join(DATA_DIR, "wallpapers")
    os.makedirs(d, exist_ok=True)
    return d

def wall_ok(name):
    return bool(WALL_NAME_RE.match(name or ""))

def wall_owner(name):
    """上传图返回 uid，必应图返回 0（公共）。"""
    m = re.match(r"^u(\d+)_", name or "")
    return int(m.group(1)) if m else 0

def wall_kind(name):
    return "bing" if (name or "").startswith("bing_") else "upload"

def wall_size(name):
    try:
        return os.path.getsize(os.path.join(wall_dir(), name))
    except OSError:
        return 0

def chatbg_name(row):
    """从 users.chatbg 解析出壁纸库文件名（兼容老版本 img: / bing: 值）。"""
    val = (row["chatbg"] if "chatbg" in row.keys() else "") or ""
    if val.startswith("file:"):
        n = val[5:]
    elif val.startswith("img:"):
        n = "u" + val[4:]
    elif val.startswith("bing:"):
        n = "bing_%s.jpg" % val[5:]
    else:
        return ""
    return n if wall_ok(n) else ""

def wall_clear_refs(name):
    """删掉一张壁纸时，把正在用它的账号背景清空，避免留下死链。"""
    n = 0
    for row in q("SELECT * FROM users"):
        if chatbg_name(row) == name:
            ex("UPDATE users SET chatbg='' WHERE id=?", (row["id"],))
            n += 1
    return n

def migrate_wallpapers():
    """老版本把图放在 DATA_DIR/chatbg 与 DATA_DIR/bing，一次性挪进壁纸库并改写库值。"""
    wd = wall_dir()
    ou = os.path.join(DATA_DIR, "chatbg")
    ob = os.path.join(DATA_DIR, "bing")
    for row in q("SELECT * FROM users"):
        new_name, src = "", ""
        if row["chatbg"] and row["chatbg"].startswith("img:"):
            fn = row["chatbg"][4:]
            new_name, src = "u" + fn, os.path.join(ou, fn)
        elif row["chatbg"] and row["chatbg"].startswith("bing:"):
            fn = "bing_%s.jpg" % row["chatbg"][5:]
            new_name, src = fn, os.path.join(ob, fn)
        else:
            continue
        dst = os.path.join(wd, new_name)
        if wall_ok(new_name) and not os.path.exists(dst) and os.path.isfile(src):
            try:
                shutil.move(src, dst)
            except Exception as e:
                log("壁纸迁移失败（%s）：%s" % (new_name, e), "warn")
        if wall_ok(new_name) and os.path.isfile(dst):
            ex("UPDATE users SET chatbg=? WHERE id=?", ("file:" + new_name, row["id"]))
        else:
            ex("UPDATE users SET chatbg='' WHERE id=?", (row["id"],))
    # 旧必应缓存整目录搬进来（即使没人引用也别丢）
    if os.path.isdir(ob):
        for fn in os.listdir(ob):
            src = os.path.join(ob, fn)
            dst = os.path.join(wd, fn)
            if os.path.isfile(src) and fn.startswith("bing_") and wall_ok(fn) and not os.path.exists(dst):
                try:
                    os.replace(src, dst)
                except OSError:
                    pass
    for d in (ou, ob):
        try:
            if os.path.isdir(d) and not os.listdir(d):
                os.rmdir(d)
        except OSError:
            pass

# --------------------------------------------------------------------------- #
# 必应每日壁纸（下载后直接落进壁纸库，全站共用一份，不随账号重复占空间）
# --------------------------------------------------------------------------- #
BING_API = "https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=%d&mkt=zh-CN"
BING_HOST = "https://cn.bing.com"
BING_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
           "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
BING_MAX_BYTES = 12 * 1024 * 1024

def bing_path(date):
    """date 形如 20261207；只允许 8 位数字，防止路径穿越。"""
    if not re.match(r"^\d{8}$", date or ""):
        return ""
    return os.path.join(wall_dir(), "bing_%s.jpg" % date)

def bing_have(date):
    p = bing_path(date)
    try:
        return bool(p) and os.path.getsize(p) > 1024
    except OSError:
        return False

def bing_list(n=8):
    """拉取必应壁纸列表（元数据），不下载图片。"""
    req = urllib.request.Request(BING_API % max(1, min(16, n)), headers={"User-Agent": BING_UA})
    with urllib.request.urlopen(req, timeout=8) as r:
        data = json.loads(r.read().decode("utf-8", "replace"))
    out = []
    for it in (data.get("images") or []):
        date = str(it.get("startdate") or "")
        url = str(it.get("url") or "")
        if not re.match(r"^\d{8}$", date) or not url:
            continue
        out.append({"date": date,
                    "title": it.get("title") or "",
                    "copyright": it.get("copyright") or "",
                    "src": BING_HOST + url,
                    "cached": bing_have(date)})
    return out

_bing_cache = {"ts": 0.0, "items": []}
_bing_lock = threading.Lock()

def bing_list_cached(n=8, ttl=1800):
    """列表内存缓存 30 分钟：避免一屏 8 张缩略图把 cn.bing.com 打成 8 次请求。
    取列表放在锁内，让并发进来的缩略图请求共用同一次拉取。"""
    with _bing_lock:
        fresh = (_bing_cache["items"] and (time.time() - _bing_cache["ts"]) < ttl
                 and len(_bing_cache["items"]) >= n)
        if not fresh:
            _bing_cache["items"] = bing_list(max(n, 8))
            _bing_cache["ts"] = time.time()
        items = _bing_cache["items"][:n]
    out = []
    for it in items:
        x = dict(it)
        x["cached"] = bing_have(x["date"])
        out.append(x)
    return out

def bing_download(date, src):
    """下载并落进壁纸库（已存在则直接复用）。返回本地文件名。"""
    path = bing_path(date)
    if not path:
        raise ValueError("日期不合法")
    if bing_have(date):
        return os.path.basename(path)
    req = urllib.request.Request(src, headers={"User-Agent": BING_UA})
    with urllib.request.urlopen(req, timeout=15) as r:
        raw = r.read(BING_MAX_BYTES)
    if len(raw) < 1024:
        raise OSError("图片内容异常")
    tmp = path + ".part"
    with open(tmp, "wb") as fh:
        fh.write(raw)
    os.replace(tmp, path)
    return os.path.basename(path)

# --------------------------------------------------------------------------- #
# 存储路径
# --------------------------------------------------------------------------- #
def user_root(user, cfg=None):
    cfg = cfg or settings()
    name = safe_name(user["username"], 40)
    return os.path.join(cfg["storage_root"], name)


def abs_path(rel, cfg=None):
    cfg = cfg or settings()
    return os.path.abspath(os.path.join(cfg["storage_root"], rel or ""))


def under_root(path, cfg=None):
    """防止 rel 里的 ../ 越出存储根。"""
    cfg = cfg or settings()
    root = os.path.abspath(cfg["storage_root"])
    p = os.path.abspath(path)
    return p == root or p.startswith(root + os.sep)


RESERVED_NAME = "admin"   # 保留用户名：仅第一管理员本人的账号可用


def is_owner_user(user):
    try:
        return bool(to_int(user["is_owner"], 0))
    except (KeyError, IndexError, TypeError):
        return False


def human_bytes(n):
    n = max(0, int(n or 0))
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024 or unit == "TB":
            return ("%d %s" % (n, unit)) if unit == "B" else ("%.1f %s" % (n, unit))
        n /= 1024.0


def user_used_bytes(root):
    """实时统计用户目录实际占用（跳过 .part 上传临时文件）。"""
    used = 0
    if os.path.isdir(root):
        for dirpath, _dirs, files in os.walk(root):
            for name in files:
                if name.endswith(".part"):
                    continue
                try:
                    used += os.path.getsize(os.path.join(dirpath, name))
                except OSError:
                    pass
    return used


def quota_limit_bytes(user):
    """该用户的配额上限（字节）；0 = 不限。"""
    try:
        qmb = to_int(user["quota_mb"], 0)
    except (KeyError, IndexError, TypeError):
        qmb = 0
    return max(0, qmb) * 1024 * 1024


def move_storage_root(old, new):
    """改存储目录时把旧根下的用户目录整体搬过去，返回搬迁文件数。"""
    old, new = os.path.abspath(old), os.path.abspath(new)
    if old == new or not os.path.isdir(old):
        return 0
    # 互为子目录会搬出死循环 / 把文件搬进自己，直接拒绝
    if new.startswith(old.rstrip(os.sep) + os.sep) or old.startswith(new.rstrip(os.sep) + os.sep):
        raise ValueError("新目录不能是旧目录的子目录（或反过来）")
    os.makedirs(new, exist_ok=True)
    moved = 0
    for entry in os.listdir(old):
        src = os.path.join(old, entry)
        dst = os.path.join(new, entry)
        if not os.path.isdir(src):
            continue
        if os.path.exists(dst):
            # 目标已存在同名用户目录：逐个文件搬，避免整目录覆盖
            for root, _dirs, files in os.walk(src):
                rel = os.path.relpath(root, old)
                tgt_dir = os.path.join(new, rel)
                os.makedirs(tgt_dir, exist_ok=True)
                for f in files:
                    s, d = os.path.join(root, f), os.path.join(tgt_dir, f)
                    if not os.path.exists(d):
                        shutil.move(s, d)
                        moved += 1
        else:
            shutil.move(src, dst)
            moved += 1
    return moved


# --------------------------------------------------------------------------- #
# 会话
# --------------------------------------------------------------------------- #
COOKIE = "lt_token"


def new_session(user_id, remember, cfg=None):
    cfg = cfg or settings()
    token = secrets.token_urlsafe(32)
    th = hashlib.sha256(token.encode()).hexdigest()
    if remember:
        # 有效期按账号各算（各人在「访问与安全」里自己选的档位）
        urow = q1("SELECT username FROM users WHERE id=?", (to_int(user_id, 0),))
        hours = pref_session_hours(urow["username"]) if urow else to_int(cfg.get("session_hours"), 0)
        expires = now_ts() + (hours * 3600 if hours > 0 else 10 * 365 * 86400)
    else:
        hours = to_int(cfg.get("temp_session_hours"), 12) or 12
        expires = now_ts() + hours * 3600
    ex("INSERT INTO sessions(token_hash,user_id,created_at,expires_at,remember) VALUES(?,?,?,?,?)",
       (th, user_id, now_ts(), expires, 1 if remember else 0))
    return token, expires


def session_user(token):
    if not token:
        return None
    th = hashlib.sha256(str(token).encode()).hexdigest()
    r = q1("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id "
           "WHERE s.token_hash=? AND s.expires_at>?", (th, now_ts()))
    return r


def cookie_token(headers):
    ck = headers.get("Cookie") or ""
    m = re.search(r"(?:^|;\s*)%s=([^;]+)" % re.escape(COOKIE), ck)
    if not m:
        return ""
    try:
        return urllib.parse.unquote(m.group(1))
    except Exception:
        return m.group(1)


def cookie_header(token, remember, cfg=None, username=None):
    cfg = cfg or settings()
    if remember:
        hours = pref_session_hours(username) if username else to_int(cfg.get("session_hours"), 0)
        age = hours * 3600 if hours > 0 else (10 * 365 * 86400)
        return "%s=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Lax" % (COOKIE, urllib.parse.quote(token), age)
    # 不记住：会话 Cookie，关浏览器即失效
    return "%s=%s; Path=/; HttpOnly; SameSite=Lax" % (COOKIE, urllib.parse.quote(token))


def clear_cookie_header():
    return "%s=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax" % COOKIE


# --- 设备识别：HttpOnly Cookie + devices 表 ---
# 目的：区分「本设备」与「同账号的其他设备」，只影响气泡左右，与账号隔离无关。
# 用户无需命名设备，也不受 localStorage 清空影响（Cookie 独立保存）。
DEVICE_COOKIE = "lt_dev"
DEVICE_MAX_AGE = 10 * 365 * 86400


def cookie_value(headers, name):
    ck = headers.get("Cookie") or ""
    m = re.search(r"(?:^|;\s*)%s=([^;]+)" % re.escape(name), ck)
    if not m:
        return ""
    try:
        return urllib.parse.unquote(m.group(1))
    except Exception:
        return m.group(1)


def device_cookie_header(token):
    return "%s=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Lax" % (
        DEVICE_COOKIE, urllib.parse.quote(token), DEVICE_MAX_AGE)


def touch_device(token):
    """登记设备令牌（已存在则忽略，避免每次轮询都写库）。"""
    if not token:
        return
    now = now_ts()
    ex("INSERT OR IGNORE INTO devices(token,first_seen,last_seen) VALUES(?,?,?)", (token, now, now))


# --------------------------------------------------------------------------- #
# 清理
# --------------------------------------------------------------------------- #
def head_of(uid):
    """某个账号的消息「条数 + 最大 id」，前端靠这两个数做轻量对账。"""
    r = q1("SELECT COUNT(*) AS n, IFNULL(MAX(id), 0) AS mx FROM messages WHERE user_id=?", (uid,))
    return (to_int(r["n"], 0), to_int(r["mx"], 0)) if r else (0, 0)


# --------------------------------------------------------------------------- #
# 「已清理」图片的模糊小图
#
# 原图删掉以后，聊天里还留一张 320px、带高斯模糊的小图（像微信的“文件已过期”）：
# 看得出是什么画面，但读不出文字、认不出人脸，也不能下载或另存。
# 用系统自带的 ffmpeg 生成，没有 ffmpeg 就不生成，前端退回图标占位。
# 小图存 DATA_DIR/thumbs/<file_id>.jpg，跟着清理策略一起过期。
# --------------------------------------------------------------------------- #
FFMPEG = shutil.which("ffmpeg") or ""
THUMB_MAX = 320          # 长边像素
THUMB_BLUR = 5           # 高斯模糊 sigma，再大就只剩色块
THUMB_QUALITY = 4        # ffmpeg -q:v，数字越小越清晰
THUMB_LIMIT_MB = 30      # 超过这个大小不做小图（省 CPU）
THUMB_KEEP_DAYS = 30     # 小图保留天数，过期连同清理一起删


def thumb_dir():
    d = os.path.join(DATA_DIR, "thumbs")
    if not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)
    try:
        os.chmod(d, 0o700)           # 小图只给本服务读，别的系统账号看不到
    except OSError:
        pass
    return d


PREF_KEYS = ("cleanup_days", "cleanup_max_mb", "cleanup_interval_hours",
             "max_upload_mb", "thumb_keep")


def user_prefs_row(username):
    """读某用户的清理偏好；没有则按默认值补建一行。"""
    r = q1("SELECT * FROM user_prefs WHERE username=?", (username,))
    if not r:
        ex("INSERT OR IGNORE INTO user_prefs(username) VALUES(?)", (username,))
        r = q1("SELECT * FROM user_prefs WHERE username=?", (username,))
    return r


def pref_session_hours(username):
    """记住密码有效期：读用户自己的档位，0 = 跟随全局默认（新建账号继承）。"""
    try:
        v = to_int(user_prefs_row(username)["session_hours"], 0)
    except (KeyError, IndexError, TypeError):
        v = 0
    if v in (5, 24, 72, 168):
        return v
    return to_int(settings().get("session_hours"), 24) or 24


def pref_lan_guard(username):
    """公网访问安全提醒：-1 = 跟随全局，0/1 = 用户自己选。"""
    try:
        v = to_int(user_prefs_row(username)["lan_guard"], -1)
    except (KeyError, IndexError, TypeError):
        v = -1
    if v < 0:
        return to_int(settings().get("lan_guard"), 1) == 1
    return v == 1


def thumb_on_for(owner_name):
    """模糊小图开关按文件属主的偏好来。"""
    return to_int(user_prefs_row(owner_name)["thumb_keep"], 1) == 1


def thumb_path(fid):
    return os.path.join(thumb_dir(), "%d.jpg" % to_int(fid, 0))


def thumb_on():
    return to_int(settings().get("thumb_keep"), 1) == 1


def make_thumb(src, fid, owner_name=None):
    """把原图降级成一张模糊小图，成功返回 True。小图开关按属主偏好。"""
    if owner_name is not None and not thumb_on_for(owner_name):
        return False
    if not FFMPEG or not os.path.isfile(src):
        return False
    try:
        if os.path.getsize(src) > THUMB_LIMIT_MB * 1024 * 1024:
            return False
        dst = thumb_path(fid)
        vf = "scale=%d:-2:flags=lanczos,gblur=sigma=%d" % (THUMB_MAX, THUMB_BLUR)
        subprocess.run([FFMPEG, "-v", "error", "-y", "-i", src, "-vf", vf,
                        "-frames:v", "1", "-q:v", str(THUMB_QUALITY), dst],
                       timeout=25, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ok = os.path.isfile(dst) and os.path.getsize(dst) > 0
        if ok:
            try:
                os.chmod(dst, 0o600)
            except OSError:
                pass
        else:
            log("生成小图失败（ffmpeg 没输出）：%s" % src, "warn")
        return ok
    except Exception as e:
        log("生成小图失败 %s: %s" % (src, e), "warn")
        return False


def drop_thumb(fid):
    p = thumb_path(fid)
    try:
        if os.path.isfile(p):
            os.remove(p)
    except OSError:
        pass


def wipe_thumbs_for(username):
    """只删某用户文件对应的模糊小图（该用户关掉「保留模糊小图」时用）。"""
    d = os.path.join(DATA_DIR, "thumbs")
    if not os.path.isdir(d):
        return 0
    ids = set(str(r["id"]) for r in q(
        "SELECT f.id id FROM files f JOIN users us ON us.id=f.user_id WHERE us.username=?",
        (username,)))
    n = 0
    for name in os.listdir(d):
        fid = name.rsplit(".", 1)[0]
        if fid in ids:
            try:
                os.remove(os.path.join(d, name))
                n += 1
            except OSError:
                pass
    return n


def wipe_thumbs():
    """删掉全部小图（关掉「保留模糊小图」时用）。"""
    d = os.path.join(DATA_DIR, "thumbs")
    if not os.path.isdir(d):
        return 0
    n = 0
    for name in os.listdir(d):
        fp = os.path.join(d, name)
        try:
            if os.path.isfile(fp):
                os.remove(fp)
                n += 1
        except OSError:
            pass
    return n


def cleanup_thumbs():
    """删掉超过保留期的小图。"""
    d = os.path.join(DATA_DIR, "thumbs")
    if not os.path.isdir(d):
        return 0
    edge = time.time() - THUMB_KEEP_DAYS * 86400
    n = 0
    for name in os.listdir(d):
        fp = os.path.join(d, name)
        try:
            if os.path.isfile(fp) and os.path.getmtime(fp) < edge:
                os.remove(fp)
                n += 1
        except OSError:
            pass
    return n


def delete_file_ids(ids, keep_messages=False):
    """删除文件记录 + 磁盘文件。

    keep_messages=True：聊天里那条留着（文件没了会被前端渲染成「已清理」灰卡片），
    只用于文件库删除 / 定时清理；消息删除走 keep_messages=False，记录一起删。
    """
    n = 0
    cfg = settings()
    for fid in ids:
        row = q1("SELECT * FROM files WHERE id=?", (fid,))
        if not row:
            if not keep_messages:
                drop_thumb(fid)          # 文件行早没了，小图也跟着清掉，别留孤儿
            continue
        path = abs_path(row["rel"], cfg)
        is_img = (row["mime"] or "").startswith("image/")
        # 删原图之前先降级出一张小图：聊天里那条还能看到“是张什么图”
        if is_img and keep_messages and not os.path.isfile(thumb_path(fid)):
            make_thumb(path, fid, row["owner_name"])
        if under_root(path, cfg) and os.path.isfile(path):
            try:
                os.remove(path)
            except OSError as e:
                log("删除文件失败 %s: %s" % (path, e), "warn")
        if not keep_messages:
            drop_thumb(fid)                  # 消息都删了，小图也不留
        if keep_messages:
            ex("UPDATE messages SET file_name=?, file_size=?, file_mime=? WHERE file_id=?",
               (row["name"], row["size"], row["mime"], fid))
        else:
            ex("DELETE FROM messages WHERE file_id=?", (fid,))
        ex("DELETE FROM files WHERE id=?", (fid,))
        n += 1
    return n


def do_cleanup(days=None, max_mb=None, only_username=None):
    """清理旧文件。作用域与规则都按账号独立：每个用户只清自己的文件。

    only_username 指定时（立即清理）只清该用户自己的，参数取该用户自己的偏好；
    不指定时（定时任务）对所有用户逐个套用各自的规则——天数看各人文件年龄，
    容量上限按各人目录总量算，从老到新删到达标为止。谁清理谁的时间戳自己记。
    """
    kill = set()
    now = now_ts()
    # 显式传参（立即清理临时覆盖）优先，否则各用户用自己的偏好；
    # 注意 days/max_mb 在循环内会被重新赋值，必须先把"是否显式传入"存下来
    days_arg, max_mb_arg = days, max_mb
    if only_username:
        scopes = [only_username]
    else:
        scopes = [r["username"] for r in q("SELECT username FROM users")]
    for uname in scopes:
        p = user_prefs_row(uname)
        days = to_int(p["cleanup_days"], 0) if days_arg is None else to_int(days_arg, 0)
        max_mb = to_int(p["cleanup_max_mb"], 0) if max_mb_arg is None else to_int(max_mb_arg, 0)
        rows = q("SELECT id,size,created_at FROM files WHERE owner_name=? ORDER BY created_at ASC, id ASC", (uname,))
        if days > 0:
            edge = now - days * 86400
            for r in rows:
                if r["created_at"] < edge:
                    kill.add(r["id"])
        if max_mb > 0:
            total = sum(r["size"] or 0 for r in rows)
            limit = max_mb * 1024 * 1024
            if total > limit:
                need = total - limit
                for r in rows:          # 已按 created_at ASC 排序，从最老开始
                    if need <= 0:
                        break
                    kill.add(r["id"])
                    need -= (r["size"] or 0)
        # 每个用户记自己的清理时间（供各自的检查间隔判断）
        ex("UPDATE user_prefs SET last_cleanup_at=? WHERE username=?", (now, uname))
    # 定时清理只清文件，聊天记录留着（显示成「已清理」），别把历史对话一起抹掉
    n = delete_file_ids(sorted(kill), keep_messages=True) if kill else 0
    # 顺手清掉过期会话
    ex("DELETE FROM sessions WHERE expires_at<?", (now,))
    if n:
        log("定期清理：删除 %d 个文件" % n)
    return n


def cleanup_loop():
    while not _STOP.wait(60):
        try:
            now = time.time()
            # 每个用户按自己的检查间隔触发；全部用户都未到期则跳过
            due = False
            for r in q("SELECT username, cleanup_interval_hours, last_cleanup_at FROM user_prefs"):
                iv = max(1, to_int(r["cleanup_interval_hours"], 24)) * 3600
                if now - to_int(r["last_cleanup_at"], 0) >= iv:
                    due = True
                    break
            if not due and now - _CLEAN_AT[0] < 6 * 3600:
                continue
            _CLEAN_AT[0] = now
            do_cleanup()              # 内部按各人偏好与间隔逐用户执行
            cleanup_thumbs()
            ex("DELETE FROM sessions WHERE expires_at<?", (now_ts(),))
        except Exception as e:
            log("清理任务异常：%s" % e, "error")


# --------------------------------------------------------------------------- #
# 备份 / 恢复（只含数据库：账号、聊天记录、文件清单、设置；不含文件本体）
# --------------------------------------------------------------------------- #
BACKUP_MAX_BYTES = 128 * 1024 * 1024        # 恢复包上限
BACKUP_KEEP = 3                             # 恢复前留的旧库份数
BACKUP_TABLES = ("users", "messages", "files", "settings")
BACKUP_NOTE = ("这个包只含数据库（账号、聊天记录、文件清单、全部设置），"
               "不含文件本体；换机器时请另外把存储目录一起拷走。")
_RESTORING = threading.Event()


def restart_soon(delay=1.0):
    """发完响应后 execv 重启自己（和在线升级同一招，PID 不变）。"""
    argv = [sys.executable, os.path.abspath(sys.argv[0])] + list(sys.argv[1:])
    threading.Timer(delay, lambda: os.execv(sys.executable, argv)).start()


def backup_db_copy(dest):
    """用 sqlite 在线备份接口导一份一致的库，不阻塞正常读写。"""
    src = sqlite3.connect(DB_PATH, timeout=30)
    try:
        dst = sqlite3.connect(dest)
        try:
            with dst:
                src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()


def backup_zip_path():
    """生成临时备份包，返回路径（调用方负责删）。"""
    tmpdb = os.path.join(DATA_DIR, ".backup-%s.db" % secrets.token_hex(6))
    out = os.path.join(DATA_DIR, ".backup-%s.zip" % secrets.token_hex(6))
    backup_db_copy(tmpdb)
    try:
        cfg = settings()
        manifest = {
            "app": APP_NAME,
            "version": VERSION,
            "created_at": now_ts(),
            "created_at_text": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "counts": {
                "users": to_int(q1("SELECT count(*) n FROM users")["n"], 0),
                "messages": to_int(q1("SELECT count(*) n FROM messages")["n"], 0),
                "files": to_int(q1("SELECT count(*) n FROM files")["n"], 0),
            },
            "storage_root": cfg["storage_root"],
            "note": BACKUP_NOTE,
        }
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            z.write(tmpdb, "app.db")
            z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            z.writestr("README.txt", "%s v%s 备份\n生成时间：%s\n\n%s\n" % (
                APP_NAME, VERSION, manifest["created_at_text"], BACKUP_NOTE))
    finally:
        try:
            os.remove(tmpdb)
        except OSError:
            pass
    return out


def backup_prune():
    """只留最近几份 app.db.bak-*，别把配置盘塞满。"""
    items = []
    for name in os.listdir(DATA_DIR):
        if name.startswith("app.db.bak-"):
            fp = os.path.join(DATA_DIR, name)
            try:
                items.append((os.path.getmtime(fp), fp))
            except OSError:
                pass
    items.sort(reverse=True)
    for _ts, fp in items[BACKUP_KEEP:]:
        try:
            os.remove(fp)
        except OSError:
            pass


def backup_restore_from_zip(src):
    """校验备份包并把库换上去。成功返回统计；调用方随后重启。"""
    tmpdb = os.path.join(DATA_DIR, ".restore-%s.db" % secrets.token_hex(6))
    try:
        if not zipfile.is_zipfile(src):
            raise ValueError("不是有效的 zip 备份包")
        with zipfile.ZipFile(src) as z:
            if "app.db" not in z.namelist():
                raise ValueError("备份包里没有 app.db，可能选错了文件")
            zi = z.getinfo("app.db")
            if zi.file_size <= 0 or zi.file_size > BACKUP_MAX_BYTES:
                raise ValueError("备份库大小异常：%d 字节" % zi.file_size)
            with z.open(zi) as fh, open(tmpdb, "wb") as out:
                shutil.copyfileobj(fh, out, CHUNK)
        with open(tmpdb, "rb") as fh:
            if fh.read(16) != b"SQLite format 3\x00":
                raise ValueError("备份包里的 app.db 不是 SQLite 数据库")
        con = sqlite3.connect("file:%s?mode=ro" % urllib.parse.quote(tmpdb), uri=True)
        try:
            tables = {r[0] for r in con.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            missing = [t for t in BACKUP_TABLES if t not in tables]
            if missing:
                raise ValueError("备份里缺少数据表：%s" % "、".join(missing))
            row = con.execute("PRAGMA quick_check").fetchone()
            if not row or str(row[0]).lower() != "ok":
                raise ValueError("备份库自检没通过：%s" % (row[0] if row else "未知"))
            counts = {t: to_int(con.execute("SELECT count(*) FROM %s" % t).fetchone()[0], 0)
                      for t in ("users", "messages", "files")}
        finally:
            con.close()

        # 先落成暂存文件：数据库正在被多个线程打开，直接改名在 Windows 上会失败，
        # 干脆交给重启后的新进程在打开数据库之前换掉（Linux / Windows 都稳）。
        staged = DB_PATH + ".restore"
        try:
            if os.path.isfile(staged):
                os.remove(staged)
            os.replace(tmpdb, staged)
        except OSError as e:
            raise ValueError("写入暂存库失败：%s" % e)
        log("已接收备份：%d 个账号 / %d 条消息 / %d 个文件记录，等待重启后换库"
            % (counts["users"], counts["messages"], counts["files"]))
        return {"restored": counts, "staged": True, "restart": True}
    finally:
        for fp in (tmpdb, tmpdb + "-wal", tmpdb + "-shm"):
            try:
                if os.path.isfile(fp):
                    os.remove(fp)
            except OSError:
                pass


def apply_staged_restore():
    """启动时执行：有 app.db.restore 就替换当前库，旧库改名留档。"""
    staged = DB_PATH + ".restore"
    if not os.path.isfile(staged):
        return False
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    old = DB_PATH + ".bak-" + ts
    try:
        if os.path.isfile(DB_PATH):
            try:
                os.replace(DB_PATH, old)
            except OSError:
                os.remove(DB_PATH)          # 旧进程刚退出，个别平台还不让改名
        for ext in ("-wal", "-shm"):
            fp = DB_PATH + ext
            if os.path.isfile(fp):
                os.remove(fp)
        os.replace(staged, DB_PATH)
        for ext in ("-wal", "-shm"):     # 校验时留下的空日志一起收掉
            fp = staged + ext
            if os.path.isfile(fp):
                os.remove(fp)
        log("已从备份恢复数据库，旧库留在 %s" % os.path.basename(old))
    except OSError as e:
        log("恢复数据库失败（%s），暂存文件留在 %s" % (e, staged), "error")
        return False
    backup_prune()
    return True


# --------------------------------------------------------------------------- #
# 在线自升级（做法参考 GhubFreeBox）
#
# 纯 Python 应用没有可替换的二进制，升级的等价物是「代码包」：
# Release 里的 ifreetrans-<版本>-code.zip 内含 main.py + web/*，
# 解到 DATA_DIR/runtime/ 当覆盖层；覆盖层版本比程序目录高时 execv 切过去
# （PID 不变、不用 root，也不影响 fpk 覆盖安装）。
# --------------------------------------------------------------------------- #
UPDATE_REPO = "lelewin/ifreetrans"
UPDATE_API = "https://api.github.com/repos/%s/releases/latest" % UPDATE_REPO
UPDATE_PAGE = "https://github.com/%s" % UPDATE_REPO
RUNTIME_DIR = "runtime"
RUNTIME_MANIFEST = "update.json"
UPDATE_CHECK_TTL = 300              # 5 分钟缓存，避免触发 GitHub 限流
UPDATE_MAX_BYTES = 16 * 1024 * 1024
_update_cache = {"at": 0, "data": None}
_update_lock = threading.Lock()
_update_progress = {"phase": "idle", "done": 0, "total": 0,
                    "source": "", "message": "", "at": 0}

# 加速源预设（界面上一键追加）；都失败会回落直连 GitHub
MIRROR_PRESETS = [
    ("gh-proxy.com", "https://gh-proxy.com/"),
    ("ghfast.top", "https://ghfast.top/"),
    ("ghproxy.net", "https://ghproxy.net/"),
]


def mirror_list(cfg=None):
    """把设置里的多行前缀解析成列表。逗号、分号也能当分隔符。"""
    cfg = cfg or settings()
    raw = str(cfg.get("update_mirrors") or "")
    for sep in (",", "，", ";", "；"):
        raw = raw.replace(sep, "\n")
    out = []
    for line in raw.splitlines():
        p = " ".join(line.split()).strip()
        if not p or p.startswith("#") or not re.match(r"^https?://", p, re.I):
            continue
        if not p.endswith("/"):
            p += "/"
        if p not in out:
            out.append(p)
    return out


def mirror_url(prefix, url):
    """gh-proxy 这类服务的用法是「前缀 + 原始完整 URL」。"""
    return prefix.rstrip("/") + "/" + url.lstrip("/")


def url_label(url, origin=None):
    if origin and url == origin:
        return "直连"
    try:
        return urllib.parse.urlsplit(url).hostname or url
    except Exception:
        return url


def update_download_urls(url, cfg=None):
    """更新包的候选地址：加速前缀优先，最后回落直连。

    只用于「下载代码包」；查版本走 GitHub API 不动（镜像会缓存 Release 列表，
    新版本发了也返回旧的，反而误判）。
    """
    out = [mirror_url(p, url) for p in mirror_list(cfg)]
    out.append(url)
    return out


def update_progress(phase=None, done=None, total=None, source=None, message=None):
    if phase is not None:
        _update_progress["phase"] = phase
    if done is not None:
        _update_progress["done"] = int(done)
    if total is not None:
        _update_progress["total"] = int(total)
    if source is not None:
        _update_progress["source"] = source
    if message is not None:
        _update_progress["message"] = message
    _update_progress["at"] = now_ts()
    return dict(_update_progress)


def ver_tuple(v):
    """1.0.52 -> (1,0,52)；忽略 v 前缀与非数字尾巴，方便比较。"""
    s = str(v or "").strip().lstrip("vV")
    parts = []
    for p in s.split(".")[:4]:
        m = re.match(r"^(\d+)", p)
        parts.append(int(m.group(1)) if m else 0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts)


def runtime_info():
    """读覆盖层版本信息，没有覆盖层返回 None。"""
    try:
        p = os.path.join(DATA_DIR, RUNTIME_DIR, RUNTIME_MANIFEST)
        if not os.path.isfile(p):
            return None
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else None
    except Exception:
        return None


def apply_overlay():
    """启动时调用：覆盖层版本更高就原地 execv 切过去（PID 不变）。"""
    info = runtime_info()
    if not info:
        return
    main_file = os.path.join(DATA_DIR, RUNTIME_DIR, "main.py")
    if not os.path.isfile(main_file):
        return
    if ver_tuple(info.get("version")) <= ver_tuple(VERSION):
        return
    try:
        log("在线升级：切换到覆盖层 v%s（当前 v%s）" % (info.get("version"), VERSION))
        sys.stdout.flush()
        os.execv(sys.executable, [sys.executable, main_file] + sys.argv[1:])
    except Exception as e:
        log("切换覆盖层失败：%s" % e, "error")


def update_check(force=False):
    """查最新 Release 里的代码包。"""
    now = time.time()
    if not force and _update_cache["data"] and now - _update_cache["at"] < UPDATE_CHECK_TTL:
        return dict(_update_cache["data"])
    url = UPDATE_API + "?_cb=%d" % int(now * 1000)     # 随机串强制回源，绕过缓存
    req = urllib.request.Request(url, headers={
        "Accept": "application/vnd.github+json",
        "User-Agent": UA,
        "Cache-Control": "no-cache",
    })
    data, err = None, ""
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        err = ("更新源里还没有发布过版本（%s）" % UPDATE_REPO) if e.code == 404 \
            else ("检查失败：HTTP %s" % e.code)
    except Exception as e:
        err = "检查失败：%s" % str(e)[:120]
    if not isinstance(data, dict):
        res = {"current": VERSION, "available": False,
               "error": err or "检查失败：无法连接更新源", "page_url": UPDATE_PAGE}
        _update_cache.update(at=now, data=res)
        return dict(res)
    tag = str(data.get("tag_name") or "")
    latest = tag.lstrip("vV")
    asset = None
    for a in (data.get("assets") or []):
        n = str(a.get("name") or "")
        if re.match(r"^(?:ifreetrans|lantransfer)-[\d.]+-code\.zip$", n):
            asset = a
            break
    notes = str(data.get("body") or "").strip()
    if len(notes) > 1200:
        notes = notes[:1200] + "…"
    res = {
        "current": VERSION,
        "latest": latest,
        "available": bool(asset) and ver_tuple(latest) > ver_tuple(VERSION),
        "asset": asset.get("name") if asset else "",
        "asset_size": asset.get("size") if asset else 0,
        "download_url": asset.get("browser_download_url") if asset else "",
        "sha256": (asset.get("digest") or "").split(":", 1)[-1] if asset else "",
        "published_at": data.get("published_at") or "",
        "notes": notes,
        "page_url": data.get("html_url") or UPDATE_PAGE,
    }
    _update_cache.update(at=now, data=res)
    return dict(res)


def update_status():
    """给「关于」面板看的状态：已装覆盖层版本 + 下载进度 + 加速源。"""
    info = runtime_info() or {}
    return {
        "current": VERSION,
        "repo": UPDATE_REPO,
        "repo_url": UPDATE_PAGE,
        "overlay_version": str(info.get("version") or ""),
        "installed_at": to_int(info.get("installed_at"), 0),
        "mirrors": mirror_list(),
        "mirror_presets": [{"name": n, "prefix": p} for n, p in MIRROR_PRESETS],
        "progress": dict(_update_progress),
    }


def _download_one(url, dest, expect_sha, label=""):
    """从一个地址下载代码包并校验 sha256；返回文件大小。"""
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    h = hashlib.sha256()
    done = 0
    update_progress(phase="downloading", done=0, total=0,
                    source=label or url, message="正在下载新版本")
    with urllib.request.urlopen(req, timeout=60) as r, open(dest, "wb") as fh:
        total = to_int(r.headers.get("Content-Length"), 0)
        update_progress(total=total)
        while True:
            chunk = r.read(CHUNK)
            if not chunk:
                break
            done += len(chunk)
            if done > UPDATE_MAX_BYTES:
                raise IOError("代码包超过 %d MB，已中止" % (UPDATE_MAX_BYTES // 1048576))
            fh.write(chunk)
            h.update(chunk)
            update_progress(done=done)
    got = h.hexdigest()
    if expect_sha and got != expect_sha:
        raise IOError("校验失败：期望 %s… 实际 %s…" % (expect_sha[:8], got[:8]))
    return done


def _download(url, dest, expect_sha):
    """按加速源顺序逐个尝试，都失败才回落直连；返回文件大小。"""
    urls = update_download_urls(url)
    last = None
    for i, u in enumerate(urls):
        label = url_label(u, url)
        try:
            return _download_one(u, dest, expect_sha, label)
        except Exception as e:              # noqa: BLE001 换下一个源
            last = e
            if i + 1 < len(urls):
                update_progress(message="%s 没走通，换下一个源" % label)
                continue
            break
    raise last if last else IOError("下载失败")


def update_install():
    """后台线程：查版本 → 下载 → 解压到覆盖层 → execv 重启。"""
    with _update_lock:
        try:
            update_progress(phase="checking", done=0, total=0, source="", message="正在查询最新版本")
            info = update_check(force=True)
            if info.get("error"):
                return update_progress(phase="error", message=info["error"])
            if not info.get("available"):
                return update_progress(phase="idle", message="当前已是最新版本")
            if not info.get("download_url") or not info.get("sha256"):
                return update_progress(phase="error", message="该版本没有可用的代码包或校验值")
            data_dir = DATA_DIR
            tmp = os.path.join(data_dir, ".update-%s.zip" % secrets.token_hex(6))
            _download(info["download_url"], tmp, info["sha256"])
            update_progress(phase="installing", message="正在解压并安装")
            dest = os.path.join(data_dir, RUNTIME_DIR)
            os.makedirs(dest, exist_ok=True)
            with zipfile.ZipFile(tmp) as z:
                for name in z.namelist():
                    norm = os.path.normpath(name)
                    if norm.startswith("..") or os.path.isabs(norm):
                        continue                      # 防路径穿越
                    if norm.split(os.sep)[0] not in ("main.py", "web"):
                        continue                      # 只收 main.py 和 web/*
                    target = os.path.join(dest, norm)
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    with z.open(name) as src, open(target, "wb") as out:
                        shutil.copyfileobj(src, out)
            with open(os.path.join(dest, RUNTIME_MANIFEST), "w", encoding="utf-8") as f:
                json.dump({"version": info["latest"], "installed_at": now_ts(),
                           "from": info.get("page_url") or UPDATE_PAGE}, f)
            try:
                os.remove(tmp)
            except OSError:
                pass
            update_progress(phase="done", message="v%s 已安装，正在重启" % info["latest"])
            log("在线升级：已安装 v%s，重启到覆盖层" % info["latest"])
            main_file = os.path.join(dest, "main.py")
            threading.Timer(1.2, lambda: os.execv(
                sys.executable, [sys.executable, main_file] + sys.argv[1:])).start()
        except Exception as e:
            update_progress(phase="error", message=str(e)[:180])


# --------------------------------------------------------------------------- #
# HTTP 服务
# --------------------------------------------------------------------------- #
def _guard(fn):
    """do_GET/do_POST 顶层兜底：任何未预期异常都回 500 JSON 并写日志，
    而不是让 socketserver 打完 traceback 直接断连（客户端表现为页面打不开）。"""
    def wrap(self, *a):
        try:
            return fn(self, *a)
        except (BrokenPipeError, ConnectionResetError):
            raise                       # 客户端主动断开，无需也不应再回包
        except Exception:
            log("请求处理异常（%s %s）：%s" % (fn.__name__, getattr(self, "path", "?"),
                                              traceback.format_exc()), "error")
            try:
                self.close_connection = True
                self.send_error_json(500, "服务器内部错误，请稍后重试")
            except Exception:
                pass                    # 响应可能已写出半截，此时只能断开
    return wrap


class ConnLimitMixin:
    """复用 freebox 的连接上限：防止大文件把线程打满。"""

    def process_request(self, request, client_address):
        with _lock:
            n = getattr(self, "_n", 0)
            if n >= MAX_CONN:
                try:
                    request.close()
                except Exception:
                    pass
                return
            self._n = n + 1
        try:
            return super().process_request(request, client_address)
        finally:
            with _lock:
                self._n -= 1


class ConnLimitHTTPServer(ConnLimitMixin, ThreadingHTTPServer):
    daemon_threads = True


class Handler(BaseHTTPRequestHandler):
    server_version = UA
    protocol_version = "HTTP/1.1"

    _dev = ""
    _dev_new = False
    _dev_sent = False

    def log_message(self, fmt, *args):
        pass  # 静默访问日志，避免大文件刷屏

    def device(self):
        """当前浏览器的设备令牌；没有则生成一个，并在本次响应里下发 Cookie。"""
        if not self._dev:
            tok = cookie_value(self.headers, DEVICE_COOKIE)
            if len(tok) < 16:          # 空值或被篡改的短值一律重建
                tok = secrets.token_urlsafe(18)
                self._dev_new = True
            self._dev = tok
            touch_device(tok)
        return self._dev

    def end_headers(self):
        if self._dev_new and not self._dev_sent and self._dev:
            self._dev_sent = True
            self.send_header("Set-Cookie", device_cookie_header(self._dev))
        # 这几个头每个响应都带：禁 MIME 嗅探、禁被别的站内嵌、不带 referrer
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Referrer-Policy", "no-referrer")
        BaseHTTPRequestHandler.end_headers(self)

    # ---------- 响应helper ----------
    def send_json(self, obj, status=200, extra_headers=None):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_error_json(self, status, msg):
        self.send_json({"ok": False, "error": msg}, status)

    def serve_static(self, path):
        """白名单内的网页文件免登录返回；命中返回 True，未命中返回 False。"""
        item = STATIC_FILES.get(path)
        if not item:
            return False
        name, ctype = item
        fp = os.path.join(WEB_DIR, name)
        try:
            st = os.stat(fp)
        except OSError:
            self.send_error_json(404, "网页文件缺失")
            return True
        key = (st.st_mtime_ns, st.st_size)
        hit = _STATIC_CACHE.get(name)
        if hit and hit[0] == key:
            body = hit[1]
        else:
            try:
                with open(fp, "rb") as fh:
                    body = fh.read()
            except OSError:
                self.send_error_json(500, "网页文件读取失败")
                return True
            _STATIC_CACHE[name] = (key, body)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass
        return True

    def send_file_stream(self, fp, ctype, cache_control, disposition=None):
        """流式发送本地文件：按 CHUNK 分片，不把整张图读进内存。
        返回 False 表示文件不可读（调用方据此回 404），此时未发送任何响应。"""
        try:
            fh = open(fp, "rb")            # 先打开再取大小：失败时还没发响应头，可干净回 404
        except OSError:
            return False
        with fh:
            size = os.fstat(fh.fileno()).st_size   # 大小与后续读取用同一个 fd，不会写超 Content-Length
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", cache_control)
            if disposition:
                self.send_header("Content-Disposition", disposition)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            try:
                while True:
                    chunk = fh.read(CHUNK)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass                        # 客户端中途断开，属正常
        return True

    def read_json(self, limit=2 * 1024 * 1024):
        """读 JSON 请求体；超过 limit 直接当空对象处理并断开，避免被大包打爆内存。"""
        try:
            n = to_int(self.headers.get("Content-Length"), 0)
            if n > limit:
                self.close_connection = True
                return {}
            raw = self.rfile.read(n) if n > 0 else b""
            return json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return {}

    def route(self):
        p = urllib.parse.urlsplit(self.path).path
        return p[:-1] if len(p) > 1 and p.endswith("/") else p

    def query(self):
        return urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)

    def current(self):
        return session_user(cookie_token(self.headers))

    def require(self):
        u = self.current()
        if not u:
            self.send_error_json(401, "请先登录")
            return None
        return u

    def require_admin(self):
        u = self.require()
        if not u:
            return None
        if not u["is_admin"]:
            self.send_error_json(403, "仅管理员可操作")
            return None
        return u

    def client_ip(self):
        for h in ("X-Forwarded-For", "X-Real-IP"):
            v = (self.headers.get(h) or "").strip()
            if v:
                return v.split(",")[0].strip()
        try:
            return self.client_address[0]
        except Exception:
            return ""

    def client_is_lan(self):
        return is_lan_ip(self.client_ip())

    def client_is_https(self):
        v = (self.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
        return v == "https" or (self.headers.get("X-Forwarded-SSL") or "").strip().lower() == "on"

    # ---------- GET ----------
    def do_GET(self):
        self.device()          # 每个请求都确认设备令牌（必要时下发 Cookie）
        path = self.route()
        if path == "/api/health":
            return self.send_json({"ok": True, "version": VERSION})
        if path == "/api/state":
            cfg = settings()
            u = self.current()
            return self.send_json({
                "ok": True,
                "version": VERSION,
                "need_setup": q1("SELECT 1 FROM users LIMIT 1") is None,
                "lan_guard": (pref_lan_guard(u["username"]) if u else (cfg.get("lan_guard") != "0")),
                "remote": not self.client_is_lan(),
                "https": self.client_is_https(),
                "session_hours": to_int(cfg.get("session_hours"), 0),
                "user": (user_payload(u) if u else None),
            })
        # 网页与资源免登录加载，否则登录/注册界面渲染不出来
        if self.serve_static(path):
            return
        u = self.require()
        if not u:
            return

        if path == "/api/me":
            return self.send_json({"ok": True, "user": user_payload(u)})

        if path == "/api/me/prefs":
            p = user_prefs_row(u["username"])
            return self.send_json({"ok": True, "prefs": {
                "cleanup_days": to_int(p["cleanup_days"], 0),
                "cleanup_max_mb": to_int(p["cleanup_max_mb"], 0),
                "cleanup_interval_hours": max(1, to_int(p["cleanup_interval_hours"], 24)),
                "max_upload_mb": to_int(p["max_upload_mb"], 500),
                "thumb_keep": to_int(p["thumb_keep"], 1) == 1,
                "session_hours": pref_session_hours(u["username"]),
                "lan_guard": pref_lan_guard(u["username"]),
            }})

        # 我自己的空间占用（所有账号可见）：已用 / 配额上限 / 剩余 / 磁盘剩余
        if path == "/api/quota":
            cfg = settings()
            used = user_used_bytes(user_root(u, cfg))
            limit = quota_limit_bytes(u)
            try:
                disk_free = shutil.disk_usage(os.path.abspath(cfg["storage_root"])).free
            except Exception:
                disk_free = 0
            return self.send_json({"ok": True, "used_bytes": used,
                                   "quota_mb": max(0, limit // (1024 * 1024)),
                                   "free_bytes": (max(0, limit - used) if limit > 0 else None),
                                   "disk_free": disk_free})

        # 已清理图片的模糊小图：只给本人，且只能 inline 看，不能当附件下载
        m = re.match(r"^/api/thumb/(\d+)$", path)
        if m:
            fid = int(m.group(1))
            own = q1("SELECT 1 x FROM messages WHERE file_id=? AND user_id=? LIMIT 1", (fid, u["id"])) \
                or q1("SELECT 1 x FROM files WHERE id=? AND user_id=? LIMIT 1", (fid, u["id"]))
            if not own:
                return self.send_error_json(404, "没有这张图")
            fp = thumb_path(fid)
            if not os.path.isfile(fp):
                return self.send_error_json(404, "没有小图")
            self.send_file_stream(fp, "image/jpeg", "private, max-age=600",
                                  'inline; filename="thumb.jpg"')
            return

        # 关于 / 在线更新
        if path == "/api/update/check":
            # 检查更新仅管理员；普通用户只需版本号与项目地址（走 /api/update/status）
            if not to_int(u["is_admin"], 0):
                return self.send_error_json(403, "仅管理员可检查更新")
            force = (self.query().get("force") or [""])[0] == "1"
            return self.send_json({"ok": True, **update_check(force)})
        if path == "/api/update/status":
            return self.send_json({"ok": True, **update_status()})

        # 读取用户头像图片（登录后可看）
        if path.startswith("/api/avatar/"):
            uid = to_int(path.rsplit("/", 1)[1], 0)
            row = q1("SELECT * FROM users WHERE id=?", (uid,))
            if not row:
                return self.send_error_json(404, "用户不存在")
            name, _ = avatar_info(row)
            if not name:
                return self.send_error_json(404, "未设置头像")
            fpath = os.path.join(avatar_dir(), name)
            ext = name.rsplit(".", 1)[-1].lower()
            if not self.send_file_stream(fpath, AVATAR_MIME.get(ext, "image/png"), "no-cache"):
                return self.send_error_json(404, "头像文件缺失")
            return

        # 读取聊天背景图片（登录后可看；老地址，等价于用 wallpaper 接口）
        if path.startswith("/api/chatbg/"):
            uid = to_int(path.rsplit("/", 1)[1], 0)
            row = q1("SELECT * FROM users WHERE id=?", (uid,))
            if not row:
                return self.send_error_json(404, "用户不存在")
            name = chatbg_name(row)
            if not name:
                return self.send_error_json(404, "未设置聊天背景")
            fpath = os.path.join(wall_dir(), name)
            ext = name.rsplit(".", 1)[-1].lower()
            if not self.send_file_stream(fpath, WALL_MIME.get(ext, "image/jpeg"), "no-cache"):
                return self.send_error_json(404, "背景图片缺失")
            return

        # 壁纸库图片（自己上传的只有本人能取；必应图登录后都能取）
        if path.startswith("/api/wallpaper/"):
            name = urllib.parse.unquote(path.rsplit("/", 1)[1])
            if not wall_ok(name):
                return self.send_error_json(400, "文件名不合法")
            own = wall_owner(name)
            if own and own != u["id"]:
                return self.send_error_json(403, "无权访问这张壁纸")
            fpath = os.path.join(wall_dir(), name)
            ext = name.rsplit(".", 1)[-1].lower()
            if not self.send_file_stream(fpath, WALL_MIME.get(ext, "image/jpeg"), "public, max-age=86400"):
                return self.send_error_json(404, "壁纸不存在")
            return

        # 壁纸库列表：必应图全站可见，自己上传的只列自己的
        if path == "/api/wallpapers":
            items = []
            try:
                names = os.listdir(wall_dir())
            except OSError:
                names = []
            for fn in names:
                if not wall_ok(fn):
                    continue
                own = wall_owner(fn)
                if own and own != u["id"]:
                    continue
                try:
                    stt = os.stat(os.path.join(wall_dir(), fn))
                except OSError:
                    continue            # 列目录和取大小之间文件被删（另一设备删壁纸）是正常竞态
                items.append({"name": fn, "kind": wall_kind(fn), "owner": own,
                              "size": stt.st_size, "ts": int(stt.st_mtime),
                              "url": "/api/wallpaper/" + fn})
            items.sort(key=lambda x: (-x["ts"], x["name"]))
            return self.send_json({"ok": True, "items": items, "used": chatbg_name(u)})

        # 必应每日壁纸：列表（仅元数据）
        if path == "/api/bing/list":
            n = min(16, max(1, to_int((self.query().get("n") or ["8"])[0], 8)))
            try:
                items = bing_list_cached(n)
            except Exception as e:
                log("必应壁纸列表获取失败：%s" % e, "warn")
                return self.send_error_json(502, "必应壁纸获取失败，请检查 NAS 能否访问 cn.bing.com")
            return self.send_json({"ok": True, "items": items})

        # 必应每日壁纸：图片（本地磁盘优先，没有就下载后落盘）
        if path.startswith("/api/bing/img/"):
            date = path.rsplit("/", 1)[1]
            if not re.match(r"^\d{8}$", date or ""):
                return self.send_error_json(400, "日期不合法")
            if not bing_have(date):
                try:
                    items = bing_list_cached(8)
                    src = ""
                    for it in items:
                        if it["date"] == date:
                            src = it["src"]
                            break
                    if not src:
                        return self.send_error_json(404, "该壁纸已不在必应列表里")
                    bing_download(date, src)
                except Exception as e:
                    log("必应壁纸下载失败（%s）：%s" % (date, e), "warn")
                    return self.send_error_json(502, "壁纸下载失败")
            if not self.send_file_stream(bing_path(date), "image/jpeg", "public, max-age=604800"):
                return self.send_error_json(404, "壁纸文件缺失")
            return

        if path == "/api/messages":
            since = to_int((self.query().get("since") or ["0"])[0], 0)
            limit = min(500, max(1, to_int((self.query().get("limit") or ["300"])[0], 300)))
            rows = q("SELECT * FROM messages WHERE user_id=? AND id>? ORDER BY id ASC LIMIT ?",
                     (u["id"], since, limit))
            me = self.device()
            # 已登记过的设备令牌 = 真实存在的其他设备；
            # 从未登记过的（升级前的老数据、"web" 等占位值）视为本机历史消息，仍显示在右侧。
            known = {x["token"] for x in q("SELECT token FROM devices")}
            out = []
            for r in rows:
                did = r["device_id"] or ""
                mine = (did == me) or (did not in known)
                item = {
                    "id": r["id"], "kind": r["kind"], "text": r["text"],
                    "mine": bool(mine),
                    "created_at": r["created_at"],
                }
                if r["kind"] == "file" and r["file_id"]:
                    f = q1("SELECT * FROM files WHERE id=?", (r["file_id"],))
                    if f:
                        item["file"] = {
                            "id": f["id"], "name": f["name"], "size": f["size"],
                            "mime": f["mime"], "created_at": f["created_at"],
                        }
                    else:
                        # 文件已被清理（文件库删了 / 定时清理）：记录留着，前端显示「已清理」灰卡片
                        item["cleaned"] = True
                        item["file"] = {
                            "id": r["file_id"], "name": r["file_name"] or "已清理的文件",
                            "size": r["file_size"] or 0, "mime": r["file_mime"] or "",
                            "created_at": r["created_at"],
                        }
                out.append(item)
            head = head_of(u["id"])
            return self.send_json({"ok": True, "messages": out,
                                   "total": head[0], "max_id": head[1]})

        # 轻量对账：前端定时只问这一句，条数 / 最大 id 变了才整段重拉
        if path == "/api/messages/head":
            head = head_of(u["id"])
            return self.send_json({"ok": True, "total": head[0], "max_id": head[1]})

        if path.startswith("/api/files/"):
            fid = to_int(path.rsplit("/", 1)[1], 0)
            if fid:
                return self.serve_file(fid, u)

        if path == "/api/search":
            kw = (self.query().get("q") or [""])[0].strip()
            kind = (self.query().get("type") or ["all"])[0]
            limit = min(100, max(1, to_int((self.query().get("limit") or ["60"])[0], 60)))
            if not kw:
                return self.send_json({"ok": True, "items": [], "total": 0})
            # LIKE 里的 % _ \ 要转义，否则搜 % 会把所有消息都捞出来
            pat = "%" + kw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            where = ["m.user_id = ?",
                     "(m.text LIKE ? ESCAPE '\\' OR IFNULL(f.name, m.file_name) LIKE ? ESCAPE '\\')"]
            args = [u["id"], pat, pat]
            if kind in ("file", "text"):
                where.append("m.kind = ?")
                args.append(kind)
            frm = (" FROM messages m LEFT JOIN files f ON f.id = m.file_id WHERE "
                   + " AND ".join(where))
            cnt = q1("SELECT COUNT(*) AS n" + frm, tuple(args))
            total = to_int(cnt["n"], 0) if cnt else 0
            rows = q("SELECT m.*, f.name AS f_name, f.size AS f_size, f.mime AS f_mime"
                     + frm + " ORDER BY m.id DESC LIMIT ?", tuple(args + [limit]))
            me = self.device()
            known = {x["token"] for x in q("SELECT token FROM devices")}
            items = []
            for r in rows:
                did = r["device_id"] or ""
                it = {"id": r["id"], "kind": r["kind"], "text": r["text"] or "",
                      "mine": bool((did == me) or (did not in known)),
                      "created_at": r["created_at"]}
                if r["kind"] == "file" and r["file_id"]:
                    if r["f_name"]:
                        it["file"] = {"id": r["file_id"], "name": r["f_name"],
                                      "size": r["f_size"], "mime": r["f_mime"] or ""}
                    else:      # 文件已清理，用消息里存的快照
                        it["cleaned"] = True
                        it["file"] = {"id": r["file_id"], "name": r["file_name"] or "已清理的文件",
                                      "size": r["file_size"] or 0, "mime": r["file_mime"] or ""}
                items.append(it)
            return self.send_json({"ok": True, "items": items, "total": total})

        if path == "/api/library":
            sort = (self.query().get("sort") or ["created"])[0]
            order = (self.query().get("order") or ["desc"])[0]
            col = "size" if sort == "size" else ("name" if sort == "name" else "created_at")
            direction = "ASC" if order == "asc" else "DESC"
            rows = q("SELECT * FROM files WHERE user_id=? ORDER BY %s %s, id %s" %
                     (col, direction, direction), (u["id"],))
            out = [{
                "id": r["id"], "name": r["name"], "size": r["size"], "mime": r["mime"],
                "created_at": r["created_at"], "owner_name": r["owner_name"],
            } for r in rows]
            return self.send_json({"ok": True, "files": out,
                                   "total": sum(x["size"] for x in out)})

        if path == "/api/settings":
            # GET 放开给所有登录用户（只读）：普通用户的设置面板也要渲染这些值；
            # POST 保存仍在下方，仅管理员可改全局规则
            cfg = settings()
            return self.send_json({"ok": True, "settings": cfg})

        if path == "/api/usage":
            if not u["is_admin"]:
                return self.send_error_json(403, "仅管理员可操作")
            owner = is_owner_user(u)
            users = to_int(q1("SELECT count(*) n FROM users")["n"], 0)
            msgs = to_int(q1("SELECT count(*) n FROM messages")["n"], 0)
            total = to_int(q1("SELECT COALESCE(sum(size),0) n FROM files")["n"], 0)
            # 第一管理员可见所有人；其他管理员只见普通用户（管理员名单对其不可见）
            if owner:
                rows = q("SELECT id,username,is_admin,is_owner,quota_mb FROM users ORDER BY id")
            else:
                rows = q("SELECT id,username,is_admin,is_owner,quota_mb FROM users WHERE is_admin=0 ORDER BY id")
            per = [{"id": r["id"], "username": r["username"], "is_admin": bool(r["is_admin"]),
                    "is_owner": bool(r["is_owner"]), "quota_mb": to_int(r["quota_mb"], 0),
                    "count": to_int(q1("SELECT count(*) n FROM files WHERE user_id=?", (r["id"],))["n"], 0),
                    "size": to_int(q1("SELECT COALESCE(sum(size),0) n FROM files WHERE user_id=?", (r["id"],))["n"], 0)}
                   for r in rows]
            return self.send_json({"ok": True, "users": users, "messages": msgs,
                                   "total_bytes": total, "per_user": per})

        # 导出备份（管理员）：下载一个含 app.db 的 zip
        if path == "/api/backup/export":
            if not u["is_admin"]:
                return self.send_error_json(403, "仅管理员可操作")
            fp = backup_zip_path()
            try:
                size = os.path.getsize(fp)
                name = "ifreetrans-backup-%s.zip" % datetime.now().strftime("%Y%m%d-%H%M%S")
                self.send_response(200)
                self.send_header("Content-Type", "application/zip")
                self.send_header("Content-Length", str(size))
                self.send_header("Content-Disposition", 'attachment; filename="%s"' % name)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                with open(fp, "rb") as fh:
                    shutil.copyfileobj(fh, self.wfile, CHUNK)
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as e:
                log("导出备份失败：%s" % e, "error")
            finally:
                try:
                    os.remove(fp)
                except OSError:
                    pass
            return

        if path == "/api/storage/info":
            # 占用统计已挪到「偏好设置」，所有登录用户可用：
            # 管理员看全盘目录与全站用量；普通用户只看自己名下文件数量/体积，不下发服务端路径
            cfg = settings()
            root = os.path.abspath(cfg["storage_root"])
            admin = bool(to_int(u["is_admin"], 0))
            if admin:
                used = 0
                for dirpath, _dirs, files in os.walk(root):
                    for name in files:
                        try:
                            used += os.path.getsize(os.path.join(dirpath, name))
                        except OSError:
                            pass
                count = to_int(q1("SELECT count(*) n FROM files")["n"], 0)
            else:
                used = to_int(q1("SELECT COALESCE(sum(size),0) n FROM files WHERE user_id=?",
                                 (u["id"],))["n"], 0)
                count = to_int(q1("SELECT count(*) n FROM files WHERE user_id=?",
                                  (u["id"],))["n"], 0)
            try:
                du = shutil.disk_usage(root)
                disk_total, disk_free, disk_used = du.total, du.free, du.used
            except Exception:
                disk_total = disk_free = disk_used = 0
            return self.send_json({"ok": True, "root": root if admin else "",
                                   "used_bytes": used,
                                   "disk_total": disk_total, "disk_free": disk_free,
                                   "disk_used": disk_used, "file_count": count})

        return self.send_error_json(404, "接口不存在")

    def serve_file(self, fid, u):
        """下载当前账号自己的文件，支持 Range。"""
        f = q1("SELECT * FROM files WHERE id=? AND user_id=?", (fid, u["id"]))
        if not f:
            return self.send_error_json(404, "文件不存在")
        cfg = settings()
        path = abs_path(f["rel"], cfg)
        if not under_root(path, cfg) or not os.path.isfile(path):
            return self.send_error_json(404, "文件已被清理")
        size = os.path.getsize(path)
        ctype, as_attach = serve_mime(f["mime"], f["name"])
        rng = self.headers.get("Range")
        start, end, partial = 0, size - 1, False
        if rng:
            m = re.match(r"bytes=(\d*)-(\d*)", rng)
            if m:
                g1, g2 = m.group(1), m.group(2)
                if g1 and g2:                       # bytes=100-199
                    start, end = int(g1), min(int(g2), size - 1)
                elif g1 and not g2:                  # bytes=100- （从 100 到末尾）
                    start, end = int(g1), size - 1
                elif not g1 and g2:                  # bytes=-50 （末尾 50 字节）
                    start, end = max(0, size - int(g2)), size - 1
                partial = True
        if start > end or start >= size:
            self.send_response(416)
            self.send_header("Content-Range", "bytes */%d" % size)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        length = end - start + 1
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        if partial:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        # 文件名同时给 ASCII 兜底和 RFC 5987 的 UTF-8 形式，中文名在各浏览器都不会乱
        ascii_name = re.sub(r"[^A-Za-z0-9._-]", "_", os.path.basename(f["name"]))[:80] or "file"
        self.send_header("Content-Disposition", '%s; filename="%s"; filename*=UTF-8\'\'%s' % (
            "attachment" if as_attach else "inline", ascii_name,
            urllib.parse.quote(f["name"])))
        if as_attach:
            # 下载类的再补一层沙箱，双保险
            self.send_header("Content-Security-Policy", "default-src 'none'; sandbox")
        self.end_headers()
        try:
            with open(path, "rb") as fh:
                fh.seek(start)
                left = length
                while left > 0:
                    chunk = fh.read(min(CHUNK, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # ---------- POST ----------
    def do_POST(self):
        self.device()          # 每个请求都确认设备令牌（必要时下发 Cookie）
        path = self.route()

        # 初始化：创建第一个管理员（仅当用户表为空）
        if path == "/api/setup":
            if q1("SELECT 1 FROM users LIMIT 1"):
                return self.send_error_json(409, "已初始化，请登录")
            body = self.read_json()
            username = str(body.get("username") or "").strip()
            password = str(body.get("password") or "")
            if len(username) < 2 or re.search(r"[\\/\.\s]", username):
                return self.send_error_json(400, "用户名至少 2 字，且不能含空格 / \\ .")
            if len(password) < 6:
                return self.send_error_json(400, "密码至少 6 位")
            salt, digest = hash_password(password)
            # 初始化创建的第一个账号即第一管理员（is_owner=1）
            ex("INSERT INTO users(username,pass_hash,salt,is_admin,is_owner,created_at) VALUES(?,?,?,1,1,?)",
               (username, digest, salt, now_ts()))
            uid = q1("SELECT id FROM users WHERE username=?", (username,))["id"]
            token, _ = new_session(uid, False)
            return self.send_json({"ok": True, "user": {"id": uid, "username": username, "is_admin": True, "is_owner": True}},
                                  200, {"Set-Cookie": cookie_header(token, False)})

        # 登录
        if path == "/api/login":
            ip = self.client_ip()
            left = login_block_left(ip)
            if left:
                return self.send_error_json(
                    429, "密码错误次数太多，请 %d 分钟后再试" % (int(left / 60) + 1))
            body = self.read_json()
            username = str(body.get("username") or "").strip()
            password = str(body.get("password") or "")
            remember = bool(body.get("remember"))
            if len(username) > 64 or len(password) > 256:
                return self.send_error_json(403, "用户名或密码不正确")
            u = q1("SELECT * FROM users WHERE username=?", (username,))
            if not u:
                # 账号不存在也照样算一次哈希，别让响应时间泄露「这个用户名有没有」
                verify_password(password, "00" * 16, "00" * 32)
                login_fail(ip)
                return self.send_error_json(403, "用户名或密码不正确")
            if not verify_password(password, u["salt"], u["pass_hash"]):
                login_fail(ip)
                return self.send_error_json(403, "用户名或密码不正确")
            login_ok(ip)
            token, _ = new_session(u["id"], remember)
            return self.send_json({"ok": True, "user": user_payload(u)},
                200, {"Set-Cookie": cookie_header(token, remember, username=u["username"])})

        if path == "/api/logout":
            token = cookie_token(self.headers)
            if token:
                ex("DELETE FROM sessions WHERE token_hash=?", (hashlib.sha256(token.encode()).hexdigest(),))
            return self.send_json({"ok": True}, 200, {"Set-Cookie": clear_cookie_header()})

        u = self.require()
        if not u:
            return

        # 发文字
        if path == "/api/message":
            body = self.read_json()
            text = str(body.get("text") or "")
            if not text.strip():
                return self.send_error_json(400, "内容为空")
            if len(text) > MAX_TEXT:
                return self.send_error_json(400, "内容过长，请作为文件发送")
            dev = self.device()          # 设备身份只认 Cookie，前端不参与
            label = "web"
            cur = ex("INSERT INTO messages(user_id,device_id,device_name,kind,text,created_at) "
                     "VALUES(?,?,?,'text',?,?)", (u["id"], dev, label, text, now_ts()))
            return self.send_json({"ok": True, "id": cur.lastrowid})

        # 删除一条聊天消息：文字直接删；文件消息连同磁盘文件、文件库记录一起删
        if path == "/api/message/delete":
            body = self.read_json()
            mid = to_int(body.get("id"), 0)
            row = q1("SELECT * FROM messages WHERE id=? AND user_id=?", (mid, u["id"]))
            if not row:
                return self.send_error_json(404, "消息不存在")
            if row["kind"] == "file" and row["file_id"]:
                delete_file_ids([row["file_id"]])
            # 文件库里那条可能早就没了（其他设备删的 / 磁盘被清理），
            # delete_file_ids 会跳过它，所以消息记录必须自己收尾，不然会留一条幽灵消息
            ex("DELETE FROM messages WHERE id=?", (mid,))
            return self.send_json({"ok": True})

        # 更换我的头像（JSON：data 为 dataURL，png/jpg/webp/gif，≤2MB；不支持移除）
        if path == "/api/me/avatar":
            # base64 会把 2MB 图片膨胀到约 2.7MB，这里放宽请求体上限，
            # 真正的体积校验仍由下面 b64decode 后的 AVATAR_MAX_BYTES 把关
            body = self.read_json(3 * 1024 * 1024)
            data = str(body.get("data") or "")
            m = re.match(r"^data:image/(png|jpeg|webp|gif);base64,(.+)$", data, re.S)
            if not m:
                return self.send_error_json(400, "仅支持 png / jpg / webp / gif 图片")
            try:
                raw = base64.b64decode(m.group(2), validate=True)
            except Exception:
                return self.send_error_json(400, "图片数据无效")
            if len(raw) > AVATAR_MAX_BYTES:
                return self.send_error_json(413, "头像图片不能超过 2MB")
            ext = "jpg" if m.group(1) == "jpeg" else m.group(1)
            name = "%d_%s.%s" % (u["id"], secrets.token_hex(4), ext)
            try:
                with open(os.path.join(avatar_dir(), name), "wb") as fh:
                    fh.write(raw)
            except OSError as e:
                return self.send_error_json(500, "头像保存失败：%s" % e)
            ex("UPDATE users SET avatar=? WHERE id=?", (name, u["id"]))
            row = q1("SELECT * FROM users WHERE id=?", (u["id"],))
            return self.send_json({"ok": True, "user": user_payload(row)})

        # 设置我的聊天背景（壁纸都会进壁纸库，不再随手删旧图）：
        #   {data:'data:image/...'} 上传一张新壁纸
        #   {file:'u3_abcd.jpg' | 'bing_20261207.jpg'} 用壁纸库里已有的
        #   {bing:'20261207'} 取必应某天（会下载进壁纸库）
        #   {preset:'gray'|'paper'|'green'|''} 纯色 / 默认
        if path == "/api/me/chatbg":
            # 壁纸 6MB 经 base64 膨胀到约 8MB，放宽请求体上限；
            # 真实体积仍由下面 b64decode 后的 WALL_MAX_BYTES 把关
            body = self.read_json(9 * 1024 * 1024)
            data = str(body.get("data") or "")
            preset = str(body.get("preset") or "")
            bing = str(body.get("bing") or "")
            fname = str(body.get("file") or "")
            if data:
                m = re.match(r"^data:image/(png|jpeg|webp);base64,(.+)$", data, re.S)
                if not m:
                    return self.send_error_json(400, "仅支持 png / jpg / webp 图片")
                try:
                    raw = base64.b64decode(m.group(2), validate=True)
                except Exception:
                    return self.send_error_json(400, "图片数据无效")
                if len(raw) > WALL_MAX_BYTES:
                    return self.send_error_json(413, "单张壁纸不能超过 6MB")
                ext = "jpg" if m.group(1) == "jpeg" else m.group(1)
                name = "u%d_%s.%s" % (u["id"], secrets.token_hex(4), ext)
                try:
                    with open(os.path.join(wall_dir(), name), "wb") as fh:
                        fh.write(raw)
                except OSError as e:
                    return self.send_error_json(500, "壁纸保存失败：%s" % e)
                ex("UPDATE users SET chatbg=? WHERE id=?", ("file:" + name, u["id"]))
            elif bing:
                if not re.match(r"^\d{8}$", bing):
                    return self.send_error_json(400, "壁纸日期不合法")
                if not bing_have(bing):
                    try:
                        src = ""
                        for it in bing_list_cached(8):
                            if it["date"] == bing:
                                src = it["src"]
                                break
                        if not src:
                            return self.send_error_json(404, "该壁纸已不在必应列表里")
                        bing_download(bing, src)
                    except Exception as e:
                        log("必应壁纸下载失败（%s）：%s" % (bing, e), "warn")
                        return self.send_error_json(502, "壁纸下载失败，请稍后再试")
                ex("UPDATE users SET chatbg=? WHERE id=?", ("file:bing_%s.jpg" % bing, u["id"]))
            elif fname:
                if not wall_ok(fname):
                    return self.send_error_json(400, "文件名不合法")
                own = wall_owner(fname)
                if own and own != u["id"]:
                    return self.send_error_json(403, "只能用自己上传的壁纸")
                if not os.path.isfile(os.path.join(wall_dir(), fname)):
                    return self.send_error_json(404, "壁纸不存在")
                ex("UPDATE users SET chatbg=? WHERE id=?", ("file:" + fname, u["id"]))
            else:
                if preset and preset not in CHATBG_PRESETS:
                    return self.send_error_json(400, "不支持的背景")
                val = ("preset:" + preset) if preset else ""
                ex("UPDATE users SET chatbg=? WHERE id=?", (val, u["id"]))
            row = q1("SELECT * FROM users WHERE id=?", (u["id"],))
            return self.send_json({"ok": True, "user": user_payload(row)})

        # 删除壁纸库里的某张（自己上传的只能自己删；必应图登录用户都能删）
        if path == "/api/wallpapers/delete":
            body = self.read_json()
            name = str(body.get("name") or "")
            if not wall_ok(name):
                return self.send_error_json(400, "文件名不合法")
            own = wall_owner(name)
            if own and own != u["id"]:
                return self.send_error_json(403, "只能删除自己上传的壁纸")
            try:
                os.remove(os.path.join(wall_dir(), name))
            except OSError:
                return self.send_error_json(404, "壁纸不存在或已删除")
            cleared = wall_clear_refs(name)
            log("删除壁纸：%s（%s，影响 %d 个账号背景）" % (name, u["username"], cleared), "info")
            return self.send_json({"ok": True, "cleared": cleared})

        # 批量删除文件（文件库）——单个/多个删除不再要密码；只有「一键清除文件」才校验
        if path == "/api/files/delete":
            body = self.read_json()
            pwd = str(body.get("password") or "")
            if pwd and not verify_password(pwd, u["salt"], u["pass_hash"]):
                return self.send_error_json(403, "密码不正确，未删除任何文件")
            ids = [to_int(x, 0) for x in (body.get("ids") or [])]
            ids = [i for i in ids if i and q1("SELECT 1 FROM files WHERE id=? AND user_id=?", (i, u["id"]))]
            # 文件库删文件：只清文件，聊天里那条留着并标成「已清理」
            n = delete_file_ids(ids, keep_messages=True)
            return self.send_json({"ok": True, "deleted": n})

        # 在线更新：后台下载 + 校验 + 覆盖层安装，完成后自动 execv 重启
        if path == "/api/update/apply":
            # 在线更新仅管理员（会替换程序文件并重启服务）
            if not to_int(u["is_admin"], 0):
                return self.send_error_json(403, "仅管理员可升级")
            if _update_progress["phase"] in ("checking", "downloading", "installing"):
                return self.send_json({"ok": True, "started": False,
                                       "message": "正在更新中，请稍候"})
            threading.Thread(target=update_install, name="update", daemon=True).start()
            return self.send_json({"ok": True, "started": True})

        # 改自己的密码
        # ---------- 我自己的清理偏好（定期清理像清手机缓存：人人可改，只作用于自己） ----------
        if path == "/api/me/prefs":
            p = user_prefs_row(u["username"])
            body = self.read_json()
            vals = {}
            for key in ("cleanup_days", "cleanup_max_mb", "cleanup_interval_hours", "max_upload_mb"):
                if key in body:
                    v = to_int(body[key], -1)
                    if v < 0:
                        return self.send_error_json(400, "%s 必须是非负整数" % key)
                    if key == "cleanup_interval_hours" and v < 1:
                        v = 1
                    vals[key] = v
            # 值没变就不写库：前端「改完即存」重复提交同一项，或有人反复刷这个接口，
            # 都不会产生任何磁盘写入
            cur = {
                "cleanup_days": to_int(p["cleanup_days"], 0),
                "cleanup_max_mb": to_int(p["cleanup_max_mb"], 0),
                "cleanup_interval_hours": max(1, to_int(p["cleanup_interval_hours"], 24)),
                "max_upload_mb": to_int(p["max_upload_mb"], 500),
            }
            newv = dict(cur)
            newv.update({k: vals[k] for k in vals})
            if newv != cur:
                ex("UPDATE user_prefs SET cleanup_days=?, cleanup_max_mb=?, "
                   "cleanup_interval_hours=?, max_upload_mb=? WHERE username=?",
                   (newv["cleanup_days"], newv["cleanup_max_mb"],
                    newv["cleanup_interval_hours"], newv["max_upload_mb"], u["username"]))
            if "session_hours" in body:
                sh = to_int(body["session_hours"], -1)
                if sh not in (5, 24, 72, 168):
                    return self.send_error_json(
                        400, "记住密码有效期只能是 5 小时 / 24 小时 / 3 天 / 7 天")
                if sh != to_int(p["session_hours"], -1):
                    ex("UPDATE user_prefs SET session_hours=? WHERE username=?", (sh, u["username"]))
            if "lan_guard" in body:
                lg = 1 if body["lan_guard"] else 0
                if lg != to_int(p["lan_guard"], 0):
                    ex("UPDATE user_prefs SET lan_guard=? WHERE username=?", (lg, u["username"]))
            if "thumb_keep" in body:
                tk = 1 if body["thumb_keep"] else 0
                if tk != to_int(p["thumb_keep"], 1):
                    ex("UPDATE user_prefs SET thumb_keep=? WHERE username=?", (tk, u["username"]))
                if not tk:
                    wipe_thumbs_for(u["username"])   # 关掉就把自己文件已存的小图清掉
            return self.send_json({"ok": True})

        if path == "/api/me/password":
            body = self.read_json()
            old = str(body.get("old") or "")
            new = str(body.get("new") or "")
            if not verify_password(old, u["salt"], u["pass_hash"]):
                return self.send_error_json(403, "原密码不正确")
            if len(new) < 6:
                return self.send_error_json(400, "新密码至少 6 位")
            salt, digest = hash_password(new)
            ex("UPDATE users SET salt=?,pass_hash=? WHERE id=?", (salt, digest, u["id"]))
            return self.send_json({"ok": True})

        if path == "/api/me/username":
            body = self.read_json()
            new = str(body.get("username") or "").strip()
            if len(new) < 2 or len(new) > 32 or re.search(r"[\\/\.\s]", new):
                return self.send_error_json(400, "用户名至少 2 字，且不能含空格 / \\ .")
            if new.lower() == RESERVED_NAME and not is_owner_user(u):
                return self.send_error_json(403, "「%s」为保留用户名，仅第一管理员可用" % RESERVED_NAME)
            if new == u["username"]:
                return self.send_json({"ok": True, "username": new})
            if q1("SELECT 1 FROM users WHERE username=?", (new,)):
                return self.send_error_json(409, "用户名已存在")
            cfg = settings()
            old_name = safe_name(u["username"], 40)
            new_name = safe_name(new, 40)
            old_dir = os.path.join(cfg["storage_root"], old_name)
            new_dir = os.path.join(cfg["storage_root"], new_name)
            moved = False
            if os.path.isdir(old_dir):
                if os.path.exists(new_dir):
                    return self.send_error_json(409, "同名目录已存在，未改名")
                try:
                    os.rename(old_dir, new_dir)
                    moved = True
                except OSError as e:
                    return self.send_error_json(500, "目录搬迁失败：%s" % e)
            try:
                ex("UPDATE users SET username=? WHERE id=?", (new, u["id"]))
                ex("UPDATE files SET owner_name=? WHERE user_id=?", (new, u["id"]))
                if moved:
                    # rel 形如 「旧名/202612/3_xxx」，前缀一起换掉
                    for r in q("SELECT id,rel FROM files WHERE user_id=?", (u["id"],)):
                        rel = r["rel"] or ""
                        if rel.startswith(old_name + "/"):
                            ex("UPDATE files SET rel=? WHERE id=?",
                               (new_name + rel[len(old_name):], r["id"]))
            except Exception as e:
                if moved:                       # 库写失败就把目录搬回去
                    try:
                        os.rename(new_dir, old_dir)
                    except OSError:
                        pass
                return self.send_error_json(500, "改名失败：%s" % e)
            log("改名：%s → %s（%s）" % (old_name, new_name, u["username"]), "warn")
            return self.send_json({"ok": True, "username": new})

        # ---- 管理员接口 ----
        if path == "/api/users":
            if not u["is_admin"]:
                return self.send_error_json(403, "仅管理员可操作")
            body = self.read_json()
            username = str(body.get("username") or "").strip()
            password = str(body.get("password") or "")
            if len(username) < 2 or re.search(r"[\\/\.\s]", username):
                return self.send_error_json(400, "用户名至少 2 字，且不能含空格 / \\ .")
            if len(password) < 6:
                return self.send_error_json(400, "密码至少 6 位")
            if username.lower() == RESERVED_NAME:
                return self.send_error_json(403, "「%s」为保留用户名，仅第一管理员本人可用" % RESERVED_NAME)
            if q1("SELECT 1 FROM users WHERE username=?", (username,)):
                return self.send_error_json(409, "用户名已存在")
            # 2026-12-10：只有一位管理员，新建账号一律是普通用户
            if bool(body.get("is_admin")):
                return self.send_error_json(400, "系统只有一位管理员，新建账号只能是普通用户")
            quota_mb = body.get("quota_mb")
            if quota_mb is None or str(quota_mb).strip() == "":
                quota_mb = 150 * 1024      # 默认 150G
            quota_mb = max(0, to_int(quota_mb, 0))
            salt, digest = hash_password(password)
            ex("INSERT INTO users(username,pass_hash,salt,is_admin,quota_mb,created_at) VALUES(?,?,?,?,?,?)",
               (username, digest, salt, 0, quota_mb, now_ts()))
            return self.send_json({"ok": True})

        m = re.match(r"^/api/users/(\d+)/delete$", path)
        if m and u["is_admin"]:
            uid = to_int(m.group(1), 0)
            target = q1("SELECT * FROM users WHERE id=?", (uid,))
            if not target:
                return self.send_error_json(404, "用户不存在")
            if is_owner_user(target):
                return self.send_error_json(403, "第一管理员身份不可删除")
            if uid == u["id"]:
                return self.send_error_json(400, "不能删除自己")
            if to_int(target["is_admin"], 0) and not is_owner_user(u):
                return self.send_error_json(403, "仅第一管理员可删除管理员")
            # delete：连同该用户的文件、消息、会话一起删
            fids = [r["id"] for r in q("SELECT id FROM files WHERE user_id=?", (uid,))]
            delete_file_ids(fids)
            ex("DELETE FROM messages WHERE user_id=?", (uid,))
            ex("DELETE FROM sessions WHERE user_id=?", (uid,))
            for fn in os.listdir(wall_dir()):
                if wall_owner(fn) == uid:
                    try:
                        os.remove(os.path.join(wall_dir(), fn))
                    except OSError:
                        pass
            ex("DELETE FROM users WHERE id=?", (uid,))
            # 清理该用户名目录（仅当目录名对应该用户）
            try:
                d = user_root(target)
                if os.path.isdir(d) and under_root(d):
                    shutil.rmtree(d, ignore_errors=True)
            except Exception as e:
                log("删除用户目录失败：%s" % e, "warn")
            return self.send_json({"ok": True})

        # 修改某用户的配额（MB；0 = 不限）。管理员可改普通用户，管理员之间的配额仅第一管理员可改
        m = re.match(r"^/api/users/(\d+)/quota$", path)
        if m and u["is_admin"]:
            target = q1("SELECT * FROM users WHERE id=?", (to_int(m.group(1), 0),))
            if not target:
                return self.send_error_json(404, "用户不存在")
            if to_int(target["is_admin"], 0) and not is_owner_user(u):
                return self.send_error_json(403, "仅第一管理员可修改管理员配额")
            quota_mb = max(0, to_int(self.read_json().get("quota_mb"), 0))
            ex("UPDATE users SET quota_mb=? WHERE id=?", (quota_mb, target["id"]))
            log("配额调整：%s → %s" % (target["username"],
                "不限" if quota_mb == 0 else "%d MB" % quota_mb), "warn")
            return self.send_json({"ok": True, "quota_mb": quota_mb})

        # 管理员重置某个账号的登录密码（不动文件、不动配额）
        m = re.match(r"^/api/users/(\d+)/password$", path)
        if m:
            if not to_int(u["is_admin"], 0):
                return self.send_error_json(403, "仅管理员可操作")
            target = q1("SELECT * FROM users WHERE id=?", (to_int(m.group(1), 0),))
            if not target:
                return self.send_error_json(404, "用户不存在")
            if is_owner_user(target) and target["id"] != u["id"]:
                return self.send_error_json(403, "不能重置管理员的密码")
            new_pw = str(self.read_json().get("password") or "")
            if len(new_pw) < 6:
                return self.send_error_json(400, "密码至少 6 位")
            salt, digest = hash_password(new_pw)
            ex("UPDATE users SET salt=?, pass_hash=? WHERE id=?", (salt, digest, target["id"]))
            log("重置密码：%s（操作者 %s）" % (target["username"], u["username"]), "warn")
            return self.send_json({"ok": True})

        # 上传前的整批预检：按当前用户目录实际占用 + 本批总大小判断（配额 0 = 不限）
        if path == "/api/quota/precheck":
            body = self.read_json()
            sizes = body.get("sizes")
            if not isinstance(sizes, list):
                return self.send_error_json(400, "参数错误")
            need = 0
            for s in sizes[:2000]:
                need += max(0, to_int(s, 0))
            used = user_used_bytes(user_root(u))
            limit = quota_limit_bytes(u)
            ok = True if limit <= 0 else (used + need <= limit)
            return self.send_json({"ok": ok, "used_bytes": used, "need_bytes": need,
                                   "free_bytes": (max(0, limit - used) if limit > 0 else None)})

        if path == "/api/settings":
            # 保存设置对所有登录用户开放，按项限权：
            #   加速源 -> 人人可改（填错再改回直连即可，不动数据）
            #   换存储目录 -> 仅第一管理员（会整体搬移所有账号的文件）
            #   全局默认项（记住时长/公网提醒）-> 仅管理员
            _own = is_owner_user(u)
            _adm = bool(to_int(u["is_admin"], 0))
            body = self.read_json()
            if "storage_root" in body and not _own:
                return self.send_error_json(403, "仅第一管理员可更改文件存储目录")
            patch = {}
            # 清理类参数已改为每用户独立（/api/me/prefs），全局设置不再接收
            if _adm:
                for key in ("session_hours", "temp_session_hours"):
                    if key in body:
                        v = to_int(body[key], -1)
                        if v < 0:
                            return self.send_error_json(400, "%s 必须是非负整数" % key)
                        # 记住密码时长只允许四档，防止绕过前端写 0（长期）或超大值
                        if key == "session_hours" and v not in (5, 24, 72, 168):
                            return self.send_error_json(
                                400, "记住密码有效期只能是 5 小时 / 24 小时 / 3 天 / 7 天")
                        patch[key] = str(v)
                if "lan_guard" in body:
                    patch["lan_guard"] = "1" if body["lan_guard"] else "0"
            if "update_mirrors" in body:
                if not _adm:
                    return self.send_error_json(403, "加速源仅管理员可改")
                raw = str(body["update_mirrors"] or "")
                for line in re.split(r"[\n,，;；]", raw):
                    p = line.strip()
                    if p and not re.match(r"^https?://", p, re.I):
                        return self.send_error_json(
                            400, "加速源要写完整地址（http/https 开头）：%s" % p[:40])
                patch["update_mirrors"] = "\n".join(mirror_list({"update_mirrors": raw}))
            if "storage_root" in body:
                if STORAGE_ENV:
                    return self.send_error_json(
                        400, "容器部署时文件目录由挂载点决定（LT_STORAGE=%s），请在 compose 里改卷映射" % STORAGE_ENV)
                root = str(body["storage_root"] or "").strip()
                if not root:
                    # 留空＝没改：保持当前目录不动，不算错误
                    return self.send_json({"ok": True, "unchanged": True, "moved": 0})
                root = os.path.abspath(root)
                old = settings()["storage_root"]
                try:
                    os.makedirs(root, exist_ok=True)
                    moved = move_storage_root(old, root)
                    patch["storage_root"] = root
                    set_settings(patch)
                    return self.send_json({"ok": True, "moved": moved})
                except Exception as e:
                    return self.send_error_json(500, "切换存储目录失败：%s" % e)
            set_settings(patch)
            return self.send_json({"ok": True, "mirrors": mirror_list()})

        # 恢复备份：上传 zip，校验后换库 → 自动重启（旧库留成 app.db.bak-时间）
        if path == "/api/backup/restore":
            if not u["is_admin"]:
                return self.send_error_json(403, "仅管理员可操作")
            total = to_int(self.headers.get("Content-Length"), 0)
            if total <= 0:
                return self.send_error_json(400, "没有收到备份文件")
            if total > BACKUP_MAX_BYTES:
                return self.send_error_json(
                    413, "备份包不能超过 %d MB" % (BACKUP_MAX_BYTES // 1048576))
            tmp = os.path.join(DATA_DIR, ".restoreup-%s.zip" % secrets.token_hex(6))
            try:
                written = 0
                with open(tmp, "wb") as fh:
                    while written < total:
                        chunk = self.rfile.read(min(CHUNK, total - written))
                        if not chunk:
                            break
                        fh.write(chunk)
                        written += len(chunk)
                if written != total:
                    return self.send_error_json(400, "上传不完整，请重试")
                info = backup_restore_from_zip(tmp)
            except ValueError as e:
                return self.send_error_json(400, str(e))
            except Exception as e:
                log("恢复备份失败：%s" % e, "error")
                return self.send_error_json(500, "恢复失败：%s" % e)
            finally:
                try:
                    if os.path.isfile(tmp):
                        os.remove(tmp)
                except OSError:
                    pass
            self.send_json({"ok": True, **info})
            restart_soon(1.2)
            return

        if path == "/api/cleanup":
            # 放开给所有登录用户：作用域已限定 only_username=操作者自己，
            # 普通用户立即清理只清自己账号的文件；清理规则参数（全局）仍仅管理员可改
            body = self.read_json()
            n = do_cleanup(days=body.get("days"), max_mb=body.get("max_mb"),
                           only_username=u["username"])   # 只清操作者自己的文件
            return self.send_json({"ok": True, "deleted": n})

        # 一键清除全部文件（管理员 + 密码），保留账号与设置
        if path == "/api/storage/clear":
            # 「清空文件」入口已挪到偏好设置，人人可用；只删自己名下文件，且必须验本人口令
            body = self.read_json()
            if not verify_password(str(body.get("password") or ""), u["salt"], u["pass_hash"]):
                return self.send_error_json(403, "密码不正确，未清除任何文件")
            ids = [r["id"] for r in q("SELECT id FROM files WHERE user_id=?", (u["id"],))]
            # 一键清除同样是“清文件”，聊天记录保留（灰卡片），要删记录请用消息里的删除
            n = delete_file_ids(ids, keep_messages=True)
            log("一键清除：删除账号 %s 的 %d 个文件" % (u["username"], n), "warn")
            return self.send_json({"ok": True, "deleted": n})

        return self.send_error_json(404, "接口不存在")

    # ---------- PUT：流式上传 ----------
    def do_PUT(self):
        self.device()          # 每个请求都确认设备令牌（必要时下发 Cookie）
        path = self.route()
        u = self.require()
        if not u:
            return
        if path != "/api/upload":
            return self.send_error_json(404, "接口不存在")

        qp = self.query()
        name = safe_name((qp.get("name") or ["file"])[0], 180)
        mime = (qp.get("type") or ["application/octet-stream"])[0][:120]
        dev = self.device()              # 同上：只认 Cookie，忽略 query 参数
        label = "web"
        total = to_int(self.headers.get("Content-Length"), 0)
        cfg = settings()
        # 单文件上限按用户自己的偏好（0 = 不限）；老用户无偏好时回落全局值
        _up_mb = to_int(user_prefs_row(u["username"])["max_upload_mb"],
                        to_int(cfg.get("max_upload_mb"), 500))
        max_bytes = _up_mb * 1024 * 1024
        if max_bytes > 0 and total > max_bytes:
            return self.send_error_json(413, "文件超过 %d MB 上限" % (max_bytes // (1024 * 1024)))

        root = user_root(u, cfg)
        # 配额兜底：整批预检通过后到实际写入之间可能已有变化，这里按目录实时占用再拦一次；
        # 校验发生在写盘之前，超限文件一个字节都不会落盘
        limit_bytes = quota_limit_bytes(u)
        if limit_bytes > 0:
            used_now = user_used_bytes(root)
            if used_now + total > limit_bytes:
                return self.send_error_json(
                    413, "空间不足：已用 %s / 上限 %s，剩余 %s，本文件需 %s"
                         % (human_bytes(used_now), human_bytes(limit_bytes),
                            human_bytes(max(0, limit_bytes - used_now)), human_bytes(total)))
        ym = datetime.now().strftime("%Y%m")
        folder = os.path.join(root, ym)
        try:
            os.makedirs(folder, exist_ok=True)
        except OSError as e:
            return self.send_error_json(500, "无法创建存储目录：%s" % e)

        # 先落临时文件，写完再改正式名
        tmp = os.path.join(folder, ".upload-%s.part" % secrets.token_hex(8))
        written = 0
        try:
            with open(tmp, "wb") as fh:
                while written < total:
                    chunk = self.rfile.read(min(CHUNK, total - written))
                    if not chunk:
                        break
                    fh.write(chunk)
                    written += len(chunk)
            if written != total:
                raise IOError("上传不完整：%d/%d" % (written, total))
            cur = ex("INSERT INTO files(user_id,owner_name,name,rel,size,mime,created_at) "
                     "VALUES(?,?,?,?,?,?,?)",
                     (u["id"], u["username"], name, "", written, mime, now_ts()))
            fid = cur.lastrowid
            final = "%d_%s" % (fid, name)
            rel = os.path.join(safe_name(u["username"], 40), ym, final)
            os.replace(tmp, os.path.join(folder, final))
            ex("UPDATE files SET rel=? WHERE id=?", (rel, fid))
            ex("INSERT INTO messages(user_id,device_id,device_name,kind,text,file_id,"
               "file_name,file_size,file_mime,created_at) VALUES(?,?,?,'file','',?,?,?,?,?)",
               (u["id"], dev, label, fid, name, written, mime, now_ts()))
            mid = q1("SELECT max(id) mid FROM messages WHERE user_id=?", (u["id"],))["mid"]
            if (mime or "").startswith("image/"):
                threading.Thread(target=make_thumb,
                                 args=(os.path.join(folder, final), fid, u["username"]),
                                 daemon=True).start()
            return self.send_json({"ok": True, "id": fid, "message_id": mid,
                                   "size": written, "name": name})
        except Exception as e:
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except Exception:
                pass
            log("上传失败：%s" % e, "error")
            return self.send_error_json(500, "上传失败：%s" % e)

    # ---------- DELETE ----------
    def do_DELETE(self):
        self.device()          # 每个请求都确认设备令牌（必要时下发 Cookie）
        path = self.route()
        if path == "/api/logout":
            token = cookie_token(self.headers)
            if token:
                ex("DELETE FROM sessions WHERE token_hash=?", (hashlib.sha256(token.encode()).hexdigest(),))
            return self.send_json({"ok": True}, 200, {"Set-Cookie": clear_cookie_header()})
        return self.send_error_json(404, "接口不存在")

    # 顶层兜底必须最后挂载（此时 do_* 已定义完毕）
    do_GET = _guard(do_GET)
    do_POST = _guard(do_POST)
    do_PUT = _guard(do_PUT)
    do_DELETE = _guard(do_DELETE)


def main():
    global DATA_DIR, DB_PATH
    ap = argparse.ArgumentParser(description="LanTransfer 局域网文件传输助手")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--data", default=DATA_DIR)
    args = ap.parse_args()

    DATA_DIR = os.path.abspath(args.data)
    DB_PATH = os.path.join(DATA_DIR, "app.db")
    os.makedirs(DATA_DIR, exist_ok=True)

    apply_overlay()            # 有更高版本的覆盖层就直接切过去（不 bind 端口）
    apply_staged_restore()     # 上次「恢复备份」留下的暂存库，在打开数据库之前换掉
    init_db()
    try:
        migrate_wallpapers()
    except Exception as e:
        log("壁纸库迁移失败：%s" % e, "warn")
    _CLEAN_AT[0] = time.time()
    threading.Thread(target=cleanup_loop, name="cleanup", daemon=True).start()

    srv = ConnLimitHTTPServer((args.host, args.port), Handler)
    log("%s v%s 已启动 → http://0.0.0.0:%d（数据 %s）" % (APP_NAME, VERSION, args.port, DATA_DIR))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        _STOP.set()
        srv.server_close()


if __name__ == "__main__":
    main()

