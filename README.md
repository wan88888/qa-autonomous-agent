# QA Lab · Web / App QA Agent V0.2

本机运行的 QA 工作台：创建任务 → 同源 Web 探索 → 采集截图与日志 → 独立重放异常 → 输出报告与可复用用例。Android 与 iOS 模拟器提供需求生成、受限 Maestro Flow 和本机设备执行。界面与报告为中文。

设计依据：[调研报告与 MVP 范围分析](docs/RESEARCH-TO-MVP.md)。

## 启动

要求 Node.js 22.13+（推荐 24 LTS）和 npm。

```bash
npm install
npm run browser:install
npm run dev
```

打开 http://127.0.0.1:5173 。API 位于 http://127.0.0.1:4310 。首次进入可创建真实测试任务。示例入口已移除；内部 `/demo` 沙盒仅用于自动回归测试。

构建后单进程运行：

```bash
npm run build
npm start
```

此时工作台与 API 均位于 http://127.0.0.1:4310 。`npm test` 执行核心规则、输入、安全边界与报告相关测试。

## V0.2 工作台验收

1. 首次启动时，工作台没有预置项目。在「项目管理」新建 Web 项目并按需绑定登录态。在「用例库」录制操作、添加断言，可按分组筛选、编辑、启停、复制或勾选批量执行。
2. 在「执行中心」点击「一键回归」运行当前项目全部已启用的用例。工作台保留提交时的用例快照、执行结果、截图和历史对比，支持取消、重跑、导出 Markdown 和 JSON。
3. 断言失败后，在「缺陷管理」复核证据，确认缺陷并转为待修复。修复后点击「标记已修复」和「执行修复复测」。系统按原始用例快照复测，通过并取得证据后关闭缺陷，失败则重开，环境阻塞时保留待复测状态。
4. 运行 `npm run build` 后，可用 `npm run test:regression-ui` 在独立的临时工作台和测试网站验证上述流程，不影响当前工作台数据。

### 通用 Web 录制与回放

