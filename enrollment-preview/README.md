# 选课助手单页预览

双击 EXE，从微湖大左侧「插件 → 选课助手」打开。一次可添加多个完整通知单编号，按住左侧拖动手柄或用箭头调整优先级。确认后会锁定顺序，点「取消计划并调整」可重新排序。设置选课系统开放时间，再一次核对并确认整份清单。此构建仅运行本地演练，选课中心自动登录、实时余量和提交尚未接入。

用于匹配教学班编号的目录来自 2026–2027 第二学期分享包。教学班编号对应学校选课页面的「通知单编号」。演练以空课表为起点，不代表学校已有课表、学分上限或实时余量。未匹配的教学班保留在列表并跳过演练。

保持桌面客户端打开。导航到其他页面不会取消已经确认的计划。退出应用或更换账号会结束当前计划。达到开放时间后，本地演练执行一次。

## 从对应源码包构建

```powershell
. ./scripts/build-env.ps1
$env:VITE_ENROLLMENT_PREVIEW='1'
npm.cmd run tauri -- build --ci --no-bundle --config src-tauri/tauri.netflow-preview.conf.json -- --locked
node enrollment-preview/smoke.mjs
```

## 联机验收预览

在微湖大先登录自己的学校账号，再进入「插件 → 选课助手」。先点「验证自动登录（不提交）」。微湖大通过 HTTPS 向学校统一认证申请教务的一次性票据。独立 Edge 会话先访问教务主页，再访问不带票据的登录入口，最后把一次性票据交给学校登记的 HTTP 回调。HTTP 回调和后续教务会话使用明文传输。验收会显示实际到达的阶段。教务回调返回 500 时，客户端结束本次尝试并显示错误。再次验证会申请新的票据。

需要实测一次提交时，在微湖大添加目标教学班、设置选课开放时间，再点「确认单次联机验收」。客户端在后台打开教务页面，自动进入能唯一确认的开放轮次，并用学校查询定位首个教学班。开放前约 25 秒开始准备，最晚到开放后 30 秒停止定位。后台只处理已授权的第一门及学校对应的确认弹窗，仅发起一次选课请求。客户端区分未发出请求、已尝试发送但无回执、收到回执，学校返回学分超限时显示实际数值。后台教务页面不弹窗。

GitHub 预发行的联机包需要完整解压后再打开 EXE。同目录的 `node_modules` 包含 Playwright。联机功能需要 Microsoft Edge 和安装到 Windows 默认目录的 Node.js 24。预览使用独立的 Edge 会话。

```powershell
. ./scripts/build-env.ps1
$env:VITE_ENROLLMENT_PREVIEW='1'
$env:VITE_ENROLLMENT_LIVE_PREVIEW='1'
$env:WEIHUDA_ENROLLMENT_PLAYWRIGHT=(Resolve-Path node_modules/playwright).Path
npm.cmd run tauri -- build --ci --no-bundle --features enrollment-live-preview --config src-tauri/tauri.netflow-preview.conf.json -- --locked
```

打包分发时，将 `WEIHUDA_ENROLLMENT_PLAYWRIGHT` 留空。用下方脚本将 EXE 和锁定版本的 Playwright 打进同一 ZIP。

```powershell
./enrollment-preview/package-r101.ps1 -ExePath src-tauri/target/release/weihuda-desktop.exe
```
