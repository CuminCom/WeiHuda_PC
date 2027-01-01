export const privacyPolicyVersion = '2026-12-20';

export type AutoReloginRetention = 'until_logout' | 'days_30' | 'days_90';

export const retentionOptions: ReadonlyArray<{value: AutoReloginRetention; label: string}> = [
  {value: 'until_logout', label: '直到手动退出登录'},
  {value: 'days_30', label: '30 天'},
  {value: 'days_90', label: '90 天'},
];

export function retentionLabel(value?: string) {
  return retentionOptions.find(option => option.value === value)?.label ?? retentionOptions[0].label;
}

export function dateLabel(epochSeconds?: number) {
  if (!epochSeconds) return '';
  const date = new Date(epochSeconds * 1000);
  if (Number.isNaN(date.valueOf())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric',
  }).format(date);
}
