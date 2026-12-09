import type { LocalEvent } from '../planner/Planner';

export const defaults = {tomorrow: true, exams: true, labs: true, allowHttpQueries: false};
export type Prefs = typeof defaults;
export type Profile = {prefs: Prefs; events: LocalEvent[]};
const prefix = 'weihuda.desktop:profile:v1:';
const key = (account: string) => {
  if (!account.trim()) throw new Error('未登录，无法保存本机记录。');
  return prefix + encodeURIComponent(account);
};
export const emptyProfile = (): Profile => ({prefs: {...defaults}, events: []});
function isEvent(value: unknown): value is LocalEvent {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return ['id', 'title', 'date', 'start', 'end', 'place', 'note'].every(k => typeof v[k] === 'string') &&
    ['course', 'exam', 'todo'].some(k => k === v.kind);
}
export function readProfile(account: string): Profile {
  const raw = localStorage.getItem(key(account));
  if (raw === null) return emptyProfile();
  const p = JSON.parse(raw);
  if (!p || !Array.isArray(p.events) || !p.events.every(isEvent) || !p.prefs ||
    !['tomorrow', 'exams', 'labs'].every(k => typeof p.prefs[k] === 'boolean')) throw new Error('本机记录格式异常');
  const {tomorrow, exams, labs, allowHttpQueries} = p.prefs;
  return {prefs: {tomorrow, exams, labs, allowHttpQueries: allowHttpQueries === true}, events: p.events};
}
export function writeProfile(account: string, value: Profile) { localStorage.setItem(key(account), JSON.stringify(value)); }
export function clearProfile(account: string) { localStorage.removeItem(key(account)); }
export function clearAllProfiles() {
  // Only this app's profile namespace. Never call localStorage.clear().
  const keys = Array.from({length: localStorage.length}, (_, i) => localStorage.key(i));
  keys.forEach(k => { if (k?.startsWith(prefix)) localStorage.removeItem(k); });
}
