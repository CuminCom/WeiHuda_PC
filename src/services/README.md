# 学业查询 / 校园生活接线

入口是 `Services.tsx` 命名导出的 `Services({page,call})`；`page` 为 `academic | life`。切换账号或退出时父组件须卸载或更换 `key`；主界面的工作区已按会话版本挂载。页面在进入且条件齐全时自动调用一次 `call`，也支持手动刷新，成绩、体测、账单及筛选均在内存中；不写存储，不输出上游响应或错误日志。仅在独立测试入口中构造测试返回值，生产入口不导入测试。

## 与 Rust 查询层的只读约定

`call(op,args)` 成功值是锁定的 `hnu_query` 原始序列化结果，不带 `data` 包装；失败须 reject。与 `src-tauri/src/queries.rs` 对照如下：

| op | args | 结果 / 边界 |
|---|---|---|
| `grades` / `exams` | `{xn,xq}` | 成绩数组 / 考试安排数组；`xn` 为学年起始年 |
| `grade_detail` | `{jx0404id}` | 成绩分项数组；没有明细标识不发起查询 |
| `rank` | `{selection,range,data_source,display}` | `selection` 为 `[[xn,xq],…]`，`[]` 为全部；`Major/Minor`、`Total/Execution`、`Max/Initial`；`all/must/core` 可能为空 |
| `credential_rank` | `{}` | 凭证的扁平排名字段；不计算学校未提供的分数/名次 |
| `empty_classrooms` | `{xn,xq,building_id,week,day,time}` | `building_id` 来自锁定楼栋表；1=周一，`time` 是 1–5 的大节次，非小节次 |
| `lab_schedule` / `lab_semesters` / `lab_virtual_grades` | `{}` | 本版独立认证受限；分别预留安排、学期、虚拟实验结果视图 |
| `lab_courses` / `lab_grades` | `{semester_id}` / `{semester_id,course_id}` | 标识只从上一步结果取；本版同样受限，不索取口令 |
| `gym_grade` / `gym_appointments` | `{xn,allow_http?}` / `{allow_http?}` | 体测报告含视力与分项。预约记录返回学校「我的预约」列表 `{transport,items}` |
| `gym_grade_compatible` / `gym_appointments_compatible` | `{xn}` / `{}` | 使用设置中的 HTTP 许可，优先通过 HTTPS 读取相同报告或列表 |
| `card_balance` / `card_history` | `{}` / `{year,month,history_type,source?}` | 金额单位元，消费/充值为 `Consumption/Recharge`；流水合计与明细分开 |
| `electricity` / `electricity_compatible` | `{}` | 本人宿舍电量。前者走 HTTPS 并返回带单位的字符串。后者依照统一许可优先 HTTPS，失败时尝试 HTTP，返回 `{value, transport}`。 |
| `net_usage` / `net_orders` | `{}` / `{year}` | 本月套餐 / 所选年份的账单。账单总量和上下行原始单位为 B，超额流量原始单位为 G，界面按 1024 进位换算。 |
| `net_month_detail` / `net_day_detail` | `{year,month}` / `{year,month,day}` | 汇总原始合计/上传为 B，下载与按应用明细为 KB；前端先将汇总 B 转为 KB，再统一格式化。 |
| `net_overdue` / `net_lock` | `{}` | 欠费金额 / 锁定枚举 |
| `email_portal_unread` | `{}` | 学校个人门户报告的未读数量，`null` 表示门户未提供数量 |

体测标准页为带教育部原文和指标来源的静态公开资料，限 2014 年修订版大学组；不推定为学校当年政策，也不需要发送个人信息。实验受限、宿舍无登记、服务会话失效、校网不可达与学校无记录均分别呈现。学校实账和实机 CAS 不在这些测试的覆盖范围。

## 从项目根目录运行检查

```powershell
node node_modules/typescript/bin/tsc --noEmit
node --test src/services/services.test.mjs
node src/services/services.browser.mjs
```

