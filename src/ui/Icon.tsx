import type { ReactNode } from 'react';

const shapes = {
  gate: <><path d="M2 9c4 0 7-2 10-6 3 4 6 6 10 6M4 10h16M6 13h12M7 13v7m10-7v7m-14 1h18M10 20v-4h4v4"/></>,
  today: <><rect x="3" y="3.5" width="7.5" height="8" rx="1.7"/><rect x="13.5" y="3.5" width="7.5" height="5" rx="1.7"/><rect x="3" y="14.5" width="7.5" height="6" rx="1.7"/><rect x="13.5" y="11.5" width="7.5" height="9" rx="1.7"/></>,
  week: <><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7.5 3v4m9-4v4M3 10.5h18M7.5 14h2m4.5 0h2m-8.5 3.5h2"/></>,
  academic: <><path d="m2 9 10-5 10 5-10 5L2 9Zm4 2.2V16c3.4 3.5 8.6 3.5 12 0v-4.8M22 9v7"/></>,
  life: <><path d="M3.5 10.5h17l-2 10h-13l-2-10Zm3.5 0 5-7 5 7m-7.5 4v3m5-3v3"/><path d="M2 10.5h20"/></>,
  settings: <><path d="m9 4 1-2h4l1 2 2 .9 2.2-.1 2 3.4-1.2 2v3.5l1.2 2-2 3.4-2.2-.1-2 .9-1 2h-4l-1-2-2-.9-2.2.1-2-3.4 1.2-2v-3.5l-1.2-2 2-3.4 2.2.1Z"/><circle cx="12" cy="12" r="3"/></>,
  puzzle: <><path d="M9 3H5a2 2 0 0 0-2 2v4h2a2 2 0 1 1 0 4H3v4a2 2 0 0 0 2 2h4v-2a2 2 0 1 1 4 0v2h4a2 2 0 0 0 2-2v-4h-2a2 2 0 1 1 0-4h2V5a2 2 0 0 0-2-2h-4v2a2 2 0 1 1-4 0V3Z"/></>,
  arrow: <path d="M4.5 12h14m-5.5-5.5 5.5 5.5-5.5 5.5"/>, next: <path d="m9 6 6 6-6 6"/>,
  key: <><circle cx="8" cy="10" r="4.5"/><path d="m11.5 13.5 7 7 3-3-2-2-1.5 1.5-2-2"/></>,
  person: <><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c1-6.8 14-6.8 15 0"/></>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/></>,
  shield: <><path d="M12 2.5c2.4 2.2 5.4 3.2 8 3.3v6.5c0 4.1-3.9 7.6-8 9.2-4.1-1.6-8-5.1-8-9.2V5.8c2.6-.1 5.6-1.1 8-3.3Z"/><path d="m8.6 12 2.3 2.3 4.7-5"/></>,
  book: <><path d="M3 4.5c3-.6 6-.6 9 1.8 3-2.4 6-2.4 9-1.8v14c-3-.6-6-.6-9 1.8-3-2.4-6-2.4-9-1.8Zm9 1.8v14"/></>,
  pin: <><path d="M19 9c0 5-7 12-7 12S5 14 5 9a7 7 0 0 1 14 0Z"/><circle cx="12" cy="9" r="2.4"/></>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  pencil: <path d="m14.5 5.5 4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20Z"/>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/></>,
  display: <><rect x="2.5" y="3.5" width="19" height="13.5" rx="2"/><path d="M12 17v3.5m-4.5 0h9"/></>,
  dots: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
} satisfies Record<string, ReactNode>;
export type IconName = keyof typeof shapes;
export function Icon({name, size = 20}: {name: IconName; size?: number}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{shapes[name]}</svg>;
}
