# MVP 验收记录

验证时间：2026-10-15，Asia/Shanghai。本记录区分真实执行与使用替身的集成测试，不代表生产基准指标。

## 通过的验证

- `npm run build`：TypeScript 检查与 Vite 生产构建通过。
- `npm test`：32 项逻辑/模块测试通过，覆盖目标与网络边界、异常指纹、重放预算、LLM 排序校验与回退、受限 YAML、取消/超时、设备/JUnit 判定、计划保留、报告导出及飞书限频/读回逻辑。
- `npm run test:e2e`：使用真实 Chromium 访问内置 `/demo`；首次执行 28 个动作、3 个状态、10 条用例，独立复现并确认 HTTP 503 与 JavaScript 异常，保存 42 份截图/Trace/证据产物。正常页面检查通过。已保存路径重放再次确认两类错误。
- 端到端同时检查：全部证据 URL、取消排队任务、Android 规则计划保持 pending、禁止脚本的 YAML 标记 blocked、非法 URL、跨站请求和报告下载。
- `npm run test:lifecycle`：在独立临时数据目录中，验证 10 个任务容量限制、取消释放名额、重复启动因端口占用退出且不修改原进程任务。
- 工作台浏览器验收：选择运行、查看问题/用例/附件、Web/Android 创建表单、Android 计划生成；390px 窄屏无横向溢出，前端未记录 console error/warn。

## 本轮未完成真实环境联调的能力

- LLM：没有模型凭据，测试使用受控响应替身；无密钥时真实运行采用规则探索。
- Android：本机执行环境尚未就绪，没有在真实 App/设备上执行。设备、失败、JUnit 成功与计划保留逻辑通过替身测试。
- 飞书：没有配置应用凭据；双文档、分批写入、限频重试与读回检查通过 mock 测试，本轮没有创建外部文档。
- APK/IPA 导入、iOS、登录态/业务断言和多租户部署均不在本版完成范围。

测试记录仍在本机 SQLite 中，工作台可以直接回看沙盒运行及重放结果。截图：[工作台](workbench-preview.jpg)。


## 2026-10-16 验收反馈修订

- `npm run build` 通过；`npm test` 共 38 项通过。新增配置脱敏/权限/持久化、模型连接响应校验、登录态域隔离、iOS 设备解析/执行/阻塞与真实 Web 登录态复核测试。
- 登录态测试使用真实 Chromium 和本机临时 HTTP 站点：Cookie 成功进入探索与独立复核上下文，并再次确认同一 JavaScript 异常。未访问用户真实账户。
- iOS 执行测试使用模拟 `xcrun` / Maestro 命令与 JUnit 文件，验证只选择已启动目标设备；未在真实 iOS App 上执行。
- Chrome 页面验收：示例入口已消失，示例/验收记录已移出工作台；iOS 入口、Bundle ID、规则计划和 YAML 可用；专用 Chrome 登录窗口成功打开并能取消关闭；配置页展示服务预设与真实环境诊断。
- 本机 Java 路径已修正为可用 JDK 17；Maestro 2.9.0 与 ADB 就绪。未连接 Android 设备；32 台可用 iOS 模拟器均未启动。模型与飞书尚无用户凭据，未进行真实外部调用或发布。
- 已支持 iOS 模拟器执行和 Cookie/localStorage 登录态注入；仍不包含 iPhone 真机、APK/IPA 安装、sessionStorage/IndexedDB 注入与业务正确性自动判断。
- 之前的 5 条示例/验收记录与证据已移到 `.data/removed-demo-backup-*`，不在工作台显示；内部沙盒保留供回归测试。

配置页截图：[系统能力与配置](settings-preview.png)。
