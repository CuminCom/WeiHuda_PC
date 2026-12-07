# Windows 前端界面集成验收 · 2026-12-07

**结论：离线前端验收通过。** 本机 Edge 运行 9 个场景 × 4 种显示配置，最后一轮 `36 passed (17.0s)`，无跳过、无重试。四档曾全部复现「成绩详情按 Esc 后，焦点没有回到原行」；并行更新后的产物通过了独立的焦点回归测试。未启动安装包、未调用 Rust 服务、未使用学校账号或发送短信。

## 受测产物与环境

- 从工作区应用入口正常做 Vite 生产构建，单独输出到 `test-results/desktop-build/`，用 `127.0.0.1:1421` 提供静态文件。未复用开发服务器，也未覆盖打包用的 `dist/`。测试结束后 1421 已无监听。
- 受测 JS：`index-Cz2gd5IJ.js`，SHA-256 `b47df8122c2564954a40fd54c320c44f19808d66ed179baf44e752f70fc0d778`；CSS：`index-BeOZMJqA.css`，SHA-256 `5a0bd9fa90004de6db88af688677dfd527279f2cdf4aa2286c1402b6f2d29ddd`。这份结论不自动适用于不同指纹的发行包。
- Playwright Test 1.65.2；Microsoft Edge 158.0.4370.61（无头）。校园时钟固定为北京时间 2026-12-07 07:40，便于核对周一的下一节课。
- 测试只替换 Tauri `invoke` 传输层；表单、查询适配、渲染、浏览器存储与键盘事件均使用实际前端。另有一个完全不注入 Tauri 的浏览器预览测试。每例校验未发生外部页面请求、WebSocket 连接尝试或未捕获的页面异常；生产构建未检出测试账号、测试口令或 fixture 入口标记。

| 截图物理像素 | 缩放 | 实测 CSS 视口 | 每档结果 |
|---|---:|---|---|
| 1366 × 768 | 100% | 1366 × 768 | 9/9 |
| 1366 × 768 | 125% | 1093 × 614 | 9/9 |
| 1920 × 1080 | 100% | 1920 × 1080 | 9/9 |
| 1920 × 1080 | 125% | 1536 × 864 | 9/9 |

125% 同时缩小逻辑视口并使用 `deviceScaleFactor: 1.25`；已核对浏览器视口、DPR 和输出 PNG 尺寸。这是内容区的布局验收，不是 Windows 系统缩放或原生窗口边框的实机验证。

## 通过的行为

| 范围 | 检查到的结果 |
|---|---|
| 访客与导航 | 五个侧栏入口、三个首页快捷入口与登录拦截正确；访客只读取会话状态，不发起个人查询。Tab 能到达跳转链接，Enter 将焦点移到主标题，再 Tab 可进入登录；Esc 回原按钮。纯浏览器提交登录会得到预览限制提示。 |
| 认证与退出 | 错密、短信挑战、错码、取消、重新验证及成功退出均走实际 UI；验证完成前不查询个人数据。复选框状态正确传入，浏览器 localStorage/sessionStorage 不含测试口令或验证码。 |
| 换号隔离 | 甲新建待办并关闭明日预览，退出后乙保持默认偏好且看不到甲的安排。甲在途的考试结果在乙登录后送达浏览器，仍不显示；切回甲后，待办、偏好和考试结果均正确。 |
| 首页与课表 | 首页显示下一节的名称、08:00–09:40 和测试楼 101，明日课单独显示。周课表七列同排、两条重叠课程分别标示时间冲突；可看无课日、无课表课程、键盘打开详情并返回，切周和切换学期后不残留旧课程。 |
| 异常与空结果 | 考试来源网络不可达时，其余课程与本机日程仍可用；重试成功才显示无考试。课表格式错误显示未确认，不冒充七天无课。网络账单的零记录、上游不可用、单服务失效、全局登录过期分别呈现；仅全局过期收起个人查询。 |
| 学业表格与键盘 | 按学期查询成绩、筛选、无匹配和清除筛选、记录详情、按成绩标识查询构成均通过。课程卡片及成绩详情支持 Enter/Esc；关闭后原条目重新获得焦点。 |

## 实际截图复核

最后一轮留存 36 张 PNG（每档 9 张）；以下为代表性原图。截图前检查了文档和主内容区均无整体横向溢出。

- [访客首页 · 1920×1080，100%](../test-results/desktop-edge/desktop-guest-navigation-shortcuts-and-keyboard-1920x1080-100pct/guest.png)：登录与三个入口同屏；[1366×768，125%](../test-results/desktop-edge/desktop-guest-navigation-shortcuts-and-keyboard-1366x768-125pct/guest.png) 仍能完整看到入口卡片，后续内容需纵向滚动。
- [短信对话框 · 1366×768，125%](../test-results/desktop-edge/desktop-password-and-SMS-e-df36c-ification-cancel-and-logout-1366x768-125pct/sms.png)：验证码的焦点框清楚，提交和取消按钮都可见。
- [七列课表 · 1366×768，125%](../test-results/desktop-edge/desktop-next-class-seven-c-cc66d-d-details-week-and-semester-1366x768-125pct/week.png)：周日到周六同屏；周一的长课名换行，地点和两枚「时间冲突」标识未被覆盖。
- [部分来源失败 · 1366×768，100%](../test-results/desktop-edge/desktop-independent-source-256be-confirmed-versus-empty-week-1366x768-100pct/partial-error.png) 与 [空账单 · 1920×1080，125%](../test-results/desktop-edge/desktop-empty-bill-upstrea-1ab8e-rrors-global-session-expiry-1920x1080-125pct/empty-bill.png)：前者有网络原因和重试入口，仍显示明日课程；后者明确写明「0 条记录」「暂无记录」。
- [成绩详情打开](../test-results/desktop-edge/desktop-keyboard-focus-returns-to-grade-row-after-Escape-1366x768-100pct/grade-detail.png) / [按 Esc 后](../test-results/desktop-edge/desktop-keyboard-focus-returns-to-grade-row-after-Escape-1366x768-100pct/grade-return-focus.png)：后图第一行「详情」有清楚的焦点框，与焦点断言一致。

## 复跑与边界

在项目根目录执行（使用已有依赖和系统 Edge，无需安装浏览器）：

```powershell
node node_modules/@playwright/test/cli.js test --config playwright.config.ts
```

只跑最紧凑布局可追加 `--project=1366x768-125pct`。端口占用会报错，不会接管其他进程。每次重跑会更新测试专用构建和截图；若要对比历史证据，应先保留该轮产物。

真实 CAS/短信、校园网查询内容、DPAPI 有效会话保存、WebView2 安装包和操作系统级 125% 缩放不在本报告的通过范围，仍需在相应环境验证。