1. [项目管理](http://127.0.0.1:4310/projects) → 新建项目，填写测试网站的完整地址，按需绑定同源登录态，点击「保存并进入录制」。已有 Web 项目直接进入「用例库 → 新建用例」。
2. 填写用例名称，检查第 1 步的站内路径，点击「开始录制」。工作台所在电脑会打开独立 Chromium 窗口。操作仅在该窗口记录。可录制点击、填写、原生下拉选择、勾选或取消勾选、回车和点击链接跳转。通过 ↕ 移开工具栏。暂停期间的操作不会回放。
3. 在悬浮工具栏选择断言类型，点「选取元素」，再点高亮目标。可核对可见性、文字、输入值和勾选状态。选择地址或标题后直接点「添加断言」。Esc 退出选取。
4. 「完成录制」→ 返回工作台 → 核对草稿 →「采用步骤」。采用会替换编辑中的步骤，直到保存才会改动用例。可调整或删除步骤、复用元素、补充断言。每条最多 60 步，最后一步需要是断言。点击「保存并执行」，在执行中心核对实测值和截图。重新录制前可复制用例留底。
5. 优先使用测试标识、ID、名称属性、占位文字、标签及精确文字。缺少稳定属性时回退到 CSS 路径。匹配多个元素时回放会受阻，建议改用唯一标识。模板、项目配置和已保存的录制步骤都保存在本机。

只使用获准测试的站点和测试数据。录制与回放默认采用同源 GET/HEAD 和登录态策略，拒绝写请求、跨域资源、重定向、WebSocket 与下载。依赖外域 CDN、跨域 API、SSO 跳转或 POST 查询的站点可能无法完成录制。内网站点需先在「系统能力 → 本地网络目标」配置允许的 Origin。只支持单标签页的主文档，不录制 iframe 内部、画布手势、拖拽、文件或浏览器地址栏。录制窗口与回放使用同一默认视口，录制会话最多 15 分钟。密码框和常见敏感字段会跳过，普通输入值、页面文字和截图可能包含业务信息，请勿使用真实凭据或个人数据。

录制工具栏还可记录悬停、打开站内地址、表格整列、接口响应状态和无写请求断言。整列按当前 DOM 行顺序比较，适用于非虚拟滚动表格。接口只记录方法、路径与状态码，不保存请求体或查询串。无写请求从最近一次“打开站内页面”开始计数。用“延后下次查询响应”后连续输入两次搜索内容，再添加“后发查询先返回”和最终页面断言，可验证真实同路径 GET 查询的乱序返回。第一次响应延后 1.35 秒，不替换响应数据。

#### 本机隔离写入

普通 Web 项目保持只读。仅在本机专用测试环境配置了 `.data/web-sandboxes/<项目 UUID>.json`（文件权限 0600）时，可为具体用例选择隔离身份。配置包含已允许的 127.0.0.1 站点 `origin`、探测路径 `probe`、按 HTTP 方法和精确路径授权的 `writes` 列表、以及按名称索引的 `identities`。身份可使用本机同源登录态 `profile`，或测试专用的 `loginPath` 和 `password`。测试密码保存在本机私有配置中，仅在该登录页的唯一可见密码框填入，步骤中只保存操作类型。不要提交或共享配置文件。

每次录制和每条回放生成新的 `X-QA-Isolation` 标识。测试服务必须按标识提供独立数据副本，并在 HEAD 探测与写响应中回传相同标识。探测失败即停止。数据隔离由测试服务实现，回传标识本身不能保证隔离。仅允许同源、无查询串的指定接口，支持不带正文或小于等于 256 KiB 的 JSON 写请求。不要绑定生产站点或日常账号。

完成构建后运行 `npm run test:web-recorder` 可在两个临时站点验证录制与回放，设置 `QA_TEST_HEADED=1` 可查看实际录制窗口。

## 真实能力与限制

- **Web**：真实 Chromium 执行、同源安全导航与低风险按钮、DOM 状态去重、步骤/时间预算、取消、截图和 Trace、异常去重及独立上下文复现。重放按钮使用已保存路径；Playwright 导出便于继续改写为回归测试。
- **判定**：只有相同技术异常在独立重放中再次出现才计为 confirmed；无法充分复现为 suspected；环境或权限障碍为 blocked。任务 completed 表示执行结束，并不代表被测应用没有缺陷。
- **Android**：填写 applicationId 与需求，生成待审用例和受限 YAML；执行要求应用已安装在已授权设备/模拟器，并具备 Java、Maestro、adb。未配置环境会明确阻塞。需求用例不因启动冒烟通过而被算作已验证。
- **iOS**：填写 Bundle ID，选择已启动的 Xcode 模拟器并预先安装待测 `.app`；与 Android 共用受限 Maestro 执行与证据输出。不支持 iPhone 真机。
- **登录态**：Web 任务可打开独立 Chrome 窗口手动登录后保存，或导入 Playwright storageState JSON。仅保存目标站点 Cookie / localStorage，探索和复核均从同一快照开始。不读取日常 Chrome 默认目录，不包含 sessionStorage / IndexedDB；登录过期需重新保存。
- **模型**：无 API key 也可完成 Web 规则探索和 移动端模板规划。配置模型后，Web 可按需求和页面信息对安全候选动作排序，移动端可生成需求测试草案。模型不能新增动作、扩大网络权限或替代确定性缺陷判定；模型错误会退回规则排序。生成的用例必须补足真实业务预期。
- **报告**：Markdown、JSON、用例集和 Playwright 文件可本地下载；配置飞书应用后，通过「发布飞书」创建两份云文档。未配置不产生外部发布。
- **不包含**：APK/IPA 上传与安装、表单提交、视觉回归、复杂业务正确性判断、多人账户/权限与分布式队列。

当前默认安全探索不会提交表单、发送写请求或执行高风险按钮。第三方资源、跨源跳转等可能被限制；相关阻塞不代表产品缺陷。仍应在授权的测试环境使用，HTTP GET 也可能被目标实现为有副作用的动作。

## 配置

在工作台「系统能力」配置模型、飞书及执行环境；可保存并测试连接。Gemini、DeepSeek、千问、豆包有地址预设，Agnes 可自定义兼容接口。模型 ID 请按服务商控制台填写，千问区域 / 工作空间应与 Key 匹配。连接测试只发送固定提示或验证飞书鉴权，不创建报告。

配置保存在 `.data/settings.json`，权限 0600，未加密。密钥只在填写时发送到本机服务，读取接口仅返回是否已配置。登录态位于 `.data/auth`，权限同样受限；请勿提交或分享。也可复制 `.env.example` 为 `.env`，本机设置优先覆盖同名环境变量。

| 变量 | 用途 |
|---|---|
| `PORT` | API/生产工作台端口，默认 4310 |
| `QA_DATA_DIR` | SQLite 与证据目录，默认 `.data` |
| `QA_ALLOWED_ORIGINS` | 显式允许的内网测试 origin，逗号分隔，如 `http://127.0.0.1:8080` |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE` | 可选已有 Chromium 可执行文件 |
| `QA_LLM_BASE_URL` | OpenAI 兼容 API 基址，默认 `https://api.openai.com/v1` |
| `QA_LLM_API_KEY` / `QA_LLM_MODEL` | Web 候选排序 / 移动端需求规划的模型凭证与名称 |
| `QA_JAVA_HOME` | 工作台使用的 Java Home，避免修改系统配置 |
| `ADB_BIN` | ADB 命令或可执行文件路径 |
| `MAESTRO_BIN` | Maestro 命令或可执行文件路径 |
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | 飞书企业自建应用，需云文档创建、写入和读取权限 |
| `FEISHU_FOLDER_TOKEN` | 可选报告目标文件夹，应用需有访问权 |

配置模型后，Web 页面标题、URL、候选元素文本和测试需求会发送给所配置的模型服务；移动端会发送 App ID 与测试需求。截图和 Trace 不发送给模型。未配置密钥或模型名时不调用模型。

截图、日志和 Trace 可能包含被测页面数据，存储在本机 `.data/artifacts/<run-id>/`。它们不会自动上传。飞书文档中的本机证据地址不能供他人远程访问；团队使用需另外配置受控对象存储。服务仅监听回环地址，不适合直接反向代理到公网。

测试目标默认禁止内网与保留 IP，内置沙盒例外仅限 `/demo`。显式内网 allowlist 仅应包含自己的测试服务。应用级请求限制不能替代生产环境的网络/进程沙箱。

## 结构

```text
src/                    React 工作台与共享类型
server/index.ts         HTTP API、串行队列、取消与预算
server/store.ts         SQLite 持久化与重启恢复
server/policy.ts        测试目标与请求边界
server/runners/         Web / Android / iOS 执行器
server/integrations/    规划、Markdown / Playwright / 飞书输出
server/demo.ts          固定缺陷沙盒
tests/                 逻辑与回归测试
```

API 主要入口：`GET /api/health`、`GET/POST /api/runs`、`GET /api/runs/:id`、`POST /api/runs/:id/cancel`、`POST /api/runs/:id/replay`、`GET /api/runs/:id/report`、`GET /api/runs/:id/cases`、`POST /api/runs/:id/publish`、`POST /api/mobile/plan`。API 返回真实运行数据，错误使用 `{ "error": "..." }`。

历史记录与证据在重启后保留；中断中的任务标记为 blocked，由用户选择重放，避免重启后静默重复操作。

端到端验收：启动本机服务后运行 `npm run test:e2e`，会创建沙盒测试、重放和取消测试记录，并验证证据链接和输出。相同数据目录只允许一个服务实例运行。

配置 API：`GET/PUT /api/settings`、`POST /api/settings/test/:kind`、`GET /api/health?refresh=1`。登录态 API：`GET/POST /api/auth/profiles`、`DELETE /api/auth/profiles/:id`、`POST /api/auth/login`、`POST /api/auth/login/:id/save`、`DELETE /api/auth/login/:id`。

Chrome 默认用户目录限制：[Chrome 官方说明](https://developer.chrome.com/blog/remote-debugging-port)。模型地址依据：[Gemini](https://ai.google.dev/gemini-api/docs/openai)、[DeepSeek](https://api-docs.deepseek.com/)、[千问](https://help.aliyun.com/zh/model-studio/base-url)、[豆包](https://docs.volcengine.com/docs/ark/compatible-with-openai-sdk?lang=en)。

## 使用飞书登录工作台

进入 [登录页](http://127.0.0.1:4310/login)，选择「使用飞书账号继续」。该流程使用浏览器绑定 state、PKCE S256、单次 v2 授权码交换和企业白名单校验；不请求文档权限。成功后进入 QA 工作台，点击左下角账号可退出。

在「系统能力 → 飞书账号登录」配置登录专用 App ID / Secret、允许的企业 Tenant Key、完整回调 URL。在飞书开发者后台的「安全设置 → 重定向 URL」追加 **http://127.0.0.1:4310/auth/feishu/callback**，保留其他应用所需的回调地址。登录页必须与所选回调地址同源；若使用 localhost 或 Vite 开发端口，需同时改工作台设置和飞书后台。授权完成后前端清除地址栏参数，服务端验证身份。失败时显示原因并可返回重试。

登录使用 `QA_LOGIN_FEISHU_APP_ID`、`QA_LOGIN_FEISHU_APP_SECRET`、`FEISHU_ALLOWED_TENANT_KEYS`、`FEISHU_REDIRECT_URI`，本机保存值覆盖同名环境变量。报告发布仍只使用 `FEISHU_APP_ID` / `FEISHU_APP_SECRET`；两组凭据没有回退关系。登录配置文件仅保存在本机，不会读取源项目或随源配置自动更新。

首次登录按应用 ID 和飞书 open_id 建立本地 SQLite 身份；复用时更新姓名和 HTTPS 头像，不按邮箱或姓名匹配。设置 `FEISHU_AUTO_CREATE_USER=false` 后只有已关联账号可以登录。停用的账号或不在白名单内的企业不能登录。当前工作台是共享的本机工作区，不同步其他系统的用户、角色、任务或文档授权。会话使用 HttpOnly Cookie，八小时或退出/重启后失效，飞书用户令牌不保存。

默认保留本地访问。需要登录后才能查看业务 API 和证据时，在验证过真实登录后设置 `QA_REQUIRE_FEISHU_LOGIN=1` 并重启。若需在本机恢复配置，将其设为 0 后重启。
