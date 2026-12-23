# AutoBangumi 插件目录

每个插件占用一个独立子目录：`examples/plugins/<plugin-id>/`，使用 `plugin.toml` 清单与 `ab_sdk` 开发（当前仓库 SDK 版本 `0.6.0`，清单建议声明 `sdk = ">=0.5,<1"`）。

在主仓库中开发时，直接复用 `backend/` 环境里的可编辑安装版 `ab_sdk` 与 `ab-plugin` 命令行，无需单独下载 `.whl`。

## 前置准备

首次在仓库内开发或运行插件工具前，先同步 `backend` 的开发依赖：

```bash
cd backend
uv sync --group dev
```

## 快速新建插件

### 方式一：使用脚手架生成（推荐：`rename` / `notifier` / `search`）

```bash
cd backend
uv run ab-plugin new <plugin-id> --kind notifier --dir ../examples/plugins
```

- `--kind` 支持：`rename`（默认，重命名策略）、`notifier`（通知渠道）、`search`（搜索站点）
- `<plugin-id>` 仅允许小写字母、数字和连字符（`^[a-z0-9]+(-[a-z0-9]+)*$`），不可使用保留名 `core`、`local`
- 脚手架会自动生成 `plugin.toml`、`<plugin_pkg>/__init__.py`、`tests/test_contract.py`、`pyproject.toml` 与 `README.md`

### 方式二：复制相近示例作为模板（事件订阅、钩子、路由、前端挂载点等）

对于脚手架未覆盖的扩展点，直接复制最接近的现有插件目录：

```bash
cp -r examples/plugins/nfo-writer examples/plugins/<plugin-id>
```

复制后修改以下 4 处：

1. 重命名目录 `<plugin-id>/` 与内部 Python 包 `<plugin_pkg>/`（连字符转下划线）
2. 更新 `plugin.toml` 中的 `id`、`name`、`version`、`entry`、`description`、`permissions`、`extension_points`
3. 更新 `pyproject.toml` 中的 `project.name` 与 `version`（仓库内保持 `dependencies = ["autobangumi-sdk"]`，无需写本地 `.whl` 路径）
4. 替换 `tests/` 下的测试用例与 `README.md`

## 标准目录结构与最小骨架

```text
examples/plugins/<plugin-id>/
├── plugin.toml                  # 插件清单（必需）
├── <plugin_pkg>/
│   └── __init__.py              # Plugin 子类与扩展实现（必需）
├── tests/
│   └── test_<plugin_pkg>.py     # 单元测试 / 契约测试
├── pyproject.toml               # 仅本地开发测试使用，ab-plugin pack 会自动排除
├── README.md                    # 插件说明、配置项与用法
├── vendor/                      # 可选：纯 Python 第三方依赖
└── web/                         # 可选：前端 Web Component 构建产物（源码放 web-src/）
```

最小 `plugin.toml`：

```toml
[plugin]
id = "my-plugin"
name = "我的插件"
version = "0.1.0"
sdk = ">=0.5,<1"
entry = "my_plugin:MyPlugin"
description = "一句话说明插件用途"
authors = ["your-name"]
permissions = ["network"]          # 仅展示用，如 network / filesystem / subprocess
extension_points = ["notifier"]    # 仅展示用，按实际扩展点填写
```

最小 `my_plugin/__init__.py`：

```python
from pydantic import BaseModel, Field
from ab_sdk import Plugin, hook, points, provider, secret_field, subscribe


class Options(BaseModel):
    endpoint: str = Field("", title="接口地址")
    token: str = secret_field(title="访问令牌")  # WebUI 密码框，读取时自动脱敏


class MyPlugin(Plugin[Options]):
    config_model = Options  # self.config 为校验后的 Options 实例

    @provider(points.NOTIFIER, id="my-plugin")
    def channel(self): ...

    @hook(points.TORRENT_FILTER, priority=50)
    def filter_torrent(self, torrent, release, bangumi): ...

    @subscribe("torrent.organized", timeout=600)
    async def on_organized(self, event): ...
```

## 校验、测试、热重载与打包

以下命令在仓库根目录或 `backend/` 下执行：

```bash
# 1. 校验清单、SDK 版本范围、入口模块与原生扩展检查
cd backend
uv run ab-plugin validate ../examples/plugins/<plugin-id>

# 2. 运行单个插件测试
uv run pytest -q \
  -c ../examples/plugins/<plugin-id>/pyproject.toml \
  --rootdir ../examples/plugins/<plugin-id> \
  ../examples/plugins/<plugin-id>/tests

# 3. 链接到本机 AB 并开启热重载（需先启动过一次 AB 生成配置文件）
uv run ab-plugin dev ../examples/plugins/<plugin-id> --config-dir src/config
# 重启一次 AB 后，修改插件源码会自动重载

# 4. 打包为可安装的 zip（自动排除 tests/、pyproject.toml、web-src/、dist/ 等）
uv run ab-plugin pack ../examples/plugins/<plugin-id> -o ../examples/plugins/<plugin-id>/dist
```

校验并运行全部示例插件测试（与 CI 一致，在仓库根目录执行）：

```bash
scripts/test_example_plugins.sh
```

