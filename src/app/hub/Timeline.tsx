'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { localToday, type ColorBy, type Task, type TaskLevel } from './types';
import { useMembers } from './members';
import { useDomains } from './domainStore';
import { usePainter } from './colorStore';
import {
  Avatar, ColorByPicker, IconArrow, IconChevron, LevelIcon, PAINT, PriorityDot, tmCount, tmGhostBtn, tmIconBtn, tmSelect, tmSwipe, tmTab, useMediaQuery,
} from './ui';

const DAY = 86400000;
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];

const parse = (s: string) => new Date(`${s}T00:00:00`);
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };

/** 오늘 0시. 탭을 밤새 열어 두었다가 돌아오면 날짜를 다시 잰다 */
function useToday(): Date {
  const [key, setKey] = useState(localToday);
  useEffect(() => {
    const check = () => { if (document.visibilityState === 'visible') setKey(localToday()); };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, []);
  return useMemo(() => parse(key), [key]);
}

type GroupBy = 'domain' | 'assignee';

/** 타임라인의 한 줄 - 상위 업무는 꺾쇠로 접고 펴며, 하위 업무는 그 아래에 들여 쓴다 */
interface Row {
  t: Task;
  /** 0 = 맨 위 업무 */
  depth: number;
  /** 바로 아래 하위 업무 수 · 그중 끝난 수(같은 묶음 안에서) */
  kids: number;
  kidsDone: number;
  open: boolean;
  /** 아래 업무들이 걸친 기간(가장 이른 날 · 가장 늦은 날) - 하위 업무가 있는 줄에만 */
  sub: [string, string] | null;
}

/** 작업이 걸친 날 - 시작일이 없으면 마감일 하루, 마감일이 없으면 시작일 하루. 둘 다 없으면 null */
const rangeOf = (t: Task): [string, string] | null => {
  const s = t.start ?? t.due;
  const e = t.due ?? t.start;
  return s && e ? [s, e] : null;
};

/* 왼쪽 열과 격자의 줄 높이 - 둘이 어긋나면 막대가 다른 작업 줄에 붙는다 */
/** 하루 칸의 가장 좁은 폭 - 화면이 넓으면 보이는 기간이 상자를 꽉 채우도록 늘린다 */
const MIN_COL = 36;

/**
 * 간트 타임라인.
 * 시작일이 없는 작업은 마감일 하루짜리 막대로, 둘 다 없으면 별도 묶음으로 내린다.
 * 상위 업무는 꺾쇠가 달린 토글 줄이고 하위 업무는 그 아래에 들여 쓴다(같은 묶음 안에서). 상위 줄에는 하위 업무들이
 * 걸친 기간을 가는 선으로 함께 그어, 접어 두어도 아래 일이 언제까지인지 보인다.
 * 막대는 고른 색 기준(사람 · 라벨 · 영역)의 색이고, 담당자 · 라벨이 없으면 흰 막대다.
 */
export default function Timeline({
  tasks, onOpen, colorBy, onColorBy, onEditColors, levelOf,
}: {
  tasks: Task[];
  /** 업무의 층(에픽 · 태스크 · 서브태스크) - 주면 줄 앞에 아이콘 */
  levelOf?(t: Task): TaskLevel | null;
  onOpen(id: string): void;
  colorBy: ColorBy;
  onColorBy(v: ColorBy): void;
  /** 색 고르기 창 - 고칠 수 없는 저장소면 없다 */
  onEditColors?(): void;
}) {
  const [weeks, setWeeks] = useState(6);
  /** 앞뒤로 넘긴 주 수 - 보이는 기간 밖에 있는 막대도 넘겨서 본다 */
  const [shift, setShift] = useState(0);
  const [groupBy, setGroupBy] = useState<GroupBy>('domain');
  const members = useMembers();
  const domains = useDomains();
  const paint = usePainter();
  const today = useToday();

  const days = useMemo(() => {
    // 지난 한 주를 함께 보여 줘야 지연된 작업이 화면 밖으로 밀리지 않는다
    const from = new Date(today.getTime() + (shift - 1) * 7 * DAY);
    const total = weeks * 7;
    return Array.from({ length: total }, (_, i) => new Date(from.getTime() + i * DAY));
  }, [weeks, today, shift]);

  /** 접어 둔 상위 업무 - 처음에는 모두 펼친다 */
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) => setClosed((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const { groups, undated, parentIds } = useMemo(() => {
    // 목록에 없는 영역(방금 지워진 것)의 작업도 사라지지 않게 '영역 없음' 줄에 모은다
    const known = new Set(domains.map((d) => d.id));
    const keys = groupBy === 'domain'
      ? [...domains.map((d) => ({ id: d.id, label: d.label })), { id: '__none', label: '영역 없음' }]
      : [...members.map((m) => ({ id: m.id, label: m.role ? `${m.name} · ${m.role}` : m.name })),
         { id: '__none', label: '미배정' }];
    const groupOf = (t: Task) => (groupBy === 'domain' ? (known.has(t.domain) ? t.domain : '__none') : t.assignee ?? '__none');

    /* 줄기 - 보이는 작업 안에서, 같은 묶음에 있는 상위 아래로만 넣는다. 상위가 걸러졌거나 다른 묶음이면 맨 위 줄로 둔다 */
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const kidsOf = new Map<string, Task[]>();
    const roots: Task[] = [];
    tasks.forEach((t) => {
      const p = t.parentId && t.parentId !== t.id ? byId.get(t.parentId) : undefined;
      if (p && groupOf(p) === groupOf(t)) kidsOf.set(p.id, [...(kidsOf.get(p.id) ?? []), t]);
      else roots.push(t);
    });
    // 하위 업무는 이른 날부터, 날짜 없는 것은 뒤로
    const firstDay = (t: Task) => t.start ?? t.due ?? '9999';
    kidsOf.forEach((list) => list.sort((a, b) => firstDay(a).localeCompare(firstDay(b)) || a.createdAt.localeCompare(b.createdAt)));

    /** 이 작업과 그 아래가 걸친 기간 - 고리가 있어도 멈춘다 */
    const spanMemo = new Map<string, [string, string] | null>();
    const merge = (a: [string, string] | null, b: [string, string] | null): [string, string] | null =>
      !a ? b : !b ? a : [a[0] < b[0] ? a[0] : b[0], a[1] > b[1] ? a[1] : b[1]];
    const below = (t: Task, seen: Set<string>): [string, string] | null => {
      let out: [string, string] | null = null;
      for (const k of kidsOf.get(t.id) ?? []) {
        if (seen.has(k.id)) continue;
        out = merge(out, merge(rangeOf(k), below(k, new Set(seen).add(k.id))));
      }
      spanMemo.set(t.id, out);
      return out;
    };

    const placed = new Set<string>();
    /** 접힌 줄 아래도 놓인 것으로 센다(날짜 없음 묶음으로 새지 않게) */
    const mark = (t: Task, seen: Set<string>) => {
      placed.add(t.id);
      (kidsOf.get(t.id) ?? []).forEach((k) => { if (!seen.has(k.id)) mark(k, new Set(seen).add(k.id)); });
    };
    const flatten = (t: Task, depth: number, rows: Row[], seen: Set<string>) => {
      placed.add(t.id);
      const kids = (kidsOf.get(t.id) ?? []).filter((k) => !seen.has(k.id));
      const open = !closed.has(t.id);
      rows.push({
        t, depth, kids: kids.length, kidsDone: kids.filter((k) => k.status === 'done').length, open,
        sub: kids.length ? spanMemo.get(t.id) ?? null : null,
      });
      if (open) kids.forEach((k) => flatten(k, depth + 1, rows, new Set(seen).add(k.id)));
      else kids.forEach((k) => mark(k, new Set(seen).add(k.id)));
    };

    // 고리(서로가 서로의 상위)로 맨 위 줄이 없는 줄기는 하나를 맨 위로 세운다
    const reach = new Set<string>();
    const walk = (t: Task) => { if (reach.has(t.id)) return; reach.add(t.id); (kidsOf.get(t.id) ?? []).forEach(walk); };
    roots.forEach(walk);
    tasks.forEach((t) => { if (!reach.has(t.id)) { roots.push(t); walk(t); } });

    /* 날짜가 하나라도 있는 줄기만 격자에 올린다 - 줄기째 날짜가 없으면 아래 '날짜 없음'으로 */
    const undatedList: Task[] = [];
    const rowsByGroup = new Map<string, Row[]>();
    const totals = new Map<string, number>();
    roots.forEach((r) => {
      const seen = new Set([r.id]);
      const sub = below(r, seen);
      if (!rangeOf(r) && !sub) {
        const loose = (t: Task, s: Set<string>) => {
          undatedList.push(t);
          placed.add(t.id);
          (kidsOf.get(t.id) ?? []).forEach((k) => { if (!s.has(k.id)) loose(k, new Set(s).add(k.id)); });
        };
        loose(r, seen);
        return;
      }
      const g = groupOf(r);
      const rows = rowsByGroup.get(g) ?? [];
      const before = placed.size;
      flatten(r, 0, rows, seen);
      rowsByGroup.set(g, rows);
      totals.set(g, (totals.get(g) ?? 0) + placed.size - before);
    });

    return {
      groups: keys
        .map((k) => ({ ...k, rows: rowsByGroup.get(k.id) ?? [], total: totals.get(k.id) ?? 0 }))
        .filter((g) => g.rows.length > 0),
      undated: undatedList,
      parentIds: [...kidsOf.keys()],
    };
  }, [tasks, groupBy, members, domains, closed]);

  const allClosed = parentIds.length > 0 && parentIds.every((id) => closed.has(id));

  const first = days[0];
  const span = days.length;

  /* 하루 칸 폭 - 넓은 화면(QHD 등)에서 오른쪽이 비지 않게 상자 폭을 날 수로 나눈다. 휴대폰은 작업 이름 칸을 줄인다 */
  const narrow = useMediaQuery('(max-width: 640px)');
  const labelW = narrow ? 164 : 300;
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(0);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const COL = Math.max(MIN_COL, Math.floor((boxW - labelW - 1) / span));

  /** 막대의 시작 칸과 길이를 구한다. 날짜가 없거나 화면 밖이면 null. */
  const bar = (range: [string, string] | null) => {
    if (!range) return null;
    const s = parse(range[0]);
    const e = parse(range[1] < range[0] ? range[0] : range[1]);
    const from = Math.round((s.getTime() - first.getTime()) / DAY);
    const to = Math.round((e.getTime() - first.getTime()) / DAY);
    if (to < 0 || from > span - 1) return null;
    const clampedFrom = Math.max(0, from);
    const clampedTo = Math.min(span - 1, to);
    return {
      left: clampedFrom * COL,
      width: Math.max(COL - 6, (clampedTo - clampedFrom + 1) * COL - 6),
      cutLeft: from < 0,
      cutRight: to > span - 1,
    };
  };

  const todayIdx = Math.round((today.getTime() - first.getTime()) / DAY);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 보기 설정 */}
      <div className={`mb-3.5 flex flex-none flex-wrap items-center gap-2.5 max-[720px]:mb-2 max-[720px]:gap-1.5 ${tmSwipe}`}>
        <label className="sr-only" htmlFor="tl-group">묶는 기준</label>
        <select id="tl-group" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}
          className={`${tmSelect} max-[720px]:order-1 max-[720px]:h-11 max-[720px]:flex-1 max-[720px]:text-[16px]`}>
          <option value="domain">영역별</option>
          <option value="assignee">책임자별</option>
        </select>
        {/* 휴대폰은 기간도 고르기 칸으로 - 이전 · 다음 · 오늘과 한 줄에 */}
        <select aria-label="보이는 기간" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}
          className={`${tmSelect} hidden h-11 text-[16px] max-[720px]:order-1 max-[720px]:block`}>
          {[4, 6, 10].map((w) => <option key={w} value={w}>{w}주</option>)}
        </select>
        <div role="group" aria-label="보이는 기간" className="flex items-center gap-1.5 max-[720px]:hidden">
          {[4, 6, 10].map((w) => (
            <button key={w} type="button" onClick={() => setWeeks(w)} aria-pressed={weeks === w} className={tmTab}>
              {w}주
            </button>
          ))}
        </div>
        {/* 기간 넘기기 - 캘린더의 달 넘기기와 같은 꼴 */}
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => setShift(shift - weeks)} className={tmIconBtn} aria-label="이전 기간">
            <IconArrow dir="left" />
          </button>
          <button type="button" onClick={() => setShift(shift + weeks)} className={tmIconBtn} aria-label="다음 기간">
            <IconArrow dir="right" />
          </button>
          <button type="button" onClick={() => setShift(0)} className={tmGhostBtn}>
            오늘
          </button>
        </div>
        {parentIds.length > 0 && (
          <button type="button" onClick={() => setClosed(allClosed ? new Set() : new Set(parentIds))} className={`${tmGhostBtn} max-[720px]:hidden`}
            title="상위 업무 아래의 하위 업무를 한꺼번에 접거나 폅니다">
            {allClosed ? '하위 업무 모두 펼치기' : '하위 업무 모두 접기'}
          </button>
        )}
        <div className="ml-auto max-[720px]:hidden">
          <ColorByPicker id="tl-color" value={colorBy} onChange={onColorBy} onEdit={onEditColors} />
        </div>
      </div>

      <div ref={boxRef} className="min-h-0 flex-1 overflow-auto rounded-tm border border-tm-line bg-tm-card shadow-tm">
        <div className="flex min-w-max">
          {/* 왼쪽 고정 열 */}
          <div className="sticky left-0 z-20 shrink-0 border-r border-tm-line bg-tm-card" style={{ width: labelW }}>
            <div className="sticky top-0 z-10 flex h-[52px] items-end border-b border-tm-line bg-tm-card px-4 pb-2.5 text-[13px] font-bold text-tm-sub max-[640px]:px-3">
              작업
              {/* 휴대폰은 위 줄이 좁아 한꺼번에 접는 단추를 여기에 */}
              {parentIds.length > 0 && (
                <button type="button" onClick={() => setClosed(allClosed ? new Set() : new Set(parentIds))}
                  aria-label={allClosed ? '하위 업무 모두 펼치기' : '하위 업무 모두 접기'}
                  className="-mb-2.5 -mr-3 ml-auto hidden h-11 w-11 place-items-center rounded-full text-tm-sub active:bg-tm-bg max-[720px]:grid">
                  <span className={`transition-transform duration-150 ${allClosed ? '-rotate-90' : ''}`}><IconChevron size={16} /></span>
                </button>
              )}
            </div>
            {groups.map((g) => (
              <div key={g.id}>
                <div className="flex h-9 items-center gap-2 border-b border-tm-line bg-tm-bg px-4 max-[640px]:px-3">
                  <span className="truncate text-[13.5px] font-extrabold text-tm-deep">{g.label}</span>
                  <span className={tmCount}>{g.total}</span>
                </div>
                {g.rows.map(({ t, depth, kids, kidsDone, open }) => (
                  /* 막대가 화면 밖에 있어도 여기서 열 수 있다 - 높이는 격자 줄과 같아야 한다.
                     상위 업무는 꺾쇠로 접고 펴고, 하위 업무는 층마다 들여 쓰고 세로 선으로 잇는다 */
                  <div key={t.id} data-depth={depth}
                    className={`relative flex h-11 w-full items-center border-b border-tm-line pr-2 transition-colors duration-150 hover:bg-tm-tint ${
                      kids > 0 && depth === 0 ? 'bg-tm-bg/60' : ''}`}
                    style={{ paddingLeft: (narrow ? 4 : 10) + depth * (narrow ? 12 : 18) }}>
                    {depth > 0 && (
                      <span aria-hidden className="pointer-events-none absolute bottom-0 top-0 w-px bg-tm-edge/70"
                        style={{ left: (narrow ? 4 : 10) + (depth - 1) * (narrow ? 12 : 18) + 13 }} />
                    )}
                    {kids > 0 ? (
                      <button type="button" onClick={() => toggle(t.id)} aria-expanded={open}
                        aria-label={`${t.key} 하위 업무 ${kids}개 ${open ? '접기' : '펼치기'}`}
                        title={open ? '하위 업무 접기' : '하위 업무 펼치기'}
                        className="relative grid h-9 w-7 flex-none place-items-center rounded-md text-tm-sub transition-colors hover:bg-tm-card hover:text-tm-blue">
                        <span className={`transition-transform duration-150 ${open ? '' : '-rotate-90'}`}><IconChevron size={15} /></span>
                      </button>
                    ) : <span className={`flex-none ${narrow ? (depth > 0 ? 'w-5' : 'w-2') : 'w-7'}`} aria-hidden />}
                    <button type="button" onClick={() => onOpen(t.id)} title={t.title}
                      className="flex h-full min-w-0 flex-1 items-center gap-2 text-left">
                      {!narrow && <PriorityDot p={t.priority} />}
                      {(() => { const lv = levelOf?.(t); return lv != null ? <LevelIcon level={lv} size={15} /> : null; })()}
                      <span className={`truncate max-[640px]:text-[13.5px] ${kids > 0 ? 'text-[14.5px] font-bold' : depth > 0 ? 'text-[14px] font-medium' : 'text-[14.5px] font-semibold'} ${
                        t.status === 'done' ? 'text-tm-sub line-through' : 'text-tm-ink'}`}>
                        {t.title}
                      </span>
                    </button>
                    {kids > 0 && (
                      <span title={`하위 업무 ${kids}개 중 ${kidsDone}개 완료`}
                        className={`ml-1.5 flex-none text-[12px] font-bold tabular-nums ${kidsDone === kids ? 'text-tm-ok-deep' : 'text-tm-sub'}`}>
                        {kidsDone}/{kids}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>

          {/* 격자 */}
          <div className="relative" style={{ width: span * COL }}>
            {/* 날짜 머리 */}
            <div className="sticky top-0 z-10 flex h-[52px] border-b border-tm-line bg-tm-card">
              {days.map((d, i) => {
                const weekend = d.getDay() === 0 || d.getDay() === 6;
                const isToday = i === todayIdx;
                const monthStart = d.getDate() === 1 || i === 0;
                return (
                  <div key={i} style={{ width: COL }}
                    className={`relative flex shrink-0 flex-col items-center justify-end gap-0.5 border-r border-tm-line/60 pb-1.5 ${
                      weekend ? 'bg-tm-bg' : ''}`}>
                    {/* 달이 바뀌는 칸은 요일 자리에 달을 적는다 */}
                    {monthStart ? (
                      <span className="whitespace-nowrap text-[12px] font-extrabold leading-none text-tm-deep">{d.getMonth() + 1}월</span>
                    ) : (
                      <span className="text-[12px] font-semibold leading-none text-tm-sub">{WEEKDAY[d.getDay()]}</span>
                    )}
                    <span className={`grid h-[22px] w-[22px] place-items-center rounded-full text-[12.5px] tabular-nums ${
                      isToday ? 'bg-tm-blue font-bold text-white' : 'font-semibold text-tm-ink'}`}>
                      {d.getDate()}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* 세로 격자 + 오늘 선 */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 top-[52px] flex">
              {days.map((d, i) => (
                <div key={i} style={{ width: COL }}
                  className={`shrink-0 border-r border-tm-line/60 ${
                    d.getDay() === 0 || d.getDay() === 6 ? 'bg-tm-bg/70' : ''}`} />
              ))}
            </div>
            {todayIdx >= 0 && todayIdx < span && (
              <div className="pointer-events-none absolute bottom-0 top-[52px] z-[5] w-0.5 -translate-x-1/2 bg-tm-red/70"
                style={{ left: todayIdx * COL + COL / 2 }} />
            )}

            {/* 막대 */}
            {groups.map((g) => (
              <div key={g.id}>
                <div className="h-9 border-b border-tm-line bg-tm-bg/80" />
                {g.rows.map(({ t, kids, sub }) => {
                  const b = bar(rangeOf(t));
                  /* 하위 업무들이 걸친 기간 - 상위 줄 아래쪽의 가는 선(양 끝에 턱) */
                  const sb = kids > 0 ? bar(sub) : null;
                  const done = t.status === 'done';
                  const c = paint.task(t, colorBy);
                  return (
                    <div key={t.id} className={`relative h-11 border-b border-tm-line ${kids > 0 ? 'bg-tm-bg/40' : ''}`}>
                      {sb && (
                        <span aria-hidden title={sub ? `하위 업무 ${sub[0]} → ${sub[1]}` : undefined}
                          style={{ left: sb.left + 3, width: sb.width }}
                          className={`pointer-events-none absolute bottom-[3px] h-[5px] border-x-2 border-b-2 border-tm-deep/55 ${
                            sb.cutLeft ? 'border-l-0' : 'rounded-bl-[3px]'} ${sb.cutRight ? 'border-r-0' : 'rounded-br-[3px]'}`} />
                      )}
                      {b && (
                        <button type="button" onClick={() => onOpen(t.id)}
                          title={`${t.title} · ${t.start ?? '시작 미정'} → ${t.due ?? '마감 미정'}`}
                          aria-label={`${t.key} ${t.title}`}
                          style={{ left: b.left + 3, width: b.width, backgroundColor: c ? PAINT[c].solid : undefined }}
                          className={`absolute top-[9px] flex h-[26px] items-center gap-1.5 px-2.5 text-[12.5px] font-bold
                                      [@media(pointer:coarse)]:top-[6px] [@media(pointer:coarse)]:h-8
                                      shadow-tm transition-[filter,box-shadow] duration-150 hover:shadow-tm-up hover:brightness-110
                                      ${c ? 'text-white' : 'border border-dashed border-tm-edge bg-tm-card text-tm-ink'} ${done ? 'opacity-45' : ''}
                                      ${b.cutLeft ? 'rounded-l-none' : 'rounded-l-lg'}
                                      ${b.cutRight ? 'rounded-r-none' : 'rounded-r-lg'}`}>
                          <span className="truncate tabular-nums">{t.key}</span>
                          {t.assignee && <span className="ml-auto shrink-0"><Avatar id={t.assignee} size={18} /></span>}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        {/* 날짜가 없는 작업 */}
        {undated.length > 0 && (
          <div className="border-t border-tm-line bg-tm-card p-5">
            <p className="mb-3 flex items-center gap-2 text-[14px] font-extrabold text-tm-deep">
              날짜 없음 <span className={tmCount}>{undated.length}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {undated.map((t) => (
                <button key={t.id} type="button" onClick={() => onOpen(t.id)}
                  className="inline-flex min-h-[38px] items-center gap-2 rounded-tm-sm border border-tm-line bg-tm-card px-3 text-[14px] font-semibold text-tm-ink
                             transition-colors duration-150 hover:border-tm-blue hover:bg-tm-tint">
                  <PriorityDot p={t.priority} />
                  <span className="text-[12.5px] font-bold tabular-nums text-tm-sub">{t.key}</span>
                  <span className="max-w-[240px] truncate">{t.title}</span>
                </button>
              ))}
            </div>
            <p className="mt-3 text-[13.5px] leading-[1.6] text-tm-sub">
              작업을 열어 시작일과 마감일을 넣으면 위 타임라인에 올라옵니다.
            </p>
          </div>
        )}

        {groups.length === 0 && undated.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
            <p className="text-[20px] font-extrabold text-tm-deep">조건에 맞는 작업이 없습니다</p>
            <p className="text-[15.5px] text-tm-ink">걸러 보기를 풀거나 다른 범위를 골라 보세요.</p>
          </div>
        )}
      </div>
    </div>
  );
}

export { parse, startOfToday, useToday, DAY, WEEKDAY };