建议 Node 24+。浏览器测试复用已有的项目开发依赖和 Windows Edge，在内存中挂载页面；不启动服务器、访问校园系统或写截图。测试覆盖键盘详情和焦点恢复、筛选、上下级查询、表单参数、空账单与零值、错误重试、过时的异步结果、会话重挂载，以及不同视口和 CSS 缩放下的页面宽度（不替代 Windows DPI 实机验收）。

查询表单按打开时的北京时间日期读取个人门户校历。课程成绩、考试安排、空教室预填学年和学期。秋季和寒假为第一学期，春季为第二学期，暑假为第三学期。体测成绩只预填学年起始年，例如 2026–2027 学年预填 2026。条件齐全时自动查询。校历不可用时可手动填写，手动提交的条件在本次登录内保留。

0.1.4：`card_history` 默认为 `source: "iportal"`。仅从同一会话获取本人账户，逐页读取完整自然月后分类、合计（元）；消费含拍卡、扫码、代扣，充值仅含充值。挂失、换卡等只计入分页原始行数，不计入金额。选择 `source: "pt"` 明确请求旧门户；两种来源互不自动切换。失败时版本/操作与脱敏错误码同时显示。未知邮箱数量仍为 null，可直接到学校邮箱核对。
0.1.5：net_portal_usage 和 email_portal_unread 无参数，默认进入校园网/校园邮箱时分别查询本人的 net.used 和 mail.unread。前者为带原始单位的数值字符串对象 {value,unit} 或 null；后者为非负整数或 null。两者不建立独立流量平台/邮箱会话、不获取其他门户数据项。

已完成的同条件结果保留在会话内存。刷新失败时保留上次成功结果和时间。

### 校园网与宿舍电量 HTTP 查询（r9 预览）

「已用流量（门户）」继续从个人门户经 HTTPS 读取。「本月套餐」、按月和按日用量、网络账单、网络欠费与锁定状态使用学校旧流量平台。在设置开启「允许通过 HTTP 查询」后，仅在进入对应查询页面时按需发起请求；宿舍水电页面才查询宿舍电量。按月、按日和账单仍默认使用北京时间的当天、当月与当年。查询结果保留在会话内存中，同条件请求继续复用缓存和在途请求。

- `net_http_enable({confirmed:true})` 开启本次登录的许可，`net_http_disable({})` 撤销许可、取消在途查询并清除流量平台 Cookie。与登录绑定的原生许可保存在内存，设置偏好按账号保存在本机。登录成功后按该账号已保存的设置授予许可。
- Rust 客户端沿学校授权跳转，复用主程序 CAS 会话。CAS 通信使用 HTTPS，旧流量平台使用 HTTP。各域名 Cookie 分开保管。客户端校验跳转目标和参数，限制响应大小及用时。学校要求额外交互时显示诊断。
- 按月和按日传入有效日期。账单默认查北京时间的当前自然年，可选择往年。逐页核对所选年份、页数和记录总数，再展示该年份的账单。结果按原始字段区分真实零值、未返回金额和未知锁定状态。
- `node --test src/services/campus-network.test.mjs` 和 `npm.cmd run test:e2e` 验证默认关闭、按页面懒查询、切换关闭、迟到响应丢弃、账户隔离及视口布局。Rust 单测覆盖许可撤销、请求取消和宿舍 HTTPS 优先逻辑，使用合成响应。真实数据仍需用户现场核对。
- 免安装预览用 `npm.cmd run tauri -- build --no-bundle --config src-tauri/tauri.netflow-preview.conf.json` 构建，复用预览版应用数据目录。

### 体测得分构成

大学组七项指标权重与体测标准页共用定义。色段长度按学校返回的单项基础分乘权重计算，学校返回的附加分单独计入对应项目。悬停色段或聚焦图例可查权重及加权得分；缺失值保留未知状态。学校报告的总分保持原值。
