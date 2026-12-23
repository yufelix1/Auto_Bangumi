"""Record finalized downloader paths without touching the media files."""

import asyncio
import re
import sqlite3
from collections.abc import Callable
from contextlib import closing
from dataclasses import replace
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any
from urllib.parse import urlsplit

import httpx2
from ab_sdk import Plugin, points, provider, secret_field, subscribe
from ab_sdk.events import OrganizedFile, TorrentOrganized
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator

DEFAULT_API_BASE_URL = "http://127.0.0.1:7892/api/v1"
DELETE_TIMEOUT = 60
_SEASON_DIR_RE = re.compile(r"Season [0-9]+")
_TRAILING_YEAR_RE = re.compile(r"\s*\([0-9]{4}\)$")
_WINDOWS_PATH_RE = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\)")


class Options(BaseModel):
    api_base_url: str = Field(
        DEFAULT_API_BASE_URL,
        title="AutoBangumi API 地址",
        description="http://127.0.0.1:7892/api/v1 默认即可",
    )
    api_token: str = secret_field(
        ...,
        min_length=1,
        title="AutoBangumi API 令牌",
        description="必填，使用 scope=api 的令牌",
    )

    @field_validator("api_base_url")
    @classmethod
    def _validate_api_base_url(cls, value: str) -> str:
        cleaned = value.strip().rstrip("/")
        parsed = urlsplit(cleaned)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError(
                "api_base_url 必须是有效的 http 或 https 基础地址，不含查询参数或片段"
            )
        return cleaned

    @field_validator("api_token")
    @classmethod
    def _validate_api_token(cls, value: str) -> str:
        if any(ch in value for ch in ("\r", "\n")):
            raise ValueError("api_token 不能包含换行符")
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("api_token 不能为空")
        if not cleaned.isascii():
            raise ValueError("api_token 必须为 ASCII 字符串")
        return cleaned


def bangumi_name_from_path(path: str) -> str | None:
    path_cls = PureWindowsPath if _WINDOWS_PATH_RE.match(path) else PurePosixPath
    for parent in path_cls(path).parents:
        if _SEASON_DIR_RE.fullmatch(parent.name):
            raw_name = parent.parent.name.strip()
            if not raw_name:
                return None
            return _TRAILING_YEAR_RE.sub("", raw_name).strip() or None
    return None


