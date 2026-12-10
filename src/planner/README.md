# Planner 接线

入口：`Planner.tsx` 命名导出 `Planner`、`LocalEvent`（类型）。`account` 为空字符串表示未登录。切号时主应用须在同一次渲染替换该账号的 `localEvents`；组件不会读取或写入存储。

| `call` op | args | 成功值（不包装） |
|---|---|---|
| `get_term_info` | `{date: "YYYY-MM-DD"}`，校园日期，请按北京时间中午转换为 Unix 时间；传给上游的是 UTC naive datetime | `iportal::term::TermInfo` |
| `get_class_table` | `{xn: number, xq: 1或2}` | `hdjw::class_table::Course[]` |
| `get_class_table_extra` | 同上 | `hdjw::class_table::ExtraCourse[]` |
| `get_exam_schedule` | 同上 | `hdjw::exam_schedule::ExamSchedule[]` |
| `get_lab_schedule` | 无 | `lab::schedule::LabSchedule[]`；当前后端返回 `restricted`，界面显示需到官方平台查看 |
| `calendar_source` | `{xn: number}` | `{title,version,publisher,url,scope}`，必须对应所选学年；未核实返回错误 |

`xn` 是学年起始年；本科教务 `xq` 为秋1、春2，与门户内部的季节枚举不是同一种编号。失败请 reject，推荐 `{code,message}`，不要将失败包装成 `[]`。`TermInfo.week` 是**查询日期**的周次；门户放假状态不作教学周。学期边界以 `start_date/end_date` 为准；不按九月或二月反推周次。仅手动指定学年学期时允许按教学周查看，不据此编造具体日期。节次表来自锁定的 `vendor/hnu_query/docs/hdjw/time.md`。

周课表按小节次对齐七天的课程。左侧从第 1 节显示到所选周最后一堂教务课程结束的节次。没有已知节次时保留第 1 节。与可见节次重合的本机日程排在对应位置，其余日程和未知节次的课程列在当天网格下方。

本机事件：`{id:string,kind:"course"|"exam"|"todo",title:string,date:string,start:string,end:string,place:string,note:string}`。日期 `YYYY-MM-DD`；时间 `HH:mm`，待办可留空时间，结束时间可空。`onEvents` 接收当前账号的完整新列表；不向学校回写。

## 验证

从仓库根目录运行 `node --test src/planner/tests/*.test.mjs`（Node 24）。模型测试使用 Node 内置测试框架；组件测试使用现有 Playwright、Edge/Chromium 和内存编译产物，不启动 HTTP 服务、不访问校园网。非默认浏览器位置可设置 `PLANNER_BROWSER` 为 Chromium 可执行文件路径。测试输入仅位于 `tests/`，不会被生产入口引用。真实账号、教务调休通知和独立实验平台认证不在模拟测试验收范围内。
