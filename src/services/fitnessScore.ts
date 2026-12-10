// University-level item weights from 教体艺〔2014〕5号 (2014 revised national standard).
export const fitnessItems = [
  {key:'bmi', label:'BMI', standardLabel:'体重指数（BMI）', weight:15, color:'#e76f82', bonusEligible:false},
  {key:'vc', label:'肺活量', standardLabel:'肺活量', weight:15, color:'#9482d0', bonusEligible:false},
  {key:'short_run', label:'50 米跑', standardLabel:'50 米跑', weight:20, color:'#efb940', bonusEligible:false},
  {key:'sit_and_reach', label:'坐位体前屈', standardLabel:'坐位体前屈', weight:10, color:'#ee9268', bonusEligible:false},
  {key:'jump', label:'立定跳远', standardLabel:'立定跳远', weight:10, color:'#47b78a', bonusEligible:false},
  {key:'pull_and_sit', label:'引体向上 / 仰卧起坐', standardLabel:'引体向上（男）/ 1 分钟仰卧起坐（女）', weight:10, color:'#5dbed9', bonusEligible:true},
  {key:'run', label:'耐力跑', standardLabel:'1000 米跑（男）/ 800 米跑（女）', weight:20, color:'#527cbf', bonusEligible:true},
] as const;

type FitnessItem = typeof fitnessItems[number];
export type FitnessSegment = FitnessItem & {
  baseScore: number | null;
  weightedScore: number | null;
  bonus: number | null;
  contribution: number;
};
export type FitnessProgressData = {
  segments: FitnessSegment[];
  total: number;
  max: 100 | 120;
  complete: boolean;
  reportedTotal: number | null;
};

function points(value: unknown, limit: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= limit ? value : null;
}

export function fitnessProgress(report: Record<string, unknown>): FitnessProgressData {
  const segments = fitnessItems.map(item => {
    const value = report[item.key];
    const row = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
    // The previous response shape added bonus points to the base score for
    // two items. Only use its combined score where the item has no bonus.
    const rawBase = Object.hasOwn(row, 'base_score') ? row.base_score : item.bonusEligible ? null : row.score;
    const baseScore = points(rawBase, 100);
    const weightedScore = baseScore === null ? null : baseScore * item.weight / 100;
    const bonus = item.bonusEligible ? points(row.bonus_score, 10) : 0;
    const contribution = (weightedScore ?? 0) + (bonus ?? 0);
    return {...item, baseScore, weightedScore, bonus, contribution};
  });
  const total = segments.reduce((sum, item) => sum + item.contribution, 0);
  const complete = segments.every(item => item.weightedScore !== null && item.bonus !== null);
  const reportedTotal = points(report.score, 120);
  const max = total > 100 || (reportedTotal ?? 0) > 100 ? 120 : 100;
  return {segments, total, max, complete, reportedTotal};
}
