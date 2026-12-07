# 微湖大 · Windows 校园桌面

给湖南大学本科生使用的非官方客户端。首页先看下一节课的时间和地点，再进入七天课表、学业或生活查询。无需微信，不设自建账号服务器。

## 安装和首次使用
1. 下载 Windows x64 安装包并运行，安装到当前用户。从开始菜单打开 **微湖大**。本预览版没有商业代码签名；请从项目交付目录/仓库版本页取得安装包，并核对随附 SHA-256。不要为使用它关闭 Windows 安全防护。
2. 在自己的电脑连接校园网或学校 VPN，点击「登录学校账号」。如学校要求，请自行输入收到的短信验证码。不要在聊天、Issue 或截图里提交密码或验证码。
3. 「记住登录」默认关闭。开启后，只有学校会话通过 Windows DPAPI（当前用户）加密保存；重启时先向学校确认有效性。若断网，不能用旧的成绩、课表或余额冒充实时结果。退出将删除保存的票据；「设置」可清除账号偏好和本机自定义日程。
4. 在「周课表」按教学周查看、切换学期或增加本机日程；在「学业」「校园生活」选择项目，填写条件后查询。所有个人查询只读。点击来源会用系统浏览器打开已列入白名单的官方页面。
5. 用 Windows「设置 → 应用 → 已安装的应用」卸载。若不再使用这台电脑，先在应用里清除本机记录并退出，再卸载。

**可用性边界**：大物实验使用独立认证，目前只提示人工查看，不接收独立口令；不支持微信业务、研究生教务、离线成绩账单或修改学校预约。旧系统若仅支持 HTTP 或证书错误，客户端会拒绝传输而非降级。未用真实学生账号联调，不能以离线测试证明某个服务当前一定可用。明日、实验和考试摘要可独立关闭。校历和体测标准分别标明学年和版本，不把历史资料当作当年政策。

**在微湖大里查流量和未读数（0.1.5）**：进入「校园生活 → 校园网 → 已用流量（门户）」或「校园生活 → 校园邮箱 → 未读邮件数（门户）」，点击查询即可，复用已登录的学校账号，无需另开浏览器。门户未提供时不会显示为零。流量总量不是套餐余量，不能替代旧流量平台的月账单；某项旧平台查询失败，可以直接切回门户汇总。
## 从源码构建（Windows x64）
环境：PowerShell 7、Git、Node.js 24、Rust stable MSVC、Visual Studio 2022 C++ 桌面工具和 Windows SDK。客户端需要 Edge WebView2 Runtime；安装器在缺少该运行时的机器上需要网络。构建过程下载的是开发依赖，不传输校园账号。

```powershell
pwsh -File scripts/prepare-upstream.ps1
npm.cmd ci
pwsh -File scripts/source-archive.ps1
npm.cmd run desktop        # 开发窗口，结束后再打包
npm.cmd run installer      # x64 MSVC 主机上生成 NSIS 安装包
```

安装程序在 `src-tauri/target/release/bundle/nsis/`。源码归档同时分发在安装目录 `source/WeiHuda_PC-source.zip`。在项目本机也可以先 `. ./scripts/build-env.ps1` 使用已经下载到 `.tools` 的工具链。`npm run dev` 的浏览器预览仅用于排版，不能登录，不能查询。正式版没有本地 HTTP 服务。

```powershell
npm.cmd run build
cargo test --locked --release --manifest-path src-tauri/Cargo.toml
node --experimental-strip-types --test src/planner/tests/model.test.mjs src/services/services.test.mjs
node --test src/planner/tests/component.test.mjs
node src/services/services.browser.mjs
npx.cmd playwright test
```

真实账号验收清单见 `docs/ACCEPTANCE.md`，查询约定在 `src/planner/README.md`、`src/services/README.md` 与 `src-tauri/src/queries.rs`。许可证、上游精确版本及桌面修改见 `LICENSE`、`docs/UPSTREAM.md`。请勿提交登录票据、个人账单、验收用个人截图。
