import type {CSSProperties} from 'react';
import {conflicts, dayNames, localPeriodRange, order, teachingPeriods, type ClassSlot, type Entry, type PeriodRange} from './model';
import {Entries, EntryButton} from './parts';

type TimetableEntry = Entry & {periodRange?: PeriodRange};

const periodAxisWidth = 60;

function placeCards(items: TimetableEntry[]) {
  let groupEnd = 0;
  let lanes: number[] = [];
  return items.flatMap(item => {
    if (!item.periodRange) return [];
    const [first, last] = item.periodRange;
    // Cards that share a row divide the day's column. Reuse lanes when rows become free.
    if (first > groupEnd) lanes = [];
    const freeLane = lanes.findIndex(end => end < first);
    const lane = freeLane < 0 ? lanes.length : freeLane;
    lanes[lane] = last;
    groupEnd = Math.max(groupEnd, last);
    return [{item, first, last, lane, lanes}];
  });
}

type TimetableProps = {
  courses: ClassSlot[];
  locals: Entry[];
  dates: (string | undefined)[];
  today: string;
  datedWeek: boolean;
  empty: string;
  select: (item: Entry) => void;
};

export function Timetable({courses, locals, dates, today, datedWeek, empty, select}: TimetableProps) {
  const lastPeriod = courses.reduce((last, course) => Math.max(last, course.periodRange?.[1] ?? 1), 1);
  const displayedPeriods = teachingPeriods.slice(0, lastPeriod);
  const days = dayNames.map((day, index) => {
    const date = dates[index];
    const items: TimetableEntry[] = courses.filter(course => course.day === index).map(course => ({...course, date}));
    for (const item of locals) {
      if (!date || item.date !== date) continue;
      const range = localPeriodRange(item);
      items.push({...item, periodRange: range && range[1] <= lastPeriod ? range : undefined});
    }
    items.sort(order);
    const cards = placeCards(items);
    const minWidth = cards.reduce((width, {lanes}) => Math.max(width, 70 * lanes.length), 102);
    return {day, date, items, cards, minWidth};
  });
  const gridStyle: CSSProperties & {'--pl-period-count': number} = {
    '--pl-period-count': lastPeriod,
    gridTemplateColumns: `${periodAxisWidth}px ${days.map(({minWidth}) => `minmax(${minWidth}px,1fr)`).join(' ')}`,
    minWidth: periodAxisWidth + 2 + days.reduce((width, day) => width + day.minWidth, 0),
  };

  return <div className="pl-week-scroll" tabIndex={0} role="region" aria-label="七天课表，可横向滚动">
    <div className="pl-week-grid" style={gridStyle}>
      <div className="pl-period-axis">
        <div className="pl-axis-head">节次</div>
        {displayedPeriods.map(({period, time: [start, end]}) => <div className="pl-axis-period" data-period={period} key={period}>
          <strong>{period}</strong><span>{start}<br/>{end}</span>
        </div>)}
      </div>
      {days.map(({day, date, items, cards}) => {
        const marked = conflicts(items);
        const unplaced = items.filter(item => !item.periodRange);
        const dayEmpty = datedWeek && !date ? '日期未确认' : empty;
        return <section className={'pl-day' + (date === today ? ' pl-day-now' : '')} key={day} aria-label={`${day}${date ? ` ${date}` : ''}`}>
          <div className="pl-day-head">
            <h3>{day}{date === today && <small>今天</small>}</h3>
            <div className="pl-day-date">{date ? date.slice(5) : datedWeek ? '校历范围外' : '日期未核实'}</div>
          </div>
          {!items.length && <p className="pl-empty pl-day-empty">{dayEmpty}</p>}
          {cards.map(({item, first, last, lane, lanes}) => <div className="pl-timetable-card" key={item.id} style={{
            gridRow: `${first + 1} / ${last + 2}`,
            width: `${100 / lanes.length}%`,
            marginInlineStart: `${100 * lane / lanes.length}%`,
          }}>
            <EntryButton item={item} marked={marked.has(item.id)} onSelect={select} timetable/>
          </div>)}
          {unplaced.length > 0 && <div className="pl-timetable-unplaced">
            <Entries compact items={unplaced} marked={marked} onSelect={select}/>
          </div>}
        </section>;
      })}
    </div>
  </div>;
}
