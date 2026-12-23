# 整理文件记录（organized-records）

AutoBangumi 4.0 插件。收到 `torrent.organized` 事件后，把正片和字幕的整理结果写入 SQLite，供外部程序查询和标记处理状态。

## 兼容版本

- AutoBangumi 4.0+
- `ab_sdk >=0.5,<1`
- Python 3.14+

## 安装与配置

1. 将打包产物 `organized-records-<版本>.zip` 解压到 AutoBangumi 配置目录下的 `plugins/local/organized-records/`，确保 `plugin.toml` 位于该目录根下。
2. 在 AutoBangumi WebUI 的「设置 → 插件」中开启「允许未签名插件」。
3. 在「设置 → 用户与访问控制 → API 令牌」创建一个 `scope=api` 的令牌，填写插件配置并启用插件：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `api_base_url` | `http://127.0.0.1:7892/api/v1` | AutoBangumi API 基础地址 |
| `api_token` | 必填 | AutoBangumi API 令牌（不带 `Bearer ` 前缀） |

## 数据库结构

数据库路径为 `<AutoBangumi 配置目录>/plugin-data/organized-records/data.db`，表名为 `organized_files`，启用 WAL 模式。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `file_path` | `TEXT` | 主键，下载器侧文件路径 |
| `file_kind` | `TEXT` | 直接取事件中的 `media` 或 `subtitle` |
| `bangumi_id` | `INTEGER` | 事件中的番剧 ID |
| `bangumi_name` | `TEXT` | 从路径提取的番剧名，无法提取时为 `NULL` |
| `rss_id` | `INTEGER` | 匹配到的 RSS 订阅 ID，未取得时为 `NULL` |
| `torrent_hash` | `TEXT` | 种子哈希 |
| `downloader_id` | `TEXT` | 下载器实例 ID |
| `status` | `INTEGER` | `0` 待处理（默认），`1` 已完成，`2` 预留给外部消费方（表约束允许 `0`、`1`、`2`） |
| `created_at` | `DATETIME` | 首次入库时间（UTC `CURRENT_TIMESTAMP`） |
| `updated_at` | `DATETIME` | 更新时间（初始同 `created_at`，由外部消费方更新） |

外部消费示例：

```sql
SELECT file_path, file_kind, bangumi_id, bangumi_name, rss_id,
       torrent_hash, downloader_id, status, created_at, updated_at
FROM organized_files
WHERE status = 0
ORDER BY created_at, file_path;
```

```sql
UPDATE organized_files
SET status = 1, updated_at = CURRENT_TIMESTAMP
WHERE file_path = ?;
```

## 开发、测试与打包

从 AutoBangumi 上游 Release 获取 `autobangumi_sdk-0.6.0-py3-none-any.whl` 并安装（不从 PyPI 安装），在插件目录执行：

```bash
cd examples/plugins/organized-records
ab-plugin validate .
python -m pytest
ab-plugin pack .
```

打包产物位于 `dist/organized-records-<版本>.zip`。修改 Python 代码后，在仓库根目录运行 `make format` 与 `make format-check`。
