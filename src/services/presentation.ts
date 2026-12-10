import {catalog, type Op} from './catalog.ts';
import {fitnessProgress, type FitnessProgressData} from './fitnessScore.ts';

export type Row = Record<string, unknown>;
export type Result = {rows: Row[]; summary?: Row; summaryOnly?: boolean; balanceSource?: string; historySource?: string; transport?: 'http' | 'https'; gymEyeUnavailable?: boolean; fitnessProgress?: FitnessProgressData; empty?: string};
export const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
export class ResultFormatError extends Error {}
function bad(): never {throw new ResultFormatError('学校返回的数据格式与此版本不符。');}
function object(v: unknown, ...keys: string[]): Row {
  return isRow(v) && keys.every(k => Object.hasOwn(v, k)) ? v : bad();
}
function list(v: unknown, ...keys: string[]): Row[] {
  if (!Array.isArray(v)) return bad();
  return v.map(item => object(item, ...keys));
}
const scopes = {all:'全部课程', must:'必修课程', core:'核心课程'};
const gymItems: Record<string,string> = {short_run:'50 米跑', bmi:'体重指数（BMI）', jump:'立定跳远', pull_and_sit:'引体向上 / 仰卧起坐', run:'耐力跑', sit_and_reach:'坐位体前屈', vc:'肺活量'};
const pick = (r: Row, keys: string[]) => Object.fromEntries(keys.filter(k => Object.hasOwn(r,k)).map(k => [k,r[k]]));
export function present(op: Op, raw: unknown): Result {
  if (op === 'rank' || op === 'credential_rank') {
    const r = object(raw, ...(op === 'rank' ? Object.keys(scopes) : ['all_gpa','must_gpa','core_gpa_rank']));
    const rows: Row[] = [];
    for (const [prefix,scope] of Object.entries(scopes)) {
      if (op === 'rank') {if (r[prefix] !== null) rows.push({scope, ...object(r[prefix], 'gpa','gpa_rank')});}
      else {
        const fields = Object.entries(r).filter(([k])=>k.startsWith(`${prefix}_`));
        rows.push({scope, ...Object.fromEntries(fields.map(([k,v])=>[k.slice(prefix.length+1),v]))});
      }
    }
    return {rows};
  }
  if (op === 'gym_grade') {
    if (raw === null) return {rows:[]};
    const r = object(raw,'score','grade','eye',...Object.keys(gymItems));
    const rows = Object.entries(gymItems).map(([k,item])=>({item,...pick(object(r[k],'rank','grade','score'),['rank','grade','score'])}));
    if (r.eye !== null) rows.push({item:'视力',...object(r.eye,'eyesight_left','eyesight_right')});
    const transport = r.transport;
    if (transport !== undefined && transport !== 'http' && transport !== 'https') return bad();
    return {summary:pick(r,['score','grade','report_status','report_desc','report_type']), rows, fitnessProgress:fitnessProgress(r),
      ...(r.eye === null ? {gymEyeUnavailable:true} : {}), ...(transport ? {transport} : {})};
  }
  if (op === 'gym_appointments') {
    const fields = ['name', 'date', 'show_date', 'time', 'test_type', 'status'];
    const response = Array.isArray(raw) ? undefined : object(raw, 'transport', 'items');
    const transport = response?.transport;
    if (response && transport !== 'http' && transport !== 'https') return bad();
    const rows = list(response ? response.items : raw, ...(response ? fields : ['name'])).map(row => {
      if (typeof row.name !== 'string' || !row.name.trim()) return bad();
      for (const key of ['date', 'show_date', 'time', 'desc']) {
        if (Object.hasOwn(row, key) && row[key] !== null && typeof row[key] !== 'string') return bad();
      }
      if (Object.hasOwn(row, 'test_type') && row.test_type !== null && typeof row.test_type !== 'string' && !isFiniteNumber(row.test_type)) return bad();
      if (Object.hasOwn(row, 'status') && row.status !== null && !Number.isInteger(row.status)) return bad();
      const record = pick(row, [...fields, 'desc']);
      if (!record.date && record.show_date) record.date = record.show_date;
      return record;
    });
    return transport === 'http' || transport === 'https' ? {rows, transport} : {rows};
  }
  if (op === 'card_history') {
    const r = object(raw, 'items', 'total', 'count');
    if (r.source!==undefined && r.source!=='iportal' && r.source!=='pt') return bad();
    const historySource=r.source==='iportal'?'学校个人门户（iPortal）':r.source==='pt'?'校园门户（PT）':undefined;
    return {summary:pick(r,['total','count']), rows:list(r.items,'name','date_time','amount'), ...(historySource ? {historySource} : {})};
  }
  if (op === 'net_day_detail' || op === 'net_month_detail') {
    const {total, download, upload, items} = object(raw, 'total', 'download', 'upload', 'items');
    if (!isFiniteNumber(total) || !isFiniteNumber(download) || !isFiniteNumber(upload)) return bad();
    // In the pinned monthly response, AllTotal / 1024 = AllDownload + AllUpload / 1024
    // within the displayed download precision. Both detail endpoints use the same schema.
    return {summary: {total: total / 1024, download, upload: upload / 1024}, rows: list(items, 'app', 'total')};
  }
  if (op === 'card_balance') {
    const r=object(raw,'balance','id','source');
    if (typeof r.balance!=='number' || !Number.isFinite(r.balance) || !(typeof r.id==='string' && r.id.trim() || typeof r.id==='number' && Number.isSafeInteger(r.id)) || (r.source!=='pt' && r.source!=='iportal')) return bad();
    return {summary:pick(r,['balance','id']),rows:[],summaryOnly:true,balanceSource:r.source==='iportal'?'学校个人门户（iPortal）':'校园门户（PT）'};
  }
  if(op==='net_portal_usage'){
    if(raw===null)return {rows:[],summaryOnly:true,empty:'个人门户没有向当前账号提供流量数据；这不是 0 流量。'};
    const r=object(raw,'value','unit');
    if(typeof r.value!=='string' || r.value.trim()!==r.value || !/^[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(r.value) || !Number.isFinite(Number(r.value)) || typeof r.unit!=='string' || !['B','K','KB','M','MB','G','GB'].includes(r.unit))return bad();
    return {rows:[],summaryOnly:true,summary:{total_usage:`${r.value} ${r.unit}`}};
  }
  if(op==='email_portal_unread'){
    if(raw===null)return {rows:[],summaryOnly:true,empty:'个人门户未向当前账号提供未读数量，无法判断是否有未读邮件。'};
    if(typeof raw!=='number' || !Number.isSafeInteger(raw) || raw<0 || raw>0xffffffff)return bad();
    return {rows:[],summaryOnly:true,summary:{value:raw}};
  }
  if (op === 'net_usage') {
    const r = object(raw,...catalog[op].columns);
    const packageKeys = ['base_package','extend_package'].flatMap(prefix=>
      ['amount','usage','usage_percentage','surplus'].map(field=>prefix+'_'+field));
    return {summary:pick(r,[...catalog[op].columns,...packageKeys]),rows:[],summaryOnly:true};
  }
  if (op === 'net_orders') {
    const rows = list(raw, 'time').map(row=>Object.fromEntries(catalog[op].columns
      .filter(key=>Object.hasOwn(row,key) && row[key]!=null && row[key]!=='')
      .map(key=>[key,row[key]])));
    return {rows};
  }
  if (op === 'electricity' && isRow(raw)) {
    const {value, transport} = raw;
    if (typeof value !== 'string' || !value.trim() || (transport !== 'https' && transport !== 'http')) return bad();
    return {summary: {value}, rows: [], summaryOnly: true, transport};
  }
  if (op === 'net_overdue' || op === 'electricity' || op === 'net_lock') {
    if (op === 'net_overdue') {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return bad();
    } else if (typeof raw !== 'string' || !raw.trim()) return bad();
    return {summary:{value:raw}, rows:[],summaryOnly:true};
  }
  return {rows:list(raw, catalog[op].columns[0])};
}

const labels: Record<string,string> = {
  course_id:'课程代码', course_name:'课程名称', credit:'学分', course_type1:'课程属性', course_type2:'课程性质', gpa:'绩点', score:'成绩', grade_tag:'成绩标识', grade_type:'修读类型', jx0404id:'成绩明细标识', percentage:'占比', scope:'课程范围', arithmetic:'算术平均分',arithmetic_rank:'算术排名',weighted:'加权平均分',weighted_rank:'加权排名',gpa_rank:'绩点排名', area:'校区', classroom:'考场', seat:'座位',date:'日期',time:'时段',room_name:'教室',room_type:'类型',seat_count:'座位数',exam_seat_count:'考试座位数',xn:'学年起始年',xq:'学期',id:'标识',course:'课程',teacher:'教师', week:'周次',day:'星期',date_time:'时间',place:'地点',phone:'电话',email:'邮箱',lab_name:'实验项目',attendance:'出勤',details:'成绩构成',name:'名称',item:'测试项目',grade:'实测结果',rank:'等级',report_desc:'报告说明',report_status:'报告状态',report_type:'报告类型',show_date:'系统显示日期',desc:'说明',test_type:'体测项目',status:'状态',balance:'余额',now_balance:'交易后余额',amount:'交易金额',count:'笔数',location:'交易地点',journal_time:'记账时间',value:'查询值',total_usage:'累计使用',upload_usage:'已上传',download_usage:'已下载',app:'应用分类',download:'下载',upload:'上传',total:'合计',over_usage:'超额流量',should_pay:'应缴费用',update_time:'更新时间',base_package_amount:'免费流量总量',base_package_usage:'已用免费流量',base_package_usage_percentage:'免费流量使用率',base_package_surplus:'剩余免费流量',extend_package_amount:'超额流量总量',extend_package_usage:'已用超额流量',extend_package_usage_percentage:'超额流量使用率',extend_package_surplus:'剩余超额流量',eyesight_left:'左眼裸眼视力',eyesight_right:'右眼裸眼视力',eye_mirror_right:'右眼串镜视力',eye_mirror_left:'左眼串镜视力',eye_ametropia_right:'右眼屈光不正视力',eye_ametropia_left:'左眼屈光不正视力',
};
const special: Partial<Record<Op, Record<string,string>>> = {
  grades:{score:'总成绩'},grade_detail:{name:'成绩组成',score:'分数'}, lab_schedule:{name:'实验项目'}, lab_courses:{name:'课程名称'},card_balance:{id:'校园卡账号'}, card_history:{total:'交易合计', id:'交易编号', name:'交易名称',date_time:'交易时间'},
  gym_appointments:{name:'地点'}, net_orders:{time:'账期',total_usage_bytes:'账单总流量'},net_lock:{value:'账户状态'},net_overdue:{value:'欠费金额'},electricity:{value:'宿舍电量 / 余额'},email_portal_unread:{value:'门户报告的未读数'},net_portal_usage:{total_usage:'门户报告的已用流量'},
};
export function label(op: Op, key: string): string {
  if (op === 'gym_grade' && key.endsWith('_detail')) return `${label(op, key.slice(0,-7))}说明`;
  return special[op]?.[key] ?? labels[key] ?? key;
}
const money = new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'});
const pct = new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:2});
const fmt = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:5});
const trafficNumber = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
function formatTraffic(value: number, unitsPerG: number): string {
  if (value === 0) return '0 M';
  const gib = value / unitsPerG;
  if (Math.abs(gib) >= 1) return `${trafficNumber.format(gib)} G`;
  const mib = gib * 1024;
  if (Math.abs(mib) < 0.01) return value > 0 ? '小于 0.01 M' : '大于 -0.01 M';
  return `${trafficNumber.format(mib)} M`;
}
export function text(op: Op, k: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (Array.isArray(v)) return v.map(item=>text(op,k,item)).join('；') || '无分项';
  if (isRow(v)) return Object.entries(v).map(([key,val])=>`${label(op,key)}：${text(op,key,val)}`).join('，');
  if (op === 'net_lock') return ({Locked:'已锁定',Unlocked:'未锁定',Unknown:'状态未知'} as Record<string,string>)[String(v)] ?? `系统状态：${v}`;
  if (op === 'gym_appointments' && (k === 'status' || k === 'test_type')) {
    if (k === 'test_type' && typeof v === 'string') return v;
    const values: Record<string,string> = k === 'status' ? {0:'未预约',1:'已预约',2:'已完成',3:'已过期',4:'已失效'} : {0:'两项以上',1:'身高体重',2:'肺活量',3:'立定跳远',4:'坐位体前屈',5:'引体向上 / 仰卧起坐',7:'50 米跑',8:'耐力跑',9:'视力'};
    return values[String(v)] ?? `其他（${v}）`;
  }
  if (typeof v === 'number') {
    if ((op === 'card_history' && ['amount','total','now_balance'].includes(k)) || (op === 'card_balance' && k === 'balance') || op === 'net_overdue' || k === 'should_pay') return money.format(v);
    if (op === 'email_portal_unread') return `${v} 封`;
    if (k.includes('percentage')) return pct.format(v);
    if ((op === 'net_day_detail' || op === 'net_month_detail') && ['total','download','upload'].includes(k)) {
      return formatTraffic(v, 1024 ** 2); // Detail rows and normalized totals are in KB.
    }
    if (op === 'net_orders') {
      if (['total_usage_bytes','upload_usage','download_usage'].includes(k)) return formatTraffic(v, 1024 ** 3);
      if (k === 'over_usage') return formatTraffic(v, 1); // Over-quota traffic is already in G.
    }
    if (op === 'net_usage' && k.includes('package')) return `${fmt.format(v)} GB`;
  }
  return String(v).replace(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/, '$1 $2');
}
const trafficSortKeys = ['total', 'download', 'upload', 'percentage'] as const;
export type TrafficSortKey = typeof trafficSortKeys[number];
export type SortDirection = 'ascending' | 'descending';
export function isTrafficSortKey(key: string): key is TrafficSortKey {
  return trafficSortKeys.some(column => column === key);
}
export function sortTrafficRows(rows: Row[], key: TrafficSortKey, direction: SortDirection): Row[] {
  const order = direction === 'ascending' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = a[key], right = b[key];
    if (!isFiniteNumber(left)) return isFiniteNumber(right) ? 1 : 0;
    if (!isFiniteNumber(right)) return -1;
    return (left - right) * order;
  });
}

export function filterRows(op: Op, rows: Row[], needle: string) {
  const terms = needle.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return rows;
  return rows.filter(r=>{const haystack = Object.entries(r).map(([k,v])=>text(op,k,v)).join(' ').toLocaleLowerCase();return terms.every(t=>haystack.includes(t));});
}
