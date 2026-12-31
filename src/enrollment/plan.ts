const SECTION_ID = /^[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*-[0-9]+$/u;
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

/** Preserve school identifiers exactly. The trailing number identifies a teaching section. */
export function parseSectionIds(input: string): string[] {
  const values = input.trim().split(/[\s,，、;；]+/u).filter(Boolean);
  for (const id of values) {
    if (id.length > 128 || !SECTION_ID.test(id)) {
      throw new Error('通知单编号须包含教学班数字后缀，例如 TB001WY24Ⅱ-01。');
    }
  }
  return [...new Set(values)];
}

export function moveSection(ids: string[], from: number, to: number): string[] {
  const valid = (index: number) => Number.isInteger(index) && index >= 0 && index < ids.length;
  if (!valid(from) || !valid(to) || from === to) return ids;
  const order = [...ids];
  const [picked] = order.splice(from, 1);
  order.splice(to, 0, picked);
  return order;
}

function readLocalTime(text: string): number {
  const match = LOCAL_TIME.exec(text);
  if (!match) throw new Error('请选择有效的本机日期和时间。');
  const [,y,m,d,h,minute,s = '0',fraction = ''] = match;
  const parts = [y,m,d,h,minute,s].map(Number);
  const [year,month,day,hour,min,second] = parts;
  const millisecond = Number(fraction.padEnd(3, '0'));
  if (year < 1) throw new Error('请选择有效的本机日期和时间。');

  // Use setFullYear for years 1–99 and round trip to reject normalization and skipped local times.
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, min, second, millisecond);
  const actual = [date.getFullYear(),date.getMonth() + 1,date.getDate(),
    date.getHours(),date.getMinutes(),date.getSeconds()];
  if (actual.some((value, index) => value !== parts[index])) {
    throw new Error('请选择有效的本机日期和时间。');
  }
  return date.getTime();
}

export function buildTiming(opening: string, now: number): {start: number} {
  const start = readLocalTime(opening);
  if (!Number.isFinite(now) || start <= now) throw new Error('开放时间须晚于当前时间。');
  return {start};
}