> 若在 Docker 中调试或安装：将插件目录复制（或把打包产物解压）到 `<AutoBangumi 配置目录>/plugins/local/<plugin-id>/`，然后在 WebUI「设置 → 插件」中开启「允许未签名插件」并启用。
>
> 若将插件移出本仓库独立开发：在仓库根目录执行 `uv build --wheel backend/sdk --out-dir sdk-dist` 构建 SDK 轮子（或从 GitHub Release 下载），再在插件目录运行 `uv add /path/to/autobangumi_sdk-<版本>-py3-none-any.whl`。

## 开发约定与避坑要点

- **依赖边界**：只导入 `ab_sdk`，禁止导入宿主内部的 `module.*`。
- **纯 Python 限制**：插件目录内不得包含原生扩展（`.so` / `.pyd` / `.dylib` / `.dll`）；第三方纯 Python 依赖需打包进 `vendor/`，宿主不会为本地插件执行 `pip`。
- **钩子不可变**：钩子收到的对象是只读快照，修改后请返回 `dataclasses.replace(...)`，无需改动时返回 `None`。
- **事件与 IO**：`torrent.organized` 等事件为「至少一次」投递，处理逻辑须保证幂等；事件里的路径是下载器视角，操作本地磁盘前需做路径映射；阻塞文件/数据库 IO 放入 `asyncio.to_thread`。
- **熔断与错误返回**：连续 5 次未捕获异常会触发熔断并自动禁用插件；`Notifier.send` 在远端拒绝时应返回 `False` 而非抛异常；`RenameStrategy.target_name` 遇到无法处理的输入应抛出 `RenameSkipped`。
- **测试写法**：用 `ab_sdk.testing.create_plugin(PluginCls, options, data_dir=tmp_path)` 构造插件实例；异步方法用 `asyncio.run(...)` 驱动；Provider 类插件优先继承 `ab_sdk.testing` 里的契约测试套件（`NotifierContract`、`RenameStrategyContract`、`SearchSiteContract`、`DownloaderContract`）。

## 现有插件速查

按场景挑选最接近的示例作为参考或复制起点：

| 插件 | 类型 / 扩展点 | 说明 |
| --- | --- | --- |
| [organized-records](./organized-records/) | 事件订阅（`torrent.organized`）+ SQLite | 记录整理后的正片与字幕到 SQLite，供外部消费与状态标记 |
| [nfo-writer](./nfo-writer/) | 事件订阅（`torrent.organized`） | 正片旁写入 Kodi / Jellyfin `.nfo`，演示路径映射与幂等写入 |
| [strm-writer](./strm-writer/) | 事件订阅（`torrent.organized`） | 按媒体目录结构生成 `.strm` 文件 |
| [run-command](./run-command/) | 事件订阅（`torrent.organized` / `file.renamed`） | 整理或重命名后执行外部命令，演示子进程参数与超时控制 |
| [webhook-on-event](./webhook-on-event/) | 事件订阅（`@subscribe("*")`） | 将事件 POST 到指定 URL，演示配置表单、秘密字段与 HMAC 签名 |
| [custom-rss-site](./custom-rss-site/) | `search_site` + `http.request` 钩子 | 新增搜索站点并为请求附加 Cookie，含 `SearchSiteContract` |
| [template-rename](./template-rename/) | `rename_strategy` | 支持自定义过滤器的文件名模板，含 `RenameSkipped` 与契约测试 |
| [manual-pick](./manual-pick/) | `[[plugin.ui]]` + `api_router` + 事件 / KV | 番剧详情页前端挂载点、插件 REST 路由与 KV 存储完整示例 |
| [ntfy-notifier](./ntfy-notifier/) | `notifier` | 推送到 ntfy 主题，最精简的 `NotifierContract` 参考模板 |
| [slack-notifier](./slack-notifier/) | `notifier` | Slack Incoming Webhook，演示 mrkdwn 转义与海报图片块 |
| [synology-chat-notifier](./synology-chat-notifier/) | `notifier` | Synology Chat 传入 Webhook，表单 `payload` 编码 |
| [apprise-notifier](./apprise-notifier/) | `notifier` | 通过 Apprise API 转发通知到上百种服务 |
| [onebot-notifier](./onebot-notifier/) | `notifier` | OneBot v11 HTTP API（QQ 私聊 / 群消息，附海报） |
| [wpush-notifier](./wpush-notifier/) | `notifier` | WPUSH 多渠道推送 |

## 相关文档

- [插件开发总览](../../docs/dev/plugins.md)（含全部 16 个扩展点导航）
- [核心概念](../../docs/dev/plugins/concepts.md) · [配置表单](../../docs/dev/plugins/config-forms.md) · [事件系统](../../docs/dev/plugins/events.md) · [前端挂载点](../../docs/dev/plugins/frontend-slots.md)
- [命令行 `ab-plugin`](../../docs/dev/plugins/cli.md) · [获取与构建 SDK](../../docs/dev/plugins/sdk.md) · [示例插件说明](../../docs/dev/plugins/examples.md)
- [AI 插件开发 Skill](../../skills/autobangumi-plugin/SKILL.md)
