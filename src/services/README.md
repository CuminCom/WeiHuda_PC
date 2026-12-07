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
| `gym_grade` / `gym_appointments` | `{xn}` / `{}` | 体测报告含视力与分项；预约只读，无提交/取消 |
| `card_balance` / `card_history` | `{}` / `{year,month,history_type,source?}` | 金额单位元，消费/充值为 `Consumption/Recharge`；流水合计与明细分开 |
| `electricity` | `{}` | 使用当前账号宿舍；原样显示带单位字符串，无水量接口 |
| `net_usage` / `net_orders` | `{}` | 本月套餐 / 各月账单；明细 KB、账单上传下载 B、套餐 GB 不混算 |
| `net_month_detail` / `net_day_detail` | `{year,month}` / `{year,month,day}` | 总计与按应用明细 |
| `net_overdue` / `net_lock` / `email_unread` | `{}` | 欠费金额 / 锁定枚举 / 未读数；`null` 邮件数不能解释为 0 |

体测标准页为带教育部原文和指标来源的静态公开资料，限 2014 年修订版大学组；不推定为学校当年政策，也不需要发送个人信息。实验受限、宿舍无登记、服务会话失效、校网不可达与学校无记录均分别呈现。学校实账和实机 CAS 不在这些测试的覆盖范围。

## 从项目根目录运行检查

```powershell
node node_modules/typescript/bin/tsc --noEmit
node --test src/services/services.test.mjs
node src/services/services.browser.mjs
```

建议 Node 24+。浏览器测试复用已有的项目开发依赖和 Windows Edge，在内存中挂载页面；不启动服务器、访问校园系统或写截图。测试覆盖键盘详情和焦点恢复、筛选、上下级查询、表单参数、空账单与零值、错误重试、过时的异步结果、会话重挂载，以及不同视口和 CSS 缩放下的页面宽度（不替代 Windows DPI 实机验收）。

学期预填（0.1.1）：课程成绩、考试安排、空教室读取打开表单时的北京时间日期，使用个人门户返回的学年和学期。秋季/寒假为第一学期，春季为第二学期，暑假为第三学期。只填写筛选条件，不自动查询。校历不可用时可手选，已手选字段不会被迟到的结果覆盖。

0.1.4：`card_history` 默认为 `source: "iportal"`。仅从同一会话获取本人账户，逐页读取完整自然月后分类、合计（元）；消费含拍卡、扫码、代扣，充值仅含充值。挂失、换卡等只计入分页原始行数，不计入金额。选择 `source: "pt"` 明确请求旧门户；两种来源互不自动切换。失败时版本/操作与脱敏错误码同时显示。未知邮箱数量仍为 null，可直接到学校邮箱核对。
0.1.5：net_portal_usage 和 email_portal_unread 无参数，默认进入校园网/校园邮箱时分别查询本人的 net.used 和 mail.unread。前者为带原始单位的数值字符串对象 {value,unit} 或 null；后者为非负整数或 null。两者不建立独立流量平台/邮箱会话、不获取其他门户数据项。

0.1.6：已完成的同条件结果限于会话内存；自动、手动刷新失败均标旧。明确授权的 electricity_http_once({confirmed:true}) 与常规 electricity 完全独立。HTTP 兼容不能自动调用。