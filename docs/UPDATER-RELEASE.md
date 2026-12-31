# Windows x64 自动更新发布

使用 Windows x64 MSVC 构建环境，按 README 准备依赖和上游源码。发布新版本前，在项目根目录同步更新 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock` 的版本。更新渠道使用 `v<VERSION>` 标签。

## 签名密钥

已安装的客户端信任打包时嵌入的 Tauri 更新公钥。后续正式包沿用同一对密钥。本机 `v1.0.0` 和 `v1.0.1` 的签名安装包已用这把公钥验签。更换密钥前须确认迁移方案。原私钥无法恢复时，信任旧公钥的客户端需要手动覆盖安装带新公钥的版本。

本机密钥保存在 `%LOCALAPPDATA%\WeiHuda-PC-ReleaseSigning\`，由创建密钥的 Windows 用户加载。找不到原密钥、解密失败或公钥不匹配时，先恢复已有密钥。生成测试密钥应使用独立配置。

| 文件 | 用途 |
| --- | --- |
| `tauri-updater.pub` | Tauri 更新公钥，打包时注入 `TAURI_UPDATER_PUBLIC_KEY` |
| `tauri-updater.dpapi` | 当前 Windows 用户加密的私钥。打包时解密到进程环境变量 `TAURI_SIGNING_PRIVATE_KEY` |

本机私钥由 Windows DPAPI 保护。复制这个密文文件到另一台电脑或另一个账户之前，应确认能恢复私钥。换机前由发布负责人安排可恢复的独立备份。私钥内容留在本机打包进程，禁止写入源码、日志、聊天和发布附件。Tauri 更新签名与 Windows Authenticode 分别配置。

## 构建签名安装包

在本机项目根目录的新 PowerShell 7 会话中执行下面的代码。沙箱限制访问 `%LOCALAPPDATA%` 时，按本机权限约定申请一次沙箱外打包。文件缺失或解密失败时，先核对运行账号和已有密钥存放位置。

```powershell
$ErrorActionPreference = 'Stop'
$signingDir = Join-Path $env:LOCALAPPDATA 'WeiHuda-PC-ReleaseSigning'
$privatePath = Join-Path $signingDir 'tauri-updater.dpapi'
$publicPath = Join-Path $signingDir 'tauri-updater.pub'
$protectedKey = ConvertTo-SecureString -String ([IO.File]::ReadAllText($privatePath).Trim())
try {
    $env:TAURI_UPDATER_PUBLIC_KEY = [IO.File]::ReadAllText($publicPath).Trim()
    $env:TAURI_SIGNING_PRIVATE_KEY = [System.Net.NetworkCredential]::new('', $protectedKey).Password
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
    . ./scripts/build-env.ps1
    if (Test-Path -LiteralPath '.tools/nsis/nsis-3.13/makensis.exe') {
        $env:NSIS_PATH = (Resolve-Path -LiteralPath '.tools/nsis/nsis-3.13').Path
        $env:PATH = (Join-Path $env:NSIS_PATH 'Bin') + ';' + $env:PATH
    }
    npm.cmd run installer:release
    if ($LASTEXITCODE -ne 0) { throw '签名安装包构建失败。' }
} finally {
    [Environment]::SetEnvironmentVariable('TAURI_SIGNING_PRIVATE_KEY', $null, 'Process')
    [Environment]::SetEnvironmentVariable('TAURI_SIGNING_PRIVATE_KEY_PASSWORD', $null, 'Process')
    $protectedKey.Dispose()
}
```

官方 1.0.4 构建由 `scripts/installer-release.mjs` 显式启用 `plugin-evaluation-submit`；该功能只开放普通评教最终提交的受限宿主路径，并保留逐任务 Windows 原生确认、逐课规则重检与状态回读。其他构建环境从发布密钥保管处提供同一对公私钥。若 Tauri 私钥另有密码，通过当前进程的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 提供。现有脚本临时注入公钥并开启 `createUpdaterArtifacts`，使用 `org.weihuda.desktop` 和 `currentUser` NSIS 构建，验证 EXE 字节、签名和签名内的版本。`npm.cmd run installer` 与免安装预览适用于本地构建和版面验收。

## GitHub Release 附件

`release/v<VERSION>/` 包含以下五件附件。脚本在目录已存在时停止。若中断留下 `release/.installer-release-staging/`，先确认构建已退出，再移动该目录后重试。构建会复用 `docs/corresponding-source.zip`，请在同一工作区顺序执行安装包构建。

| 附件 | 用途 |
| --- | --- |
| `WeiHuda_PC_<VERSION>_x64-setup.exe` | 手动安装与自动更新共用的安装包 |
| `WeiHuda_PC_<VERSION>_x64-setup.exe.sig` | Tauri 更新签名 |
| `latest.json` | `windows-x86_64` 更新清单，绑定版本和正式标签下的安装包 |
| `WeiHuda_PC_<VERSION>-source.zip` | 安装包对应的源代码快照 |
| `SHA256SUMS-<VERSION>.txt` | 其余四件附件的 SHA-256 |

发版前核对 GitHub 的当前稳定版、目标 `v<VERSION>` 标签和本地源码快照。可用 `scripts/installer-release.mjs` 的 `verifyUpdaterSignature` 和当前公钥核对上一版安装包。用户确认上传后，以 `docs/RELEASE-<VERSION>.md` 为正文，将五件附件上传到同一份 GitHub Release 草稿。保持附件原名，使标签、`latest.json` 的 `version` 和清单内安装包地址一致。核对附件后发布并设为最新，再确认 `releases/latest/download/latest.json` 可公开读取，解析到同批签名安装包。

从 v1.0.8 起，构建机使用 Node.js 官方 v24.18.0 Windows x64 发行版的 `node.exe` 和同版本的 `LICENSE`。默认校验当前进程的 `node.exe`，也可用 `WEIHUDA_ENROLLMENT_NODE_EXE` 指定。通过 `WEIHUDA_ENROLLMENT_NODE_LICENSE` 指定许可证文件，先按锁文件安装前端依赖。签名安装包随附这些文件和锁定版本的 Playwright。选课后台使用 Windows 上已有的 Microsoft Edge。

发现新版后只显示「前往 GitHub 下载」时，先核对客户端是否为正式签名安装版，再核对最新稳定版的 `latest.json`、`windows-x86_64` 条目和安装包地址。检查和安装逻辑在 `src-tauri/src/updates.rs`，界面在 `src/ui/Updates.tsx`。

更新器和 GitHub API 请求启用了 Reqwest/Tauri 的 `system-proxy` 特性，会按 Windows 系统代理配置访问 GitHub。浏览器扩展代理、仅作用于浏览器的代理配置和部分 TUN/分流规则不一定会被原生请求复用；验收时应在目标代理环境下确认「检查更新」能读到清单，并确认「下载并安装」能完成签名校验和覆盖安装。GitHub 页面仍保留为网络兼容性兜底，不应把它当作正常更新路径。

## 覆盖安装与应用内更新验收

1. 从 `v0.1.8` 等旧版升级时，退出旧程序并运行首个启用更新的 Windows 签名安装包。如果安装器检测到旧版，选择「请勿卸载」，沿用原安装目录。用原快捷方式启动，确认版本、本机偏好和自定义日程，必要时由用户用自己的账号核对常用查询。
2. 先打开已安装的较低版本签名客户端（例如 `v1.0.0` 候选版），在同一更新渠道提供更高的签名版本（例如 `v1.0.1`）。验证后台提示、下载进度、覆盖安装和自动启动新版。分别核对新版本、原安装目录、本机记录和「前往 GitHub 下载」入口。免安装预览可测版本检查和跳转；覆盖安装使用正式签名安装包。
3. 记录实测到了哪一步。本机目前验证了两个候选包的签名和离线界面流程。公开渠道下载后实际覆盖安装、重启和记录保留仍需用两个版本实测。

可运行 `node --test scripts/installer-release.test.mjs` 验证发布逻辑。该测试使用一次性密钥验证模拟安装包。
