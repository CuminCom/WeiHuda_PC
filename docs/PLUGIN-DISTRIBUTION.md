# 插件分发仓库

插件目录和可安装包托管在公开仓库 [CuminCom/WeiHuda_PC_Plugins](https://github.com/CuminCom/WeiHuda_PC_Plugins)。独立仓库可避免插件发布更新桌面应用依赖的 GitHub 最新 Release。

## 固定目录与信任边界

客户端目录地址固定为：

`https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/latest/download/plugin-catalog.json`

目录整体使用 Ed25519 签名，客户端以应用内固定公钥验证目录、每个插件清单和 Wasm 摘要。目录条目只能指向该仓库的 GitHub Release 下载地址。下载使用 HTTPS、有限重定向和响应大小限制；包摘要与目录不符、签名无效或权限未声明时拒绝安装。

桌面应用自动更新继续使用 `CuminCom/WeiHuda_PC` 的 Release；插件仓库不会取代应用更新清单。

## 首个插件包

- 插件：`hnu-course-evaluation`（期终教学评价）。
- 源码位于插件仓库 `evaluation/`。
- 本地构建和签名入口为 `scripts/plugin-package.ps1`。
- 包格式由 `src-tauri/src/plugin_store.rs` 定义：固定魔数、清单长度、签名清单 JSON 和 Wasm 模块。
- 发布包仅含插件程序与非个人元数据。不得包含 `artifacts/evaluation-sample/`、账号信息、网络捕获、Cookie、票据、诊断文件或签名密钥。

签名私钥只能在维护者自己的 Windows 账户下 DPAPI 解密后用于本地进程签名，不得上传到插件仓库或分享给插件作者。目录和包发布前须完成固定公钥匹配、签名验收、安装测试和回滚检查。在目录 Release 公开之前，客户端应显示目录未发布；GitHub 草稿不会成为在线目录。

## 发布顺序

1. 在 Windows 维护者环境从同级插件仓库的 `evaluation/` crate 编译 Wasm（默认；也可通过 `-PluginSource <crate-path>` 指定路径），检查签名器从 DPAPI 读取的密钥能推导出客户端固定公钥。
2. 签发 `.whpkg`，生成包含发布地址、包 SHA-256、展示元数据和有效期的目录，并对目录签名。
3. 先在插件仓库建立不可变 Release，上传插件包和目录；再用本地桌面客户端确认目录可读、签名与摘要有效、插件可安装和运行。
4. 版本回退或撤销时发布新的、仍由固定密钥签名的目录版本，并保留此前包供用户恢复。

目录或插件签发失败时，不得上传未签名文件或替换客户端信任公钥来绕过校验。

## Windows 只读预览（无需公开目录）

`build-evaluation-preview.ps1` 用于生成单 EXE 预览。传入已签发、未过期的目录和期终评教包所在目录，或者使用对应源码包里附带的 `src-tauri/plugin-offline-preview/` 文件：

```powershell
./scripts/build-evaluation-preview.ps1 -Revision 42 -SignedAssetsDirectory ./release/plugin-packages/r37
```

该构建通过插件中心安装内置包，不访问 GitHub 插件目录，也不接受任意本地导入。安装校验目录签名、包摘要、清单签名和模块摘要。只读开关由编译期功能决定：原生宿主不授予任何评教写入权限，写入适配器也会拒绝暂存和任务提交。预览使用独立的应用标识、插件数据和 Windows 凭据项，不覆盖正式版。联网登录学校是查看真实课程的必要条件；练习评分不会发送到学校。

## 插件查询快照与卸载

插件成功查询结果按插件 ID、当前账号、完整操作名称和参数区分，保存在插件存储根目录 `snapshots/<plugin_id>`，并使用 Windows DPAPI 加密。目前评教插件持久化 `listTasks` 与 `getTaskDetails` 结果。插件更新时保留其快照；卸载插件时删除对应快照。评教临时 Cookie Jar 仍仅在单次服务实例内存中使用，不落盘、不暴露给 Wasm，也不会发送到 CAS 或其他域。

## 评教读取认证与会话隔离

读取评教数据时，Rust 宿主先对固定 HTTPS `/pjxt/` 页面执行一次会话初始化，再按 CAS service ticket 流程调用固定的票据验证 API。初始化只接受预期 HTTPS 地址、HTTP 200 和 HTML 响应；不要求首页下发 Cookie，已有的合规 Cookie 仍由隔离的会话存储保留；不跟随重定向，不自动重试。临时 Cookie Jar 按单次 `EvaluationService` 实例创建，只接受限定名称、HDJW 精确域名和评教路径的 Cookie，仅对 HTTPS HDJW 请求生效；不落盘、不暴露给 Wasm，也不会发送到 CAS 或其他域。账号切换/查询操作结束后，该临时会话随实例释放。

登录认证使用合成用例验证。预览版构建本身不代表学校账号认证已实测成功；真实读取由用户在自己的桌面客户端核对。认证异常时停止读取流程，不将 HTML 拒绝页当作成功数据。

## 普通评教最终提交流程

学校页面有不同的最终提交路径，不能将暂存成功等同于完成评价，也不能把课程列表直接传给任务级提交接口：

- **普通评教（任务状态 `ismydtz="0"`）：**页面的「确认」进入单课 `saveJdp(1)`，仍使用单课保存接口，但课程及指标行使用数字 `issubmit: 0`，任务对象使用正式提交的 `issave: "0"`。不是调用 `saveJdpjg`。需要复核所有必选评分、特殊选项限制、低分说明、时长与文本检查；未支持的规则应在发出写请求前拒绝。成功后独立读取对应课程，确认确实变为已提交。
- **满意度等特殊任务（`ismydtz="1"`）：**应依据 `fdpjfs` 区分模式；其中任务级 `saveJdpjg` 的页面流程使用 `findPjDxqk` 返回的独立清单，并可能校验满意度区间或排名。不能用初始列表或普通评教逻辑代替。

正式安装包通过 `plugin-evaluation-submit` 启用普通评教最终提交，仅支持任务状态 `ismydtz="0"`；特殊满意度等任务在预检阶段拒绝，不发送写请求。用户必须显式授予插件写权限，并在每次任务提交时通过 Windows 原生确认，才会执行逐课的普通评教 `saveJdp` 流程。`plugin-evaluation-submit-preview` 继续用于独立身份的本地预览，暂存测试版仍禁止最终提交；只读预览禁止所有学校写入。`submitEvaluationTask` 是宿主能力名称。

最终提交前按已确认的暂存批次核对任务模式、学校规则和暂存回读，显示不可撤销的 Windows 最终确认；每门提交后必须回读确切课程的已提交状态。遇到不支持规则在写入前停止，结果不明确禁止自动重发；此前已完成的课程不能回滚。诊断以 `eval_submit_task` 记录固定 `eval-submit`/`eval-submit-uncertain` 分类，不包含评价内容。最终提交还未用真实账号验证。

## Windows 暂存测试预览

暂存测试可从插件页「查看或导出评教诊断日志」预览并手动保存 TXT。`eval_authorize_stage` 表示授权与确认批次；`eval_stage_course` 表示单门暂存。`eval-stage` 表示写请求尚未发送；`eval-stage-uncertain` 表示请求可能已发出、不可安全自动重试。诊断只记录固定分类、必要的 HTTP 状态码、时间与耗时，不记录评教内容、凭据或响应正文。

学校已有的单选题附带文本与选项是独立字段。暂存时保留原有文本，并在单课确认框中和选项一并展示；诊断只记录错误码，不记录该文本。

仅在维护者明确启动构建时，使用 `scripts/build-evaluation-stage-preview.ps1` 生成暂存测试版。脚本调用现有 `scripts/plugin-package.ps1`，从同级插件仓库 `evaluation/` 源码编译并签发新插件包；随后以本地已签名目录为元数据基线，更新新包对应的清单、包摘要和短期目录有效期，再调用签名器 `--catalog` 签发独立目录。签名私钥只由签名器读取，不由脚本读取、打印或复制。目录签发后，脚本先调用签名器 `--verify-catalog` 按 Rust 同一 canonical payload 和固定公钥本地验签，成功后才复制到内置目录。版本化工作目录 `release/evaluation-stage-work-rN/` 会保留供检查，其中包含新插件包、待签名目录和已签名目录；清理由维护者自行决定。

暂存版的内置目录与插件包位于 `src-tauri/plugin-evaluation-stage-preview/`，与只读预览资产隔离。源码归档只在明确选择暂存版归档时纳入这两个签名文件，其余敏感样本排除规则继续生效。暂存测试版允许经用户确认写入课程暂存，并禁止最终任务提交；其输出目录、EXE 文件名和应用 identifier 与正式版及只读预览分开。生成必须显式指定未占用的 revision，例如 `./scripts/build-evaluation-stage-preview.ps1 -Revision 48`。
