# Doubao

通过本机 Doubao CLI 的 ACP v1 协议，在 Orca 侧边栏中聊天。插件名称和面板名称都是 **Doubao**。

这是独立的 worker-panel 插件，不占用其他 agent 的配置，也不修改 Orca 源码。

## 功能

- 选择本机 Orca 工作区，或填写本机目录的绝对路径。
- 流式回复、Markdown、代码、思考过程和工具调用展示。
- 工具审批：只转发 Doubao 提供的选项，取消或断开时撤回未完成的审批。
- 模型和推理强度：读取当前会话公布的选项，修改后以服务端返回的配置为准。
- 逐次确认、规划等模式：以当前 Doubao 会话提供的模式为准。
- 停止任务、断开连接、恢复插件创建的会话。
- 发送失败时保留草稿；不自动重发提示词。

## 要求

- Orca 1.4.248 或以上，运行环境需要提供插件服务。
- 已安装并登录的 Doubao CLI；已验证版本为 2.39.1。
- 本机工作目录。首版不支持 SSH、WSL 或另一台主机上的工作区。

先在运行插件的机器上执行：

```sh
doubao login
doubao auth status
```

## 安装

解压发布包，在 Orca 桌面应用中打开 **Settings → Plugins**，启用插件系统，再安装解压后的 `doubao` 文件夹。安装目录中不应包含 `node_modules`。
也可以使用连接到该桌面运行环境的官方 CLI：

```sh
orca plugin install ./doubao --json
```

从 GitHub 安装固定版本：

```sh
orca plugin install szrenwei/orca-doubao@v0.1.0 --json
```

仓库为私有时，运行 Orca 的机器需要先配置能读取仓库的 Git 凭证。使用 GitHub 安装后，插件 ID 为 `szrenwei.doubao`。

第一次安装会返回 `approval_required`，包含插件权限和本次内容的 fingerprint。审查后使用返回的完整 `--approve` 命令安装。不要复用其他版本的 fingerprint。

插件需要 Node worker 的执行能力，以运行 Doubao CLI；另外声明三个 Orca 权限：

- `workspace:read`：读取工作区名称和目录。
- `storage:own`：保存插件自己的会话记录。
- `settings:own`：读取插件自己的设置。

在右侧栏打开 **Doubao**，选择目录，点击 **新对话**。关闭面板不会主动取消正在执行的任务；使用 **停止** 或 **断开**结束任务或连接。

在 **Settings → Plugins → Doubao** 中可以设置可执行文件和默认目录。默认会自动定位 npm 安装的原生 Doubao 运行时，以避免 npm 启动器的更新确认读取 ACP 输入流。自定义命令必须是可执行文件路径或命令名，不能包含 shell 表达式。

## 会话与行为

插件保存自己的会话索引和 ACP session ID。恢复时调用 `session/load`，保持原来的工作目录；历史回放成功后替换显示记录，避免重复显示。

界面保留最近的消息，并限制消息长度和面板数据量；较早内容会注明已折叠。完整会话由 Doubao 保留。插件会话不自动进入 Orca 内置的 Agent Session History。

普通模式默认等待工具审批。完全放行只在当前 Doubao 会话提供该模式并由用户选择时启用。登录凭证由 Doubao 管理，插件不复制或保存凭证。

当前未启用图片输入或外部 MCP server。问答表单支持字符串、数字、布尔值及枚举；不支持嵌套或文件字段。

## 开发与验证

无需构建：Orca 直接加载 TypeScript 和 TSX。开发依赖仅用于类型检查，没有运行时 npm 依赖。

```sh
cd doubao
npm ci
npm run types
npm run typecheck
npm test
npm run check
npm run validate
# 提交变更后生成干净的安装目录和 ZIP
npm run package
```

`npm test` 默认只运行契约测试。真实测试会创建一段 Doubao 测试会话，并请求一条不使用工具的回复；需要已登录且能访问 Doubao：

```sh
DOUBAO_LIVE_TEST=1 npm test
```

开发加载：

```sh
orca plugin dev load ./dist/plugin --json
# 审查后使用返回的 --approve 命令
orca plugin open local.doubao --panel doubao --json
```

本机部分 headless daemon CLI 缺少插件开发资源时，可把 `ORCA_PLUGIN_CLI` 设置为同版本完整安装中的 `out/cli/index.js`，再运行上述 npm 命令。它只影响开发检查，不影响插件运行。

`npm run package` 只复制 Git 跟踪的文件到 `dist/plugin`，并生成 `dist/doubao-<版本>.zip`。对安装目录执行 `orca plugin inspect ./dist/plugin --json`；开发依赖不会进入安装包。

若 runtime 返回 `Plugin service is not available on this runtime`，该 runtime 没有提供插件服务；需在提供插件服务的 Orca 桌面运行环境中安装。类型检查、契约测试和真实 Doubao ACP 测试仍可独立执行。

## 代码结构

| 文件 | 职责 |
| --- | --- |
| `src/acp.ts` | stdio JSON-RPC、UTF-8 分片、请求及进程清理 |
| `src/runtime.ts` | 定位 Doubao，校验本机目录，选择原生启动入口 |
| `src/sessions.ts` | 会话状态、流式消息、审批、配置和恢复 |
| `src/worker.ts` | Orca 工作区、存储与面板请求入口 |
| `src/panel.tsx` | 使用 Orca 原生组件绘制聊天面板 |
| `src/protocol.ts` | 面板和 worker 的共享契约 |

## 官方参考

- [Orca 插件市场](https://orca.dev/plugins)
- [Luban Chat ACP 插件示例](https://orca.dev/plugins/eppen/luban-orca-plugin)
- `orca skills get orca-plugin-authoring`
