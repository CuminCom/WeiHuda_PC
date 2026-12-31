export type Meeting = {day:number; weeks:number[]; periods:number[]};
export type CatalogSection = {id:string;code:string;name:string;teacher:string;credits:number;meet:Meeting[]};
export type Target = {id:string; remaining:number};
export type Result = {id:string; name:string; status:string; selected:boolean};
export type Simulation = {results:Result[]; credits:number};

const overlaps = (a:Meeting[],b:Meeting[]) => a.some(x=>b.some(y=>
  x.day===y.day && x.weeks.some(w=>y.weeks.includes(w)) && x.periods.some(p=>y.periods.includes(p))
));
const scheduled = (slots:Meeting[]) => slots.length>0 && slots.every(s=>s.day>=1&&s.day<=7&&s.weeks.length&&s.periods.length);

export function simulate(
  targets:Target[], catalog:ReadonlyMap<string,CatalogSection>, existingIds:string[],
  baselineCredits:number, limit:number|null
):Simulation {
  const existing = existingIds.map(id=>catalog.get(id));
  const unknownBase = existing.some(row=>!row||!scheduled(row.meet));
  const selected = existing.filter((row):row is CatalogSection=>!!row);
  const knownSections = new Set(selected.map(row=>row.id));
  const knownCodes = new Set(selected.map(row=>row.code));
  // Thousandths preserve fractional credits without a rounding error at the cap.
  let used = Math.round(baselineCredits*1000);
  const cap = limit===null?null:Math.round(limit*1000);
  let stoppedForCredit=false;
  const existingCredits = selected.reduce((total,row)=>total+Math.round(row.credits*1000),0);
  const inconsistent = used<existingCredits;

  const results = targets.map((target):Result=>{
    const row = catalog.get(target.id);
    const result = (status:string,ok=false):Result=>({id:target.id,name:row?.name||'课程待核对',status,selected:ok});
    if (unknownBase || inconsistent) return result('已有课表或学分不完整，暂停演练');
    if (stoppedForCredit) return result('未尝试，已达学分上限');
    if (cap!==null&&used>=cap) {
      stoppedForCredit=true;
      return result('已达学分上限，停止');
    }
    if (!row) return result('目录中未找到教学班');
    if (knownSections.has(row.id)) return result('已有该教学班');
    if (knownCodes.has(row.code)) return result('同课程已有教学班，跳过');
    if (!target.remaining) return result('模拟余量为零，跳过');
    if (!scheduled(row.meet)) return result('上课时间待核对');
    if (selected.some(other=>overlaps(row.meet,other.meet))) return result('与已有课程时间冲突，跳过');
    const cost=Math.round(row.credits*1000);
    if (!Number.isSafeInteger(cost) || cost<0) return result('学分待核对');
    if (cap!==null&&used+cost>cap) return result('超出学分上限，跳过');
    used+=cost;
    selected.push(row);
    knownSections.add(row.id);
    knownCodes.add(row.code);
    return result('模拟选中',true);
  });
  return {results,credits:used/1000};
}
