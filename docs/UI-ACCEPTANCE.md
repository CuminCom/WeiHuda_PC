# Windows 前端界面集成验收 · 2026-12-07

**结论：既有通用界面离线验收通过，不覆盖本轮插件实现。** 本机 Edge 运行 9 个场景 × 4 种显示配置，最后一轮 `36 passed (17.0s)`，无跳过、无重试。此前四档均复现「成绩详情按 Esc 后，焦点没有回到原行」；修复后的产物通过独立焦点回归测试。该轮未启动安装包、未调用 Rust 服务、未使用学校账号或发送短信。插件中心和评教页面不在该轮通过范围内。

## 受测产物与环境

- 该轮测试所针对的提交、构建和环境记录以本文件原有测试记录为准；不能将其结果外推为当前工作区插件代码的验收结果。
- 测试只替换 Tauri `invoke` 传输层；表单、查询适配、渲染、浏览器存储与键盘事件使用实际前端。另有一个完全不注入 Tauri 的浏览器预览测试。每例校验未发生外部页面请求、WebSocket 连接尝试或未捕获的页面异常；生产构建未检出测试账号、测试口令或 fixture 入口标记。

## 已通过的通用界面行为

| 范围 | 结果 |
|---|---|
| 访客与导航 | 五个侧栏入口、三个首页快捷入口与登录拦截正确；访客只读取会话状态，不发起个人查询。键盘导航和登录预览限制符合预期。 |
| 认证与退出 | 错密、短信挑战、错码、取消、重新验证及成功退出均走实际 UI；验证完成前不查询个人数据。浏览器存储不含测试口令或验证码。 |
| 换号隔离 | 甲乙账号的数据、偏好和在途响应按测试预期隔离。 |
| 异常与空结果 | 既有查询场景中的独立来源失败、空数据和会话过期状态按预期呈现。 |
| 学业表格与键盘 | 成绩筛选、空结果、记录详情与 Esc 后焦点返回通过。 |

以上是 2026-12-07 通用前端测试的历史结论，不作为当前插件功能证据。

## 插件功能当前状态

- 插件源码位于 `CuminCom/WeiHuda_PC_Plugins`；v1.0.0 已发布签名 `.whpkg` 和 `plugin-catalog.json`，客户端目录仍固定验证应用内 Ed25519 公钥。
- 本机插件 DryRun、公钥匹配、目录验签和 `plugin_store` 实际内置包/目录测试通过；只读预览 r80 构建完成。
- Edge 离线 UI 120 项通过，覆盖导航、插件入口和权限提示，但 Tauri IPC 使用模拟器；这不等同于在正式安装包里完成插件安装、实际 Wasm 运行或卸载验收。
- 正式 1.0.4 包启用普通评教最终提交。学校账号读取、暂存和最终状态未用真实账号验证，须由用户在本机逐次核对。

## 插件验收清单

| 场景 | 验收要求 | 当前状态 |
|---|---|---|
| 目录与安装 | 固定来源、目录签名、包摘要、下载/安装失败提示、卸载和导航 | 包/目录签名与摘要测试通过；正式客户端在线安装和卸载待本机验收 |
| 信任与权限 | 无效签名、未授权能力和非白名单操作被拒绝 | Rust 存储与授权测试通过；正式 UI 交互待安装包验收 |
| 插件界面 | 键盘操作、焦点、窄窗口、长课程名、空/错状态 | Edge 离线矩阵通过；真实 Tauri WebView 插件页待验收 |
| 评教读取与草稿 | 任务/课程/维度加载、批量编辑、单项覆盖、草稿恢复 | 合成 Wasm/host 测试覆盖；真实学校读取待用户验收 |
| 写入保护与恢复 | 未确认零写请求；逐课暂存；失败步骤重试；最终提交回读 | Rust 验证通过；学校暂存和最终提交不做自动化真实账号测试 |
| 真实学校状态 | 用户自行在平台核对最终状态 | 待用户在本人账号确认；离线测试不代替 |
## 实际截图复核

以下截图属于上述通用界面测试轮次，不展示也不验证插件中心或评教功能：

- [访客首页 · 1920×1080，100%](../test-results/desktop-edge/desktop-guest-navigation-shortcuts-and-keyboard-1920x1080-100pct/guest.png)：登录与三个入口同屏；[1366×768，125%](../test-results/desktop-edge/desktop-guest-navigation-shortcuts-and-keyboard-1366x768-125pct/guest.png) 仍能完整看到入口卡片，后续内容需纵向滚动。
- [短信对话框 · 1366×768，125%](../test-results/desktop-edge/desktop-password-and-SMS-e-df36c-ification-cancel-and-logout-1366x768-125pct/sms.png)：验证码焦点框、提交和取消按钮可见。
- [七列课表 · 1366×768，125%](../test-results/desktop-edge/desktop-next-class-seven-c-cc66d-d-details-week-and-semester-1366x768-125pct/week.png)：周日到周六同屏，长课名换行且冲突标识未被覆盖。
- [部分来源失败](../test-results/desktop-edge/desktop-independent-source-256be-confirmed-versus-empty-week-1366x768-100pct/partial-error.png) 与 [空账单](../test-results/desktop-edge/desktop-empty-bill-upstrea-1ab8e-rrors-global-session-expiry-1920x1080-125pct/empty-bill.png)：展示对应错误和空结果状态。
- [成绩详情打开](../test-results/desktop-edge/desktop-keyboard-focus-returns-to-grade-row-after-Escape-1366x768-100pct/grade-detail.png) / [按 Esc 后](../test-results/desktop-edge/desktop-keyboard-focus-returns-to-grade-row-after-Escape-1366x768-100pct/grade-return-focus.png)：关闭后原行获得焦点。

## 复跑与边界

在项目根目录执行：

```powershell
node node_modules/@playwright/test/cli.js test --config playwright.config.ts
```

只跑最紧凑布局可追加 `--project=1366x768-125pct`。端口占用会报错，不会接管其他进程。每次重跑会更新测试专用构建和截图；若要对比历史证据，应先保留该轮产物。

上述测试不覆盖真实 CAS/短信、校园网查询内容、DPAPI 有效会话保存、WebView2 安装包和操作系统级 125% 缩放，也不覆盖当前插件实现。真实账号行为须在相应环境中由用户核对。
