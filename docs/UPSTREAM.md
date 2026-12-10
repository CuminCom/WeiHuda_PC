# 第三方来源与分发
微湖大是独立的非官方 Windows 客户端，采用 AGPL-3.0-only。课表、成绩和余额来自用户本人账号的学校系统，不由本项目发布。

- 校园查询：易千工作室 `qnxg/hnu_query` 5.2.2，提交 `7892da98ff37d57d941e0f47ad3ea0c97e6873b0`，AGPL-3.0-only（含内部宏），https://github.com/qnxg/hnu_query 。附带的 `scripts/hnu-query-desktop.patch` 修改传输、认证与构建：仅访问学校域名的 HTTPS 且校验证书，不降低到 HTTP；保留学校注册的 CAS service 标识；验证码挑战不再持有密码；不会把 dotenv 注入编译环境；暂时的服务端故障不自动注销。系统仅支持 HTTP 或证书有问题时，查询可能不可用。
- 功能参考：易千工作室的 `weihuda-hana`、`weihuda_weapp_next`；窗口、界面、图标为本项目实现，不使用小程序的商标、UI 资源或运营账号服务。
- 客户端：Tauri（MIT/Apache-2.0）、React 与 React DOM（MIT）。依赖版本锁定在 package-lock.json 与 src-tauri/Cargo.lock。第三方许可保留在相应源码及依赖包中。
- 安装包内 source/WeiHuda_PC-source.zip 提供本项目源码、可编译的上游代码、许可证及构建脚本。原始测试夹具可从上游固定提交获取。版本仓库：https://github.com/CuminCom/WeiHuda_PC 。从随附源码开始构建无需访问此仓库。

0.1.2 另有顺序应用的 scripts/hnu-query-life.patch；源码归档包含运行实现和新合成用例，排除原始响应及含样例标识的上游测试模块。

0.1.3 的 scripts/hnu-query-field.patch 仅改变校园网两阶段调用接口、宿舍电量请求构造和客户端连接等待时限。

0.1.4：scripts/hnu-query-statement.patch 保留 iPortal 流水页面过滤卡务操作前的记录数，用来核对完整性，不更改学校请求、授权或 TLS。

0.1.5：scripts/hnu-query-summary.patch 增加学校个人门户单项摘要适配。只读取当前会话目标项；没有接口接受前端指定的学号、数据标识或 URL。

0.1.6 的 scripts/hnu-query-electric-once.patch 仅增加按次同意、固定学校端点的无认证 HTTP 电量读取；共享 HTTPS 认证层不降级。本项目未使用小程序后端或工作室密钥。

教务补丁 `scripts/hnu-query-hdjw-access.patch` 在现有补丁之后应用。它更新教务登录过程中轮换的会话 Cookie，处理教务站内相对跳转，并识别学校 WebVPN 网关返回的验证跳转。教务登录与数据读取均通过 HTTPS，网关错误只记录固定诊断码。

体测补丁 `scripts/hnu-query-gym-ticket.patch` 将已有 CAS 体测授权步骤提供给桌面客户端，并识别带会话路径参数的统一认证登录页。体测成绩和「我的预约」列表共用原生登录流程，优先使用 HTTPS。用户可通过设置授权或单次确认后经 HTTP 查询固定端点。CAS Cookie 仅在 HTTPS 统一认证流程使用，数据请求使用独立的体测会话。
