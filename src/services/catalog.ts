// The left-hand keys identify views, not Tauri commands. Keep wire names at this boundary.
export type Page = 'academic' | 'life';
export type Args = Record<string, unknown>;
export type Call = (op: string, args?: Args) => Promise<unknown>;
export type FormKind = 'term' | 'rank' | 'rooms' | 'year' | 'card' | 'month' | 'day' | 'billYear' | 'none';
function service(title: string, source: string, description: string, columns: string, form: FormKind = 'none') {
  return { title, source, description, columns: columns.split(' '), form };
}
const edu = '本科教务系统', lab = '大学物理实验系统', gym = '体育教学系统', card = '校园门户 · 一卡通', net = '校园网流量平台 · HTTP';
export const catalog = {
  grades: service('课程成绩', edu, '按学期查看成绩。学校提供成绩明细时，可进一步查看各项分数和占比。', 'course_name score credit gpa grade_tag', 'term'),
  grade_detail: service('成绩构成', edu, '该课程的分项成绩及占比。', 'name score percentage'),
  rank: service('教务排名', edu, '按所选学期和成绩口径查询；仅展示教务系统返回的排名。', 'scope gpa gpa_rank weighted weighted_rank arithmetic arithmetic_rank', 'rank'),
  credential_rank: service('凭证排名', '可信电子凭证系统', '读取本科主修中文成绩单中的排名。凭证没有列出的名次不作推算。', 'scope gpa gpa_rank weighted weighted_rank arithmetic arithmetic_rank'),
  exams: service('考试安排', edu, '按学期查看考试日期、时段、考场与座位。未公布的安排保留为空。', 'course_name date time classroom seat', 'term'),
  empty_classrooms: service('空教室', edu, '选择教学楼和大节次，查询所选时段均空闲的教室；不提交借用申请。', 'room_name room_type seat_count exam_seat_count', 'rooms'),
  lab_schedule: service('实验安排', lab, '查看实验项目、上课地点、指导教师及座位。', 'name date_time place teacher seat'),
  lab_semesters: service('实验成绩', lab, '先查询实验学期，再选择课程查看各次实验的出勤、成绩及构成。', 'xn xq'),
  lab_courses: service('实验课程', lab, '选择一门实验课查看成绩。', 'name score'),
  lab_grades: service('分项实验成绩', lab, '在记录详情中查看各成绩组成。', 'lab_name score attendance'),
  lab_virtual_grades: service('虚拟实验', lab, '查询虚拟实验的项目和得分。', 'lab_name score'),
  gym_grade: service('体测成绩', gym, '按测试学年查询总评与单项成绩；视力明细可在详情中查看。', 'item grade score rank', 'year'),
  gym_appointments: service('体测预约记录', gym, '只读查询系统中的预约与状态，不提供预约或取消操作。', 'name date time test_type status'),
  card_balance: service('校园卡余额', card, '查看学校系统返回的校园卡余额。', 'balance id'),
  card_history: service('校园卡流水', card, '按月份、消费或充值类型查询，金额保留学校返回的正负号。', 'date_time name amount now_balance location', 'card'),
  electricity: service('宿舍剩余电量', '宿舍电费查询系统', '按当前账号宿舍查询，保留上游单位（度或元）。本接口不提供水量或水费。', 'value'),
  net_portal_usage: service('已用流量（门户）', '学校个人门户 · iPortal', '使用微湖大当前的学校账号，直接读取个人门户报告的已用流量。无需打开浏览器。', 'total_usage'),
  net_usage: service('本月套餐', net, '查看本月累计流量、上传下载及套餐使用情况。', 'total_usage upload_usage download_usage'),
  net_month_detail: service('按月用量', net, '按应用查看月份内的流量明细。', 'app total download upload percentage', 'month'),
  net_day_detail: service('按日用量', net, '按应用查看指定日期的流量明细。', 'app total download upload percentage', 'day'),
  net_orders: service('网络账单', net, '按年份查看学校提供的流量和应缴金额。', 'time should_pay total_usage_bytes over_usage download_usage upload_usage', 'billYear'),
  net_overdue: service('网络欠费', net, '查询校园网欠费金额，不进行支付。', 'value'),
  net_lock: service('网络锁定状态', net, '只读查看网络账户是否锁定，不执行解锁。', 'value'),
  email_portal_unread: service('未读邮件数（门户）', '学校个人门户 · iPortal', '直接读取个人门户的未读邮件数，不读取邮件地址或正文。', 'value'),
} as const;
export type Op = keyof typeof catalog;
export type View = Op | 'standards';
export function isGymQuery(op: string): op is 'gym_grade' | 'gym_appointments' {
  return op === 'gym_grade' || op === 'gym_appointments';
}
export const groups: Record<Page, {name:string; views: View[]}[]> = {
  academic: [
    {name:'成绩与排名', views:['grades','rank','credential_rank']}, {name:'考试与教室', views:['exams','empty_classrooms']},
    {name:'大物实验', views:['lab_schedule','lab_semesters','lab_virtual_grades']}, {name:'体育测试', views:['gym_grade','gym_appointments','standards']},
  ],
  life: [
    {name:'校园卡', views:['card_balance','card_history']}, {name:'宿舍水电', views:['electricity']},
    {name:'校园网', views:['net_portal_usage','net_month_detail','net_day_detail','net_orders','net_overdue','net_lock']}, {name:'校园邮箱', views:['email_portal_unread']},
  ],
};
export function viewTitle(view: View) {return view === 'standards' ? '体测标准' : catalog[view].title;}
export function query(call: Call, op: Op, args: Args) { return call(op, args); }
