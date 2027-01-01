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
  grades: service('课程成绩', edu, '有明细的课程可查看成绩构成。', 'course_name score credit gpa grade_tag', 'term'),
  grade_detail: service('成绩构成', edu, '', 'name score percentage'),
  rank: service('教务排名', edu, '', 'scope gpa gpa_rank weighted weighted_rank arithmetic arithmetic_rank', 'rank'),
  credential_rank: service('凭证排名', '可信电子凭证系统', '本科主修中文成绩单上的排名。', 'scope gpa gpa_rank weighted weighted_rank arithmetic arithmetic_rank'),
  exams: service('考试安排', edu, '', 'course_name date time classroom seat', 'term'),
  empty_classrooms: service('空教室', edu, '仅列出所选节次均空闲的教室。', 'room_name room_type seat_count exam_seat_count', 'rooms'),
  lab_schedule: service('实验安排', lab, '', 'name date_time place teacher seat'),
  lab_semesters: service('实验成绩', lab, '', 'xn xq'),
  lab_courses: service('实验课程', lab, '', 'name score'),
  lab_grades: service('分项实验成绩', lab, '', 'lab_name score attendance'),
  lab_virtual_grades: service('虚拟实验', lab, '', 'lab_name score'),
  gym_grade: service('体测成绩', gym, '', 'item grade score rank', 'year'),
  gym_appointments: service('体测预约记录', gym, '', 'name date time test_type status'),
  card_balance: service('校园卡余额', card, '', 'balance id'),
  card_history: service('校园卡流水', card, '', 'date_time name amount now_balance location', 'card'),
  electricity: service('宿舍剩余电量', '宿舍电费查询系统', '', 'value'),
  net_portal_usage: service('已用流量（门户）', '学校个人门户 · iPortal', '', 'total_usage'),
  net_usage: service('本月套餐', net, '', 'total_usage upload_usage download_usage'),
  net_month_detail: service('按月用量', net, '', 'app total download upload percentage', 'month'),
  net_day_detail: service('按日用量', net, '', 'app total download upload percentage', 'day'),
  net_orders: service('网络账单', net, '', 'time should_pay total_usage_bytes over_usage download_usage upload_usage', 'billYear'),
  net_overdue: service('网络欠费', net, '', 'value'),
  net_lock: service('网络锁定状态', net, '', 'value'),
  email_portal_unread: service('未读邮件数（门户）', '学校个人门户 · iPortal', '', 'value'),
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
    {name:'校园卡', views:['card_balance','card_history']}, {name:'宿舍电量', views:['electricity']},
    {name:'校园网', views:['net_portal_usage','net_month_detail','net_day_detail','net_orders','net_overdue','net_lock']}, {name:'校园邮箱', views:['email_portal_unread']},
  ],
};
export function viewTitle(view: View) {return view === 'standards' ? '体测标准' : catalog[view].title;}
export function query(call: Call, op: Op, args: Args) { return call(op, args); }
