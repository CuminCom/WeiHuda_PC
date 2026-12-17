# 插件分发仓库

插件目录和可安装包托管在公开仓库 [CuminCom/WeiHuda_PC_Plugins](https://github.com/CuminCom/WeiHuda_PC_Plugins)。独立仓库可避免插件发布更新桌面应用依赖的 GitHub 最新 Release。

## 固定目录与信任边界

客户端目录地址固定为：

`https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/latest/download/plugin-catalog.json`

目录整体使用 Ed25519 签名，客户端以应用内固定公钥验证目录、每个插件清单和 Wasm 摘要。目录条目只能指向该仓库的 GitHub Release 下载地址。下载使用 HTTPS、有限重定向和响应大小限制；包摘要与目录不符、签名无效或权限未声明时拒绝安装。

桌面应用自动更新继续使用 `CuminCom/WeiHuda_PC` 的 Release；插件仓库不会取代应用更新清单。

## 首个插件包

- 插件：`hnu-course-evaluation`（期终教学评价）。
- 源码位于本项目 `plugins/evaluation/`。
- 本地构建和签名入口为 `scripts/plugin-package.ps1`。
- 包格式由 `src-tauri/src/plugin_store.rs` 定义：固定魔数、清单长度、签名清单 JSON 和 Wasm 模块。
- 发布包仅含插件程序与非个人元数据。不得包含 `artifacts/evaluation-sample/`、账号信息、网络捕获、Cookie、票据、诊断文件或签名密钥。

签名私钥只能在维护者自己的 Windows 账户下 DPAPI 解密后用于本地进程签名，不得上传到插件仓库或分享给插件作者。目录和包发布前须完成固定公钥匹配、签名验收、安装测试和回滚检查。在目录 Release 公开之前，客户端应显示目录未发布；GitHub 草稿不会成为在线目录。

## 发布顺序

1. 在 Windows 维护者环境编译 Wasm，检查签名器从 DPAPI 读取的密钥能推导出客户端固定公钥。
2. 签发 `.whpkg`，生成包含发布地址、包 SHA-256、展示元数据和有效期的目录，并对目录签名。
3. 先在本仓库建立不可变 Release，上传插件包和目录；再用本地桌面客户端确认目录可读、签名与摘要有效、插件可安装和运行。
4. 版本回退或撤销时发布新的、仍由固定密钥签名的目录版本，并保留此前包供用户恢复。

目录或插件签发失败时，不得上传未签名文件或替换客户端信任公钥来绕过校验。
