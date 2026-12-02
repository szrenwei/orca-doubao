# 验证记录

验证环境：Linux，Orca 1.4.280，Doubao CLI 2.39.1，Node 26。

- TypeScript 类型检查通过。
- 15 项契约测试通过，覆盖面板、worker、真实 stdio 假进程、审批、恢复和异常处理。
- 真实 Doubao ACP 接入通过：创建会话、回复 `DOUBAO_PLUGIN_OK`、读取模型与 effort 配置、修改模型配置、断开后 `session/load` 恢复。
- Orca 官方 `plugin check` 的 fresh、conversation、approval、disconnected 四个状态均无 issues 和 warnings。
- 发布目录经过官方 `plugin validate` 与 `plugin inspect` 检查，开发依赖不进入安装包。

完成前代码评审发现并修复：

1. 进程组 leader 退出后，TERM-resistant 后代可能使清理无限等待。现有界清理拥有的进程组，并覆盖有管道、无管道两种后代场景。
2. 停止、断开与新发送交错。现有覆盖整个操作的锁，旧进程和旧 prompt 被单独捕获，结束前拒绝新发送和恢复。
3. 连接取消同时存储失败产生未处理 Promise 拒绝。现显式处理清理失败并显示错误。
4. 可选问答字段未填写也被提交。现省略没有输入或默认值的可选字段。

当前 headless runtime 未提供插件服务：`Plugin service is not available on this runtime`。
实际加载、安装及截图未完成；截图命令返回 `Showing plugin panels is only available in the Orca desktop app`。
上述界面检查为官方 Node 渲染检查，不能替代桌面应用中的实际安装验证。