class OrganizedRecords(Plugin[Options]):
    config_model = Options
    # 测试可替换为注入 MockTransport 的客户端工厂
    client_factory: Callable[..., httpx2.AsyncClient] = staticmethod(httpx2.AsyncClient)

    def __init__(self, ctx: Any) -> None:
        super().__init__(ctx)
        self._db_initialized = False

    @property
    def database_path(self) -> Path:
        return self.ctx.data_dir / "data.db"

    def connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.database_path, timeout=10)
        conn.execute("PRAGMA busy_timeout = 10000")
        return conn

    async def setup(self) -> None:
        await asyncio.to_thread(self.initialize)

    def initialize(self) -> None:
        self.ctx.data_dir.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db:
            db.executescript(
                """
                PRAGMA journal_mode = WAL;
                BEGIN IMMEDIATE;
                CREATE TABLE IF NOT EXISTS organized_files (
                    file_path TEXT PRIMARY KEY NOT NULL,
                    file_kind TEXT NOT NULL,
                    bangumi_id INTEGER NOT NULL,
                    bangumi_name TEXT,
                    rss_id INTEGER,
                    torrent_hash TEXT NOT NULL,
                    downloader_id TEXT NOT NULL,
                    status INTEGER NOT NULL DEFAULT 0 CHECK (status IN (0, 1, 2)),
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS organized_files_bangumi
                    ON organized_files(bangumi_id);
                CREATE INDEX IF NOT EXISTS organized_files_status
                    ON organized_files(status);
                COMMIT;
                """
            )
        self._db_initialized = True

    def _ensure_initialized(self) -> None:
        if not self._db_initialized or not self.database_path.exists():
            self.initialize()

    async def resolve_rss_id(self, bangumi_id: int) -> int | None:
        """通过 AutoBangumi API 根据番剧 ID 解析对应的 rss_id。"""
        base_url = f"{self.config.api_base_url.rstrip('/')}/"
        headers = {"Authorization": f"Bearer {self.config.api_token}"}

        try:
            async with (
                asyncio.timeout(10),
                self.client_factory(
                    base_url=base_url,
                    headers=headers,
                    follow_redirects=False,
                    trust_env=False,
                ) as client,
            ):
                bangumi_resp = await client.get(f"bangumi/get/{bangumi_id}")
                bangumi_data = bangumi_resp.raise_for_status().json()
                if not isinstance(bangumi_data, dict):
                    return None
                rss_link = bangumi_data.get("rss_link")
                if not isinstance(rss_link, str) or not rss_link:
                    return None

                rss_resp = await client.get("rss")
                feeds = rss_resp.raise_for_status().json()
                if not isinstance(feeds, list):
                    return None
                for feed in feeds:
                    if isinstance(feed, dict) and feed.get("url") == rss_link:
                        rss_id = feed.get("id")
                        return rss_id if type(rss_id) is int else None
        except (
            httpx2.HTTPError,
            httpx2.InvalidURL,
            ValueError,
            TimeoutError,
            TypeError,
        ) as exc:
            reason = (
                f"HTTP {exc.response.status_code}"
                if isinstance(exc, httpx2.HTTPStatusError)
                else type(exc).__name__
            )
            self.ctx.log.warning(
                "番剧 ID=%s：rss_id 查询失败（%s）", bangumi_id, reason
            )
        return None

    def filter_new_files(
        self, files: tuple[OrganizedFile, ...]
    ) -> tuple[OrganizedFile, ...]:
        """过滤掉事件内重复及已入库的 file_path。"""
        self._ensure_initialized()
        seen: set[str] = set()
        pending: list[OrganizedFile] = []
        with closing(self.connect()) as db:
            for file in files:
                if not file.path or file.path in seen:
                    continue
                seen.add(file.path)
                exists = db.execute(
                    "SELECT 1 FROM organized_files WHERE file_path = ?",
                    (file.path,),
                ).fetchone()
                if exists is None:
                    pending.append(file)
        return tuple(pending)

    def save_event(self, event: TorrentOrganized, rss_id: int | None = None) -> int:
        """以 file_path 为主键幂等写入整理记录，返回新增行数。"""
        self._ensure_initialized()
        rows = [
            (
                file.path,
                file.kind,
                event.bangumi_id,
                bangumi_name_from_path(file.path),
                rss_id,
                event.torrent_hash,
                event.downloader_id,
            )
            for file in event.files
        ]
        with closing(self.connect()) as db, db:
            cursor = db.executemany(
                """
                INSERT INTO organized_files (
                    file_path,
                    file_kind,
                    bangumi_id,
                    bangumi_name,
                    rss_id,
                    torrent_hash,
                    downloader_id
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(file_path) DO NOTHING
                """,
                rows,
            )
            return cursor.rowcount

    def delete_records(self, bangumi_id: int) -> int:
        """删除番剧的全部整理记录，返回删除行数。"""
        self._ensure_initialized()
        with closing(self.connect()) as db, db:
            return db.execute(
                "DELETE FROM organized_files WHERE bangumi_id = ?", (bangumi_id,)
            ).rowcount

    async def delete_host_bangumi(self, bangumi_id: int, file: bool) -> None:
        """调用宿主 ``DELETE /bangumi/delete/{bangumi_id}``，失败时抛 HTTPException。"""
        try:
            async with (
                self.client_factory(
                    base_url=f"{self.config.api_base_url}/",
                    headers={"Authorization": f"Bearer {self.config.api_token}"},
                    timeout=DELETE_TIMEOUT,
                    follow_redirects=False,
                    trust_env=False,
                ) as client,
            ):
                resp = await client.delete(
                    f"bangumi/delete/{bangumi_id}",
                    params={"file": "true" if file else "false"},
                )
        except (httpx2.HTTPError, httpx2.InvalidURL, TimeoutError) as exc:
            self.ctx.log.warning(
                "番剧 ID=%s：删除请求失败（%s）", bangumi_id, type(exc).__name__
            )
            raise HTTPException(502, f"AutoBangumi API: {type(exc).__name__}") from exc
        # 406：宿主中已没有该番剧（例如上次删除后清理记录失败），继续清理记录
        if resp.status_code in (200, 406):
            return
        self.ctx.log.warning(
            "番剧 ID=%s：删除失败（HTTP %s）", bangumi_id, resp.status_code
        )
        # 统一回 502：把令牌失效的 401 原样透传会让 WebUI 退出登录
        raise HTTPException(502, f"AutoBangumi API: HTTP {resp.status_code}")

    @provider(points.API_ROUTER, id="api")
    def api_router(self) -> APIRouter:
        router = APIRouter()

        @router.delete("/bangumi/{bangumi_id}")
        async def delete_bangumi(bangumi_id: int, file: bool = False) -> dict[str, int]:
            # 先删番剧再清理记录：宿主删除失败时记录原样保留
            await self.delete_host_bangumi(bangumi_id, file)
            deleted = await asyncio.to_thread(self.delete_records, bangumi_id)
            self.ctx.log.info(
                "番剧 ID=%s：已删除，清理 %d 条整理记录", bangumi_id, deleted
            )
            return {"deleted_records": deleted}

        return router

    @subscribe(TorrentOrganized.kind, timeout=30)
    async def on_organized(self, event: TorrentOrganized) -> None:
        if not event.files or event.bangumi_id is None:
            return
        new_files = await asyncio.to_thread(self.filter_new_files, event.files)
        if not new_files:
            return
        rss_id = await self.resolve_rss_id(event.bangumi_id)
        inserted = await asyncio.to_thread(
            self.save_event, replace(event, files=new_files), rss_id
        )
        if inserted:
            self.ctx.log.info(
                "种子 %s：新增 %d 条整理记录", event.torrent_hash, inserted
            )
