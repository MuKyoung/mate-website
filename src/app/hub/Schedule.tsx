'use client';

import { useId, useMemo, useRef, useState } from 'react';
import { useMembers } from './members';
import { localISO } from './types';
import {
  Avatar, IconArrow, IconPlus, Modal, PAINT, PageHead, Swatch,
  tmBtn, tmBtnPrimary, tmCard, tmCount, tmGhostBtn, tmGhostDanger, tmIconBtn, tmInput, tmLabel, tmSelect, tmTextarea,
  useConfirm, useMediaQuery,
} from './ui';
import {
  EVENT_KINDS, EVENT_NOTE_MAX, EVENT_PLACE_MAX, EVENT_TITLE_MAX, kindOf, useScheduleStore,
  type EventKind, type EventText, type TeamEvent,
} from './scheduleStore';

/**
 * 팀 일정(팀 > 팀 일정) - 팀이 함께 보는 달력. 회의 · 행사 · 휴가 · 외근 · 납품처럼 날짜가 정해진 일을 올린다.
 * 업무(작업) 캘린더와 따로 둔다 - 한 달력에 겹치면 무엇이 업무이고 무엇이 일정인지 헷갈린다는 피드백에서 나왔다.
 * 빈 날을 누르면 그날 일정을 올리고, 막대를 누르면 고친다. 막대를 다른 날로 끌면 기간째 옮긴다.
 */

const DAY = 86400000;
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
/** 한 주 줄에 처음 보이는 막대 줄 수 */
const LANES = 4;
const iso = localISO;
const addDays = (key: string, n: number) => new Date(Date.parse(key) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const byWhen = (a: TeamEvent, b: TeamEvent) => a.start.localeCompare(b.start)
  || (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.title.localeCompare(b.title, 'ko');

interface Seg {
  ev: TeamEvent;
  col: number;
  span: number;
  lane: number;
  fromBefore: boolean;
  toAfter: boolean;
}

/** '12월 7일 (월)' · 여러 날이면 '12월 7일 (월) ~ 9일 (수)' */
function whenLabel(ev: TeamEvent) {
  const day = (k: string, withMonth = true) => {
    const d = new Date(`${k}T00:00:00`);
    return `${withMonth ? `${d.getMonth() + 1}월 ` : ''}${d.getDate()}일 (${WEEKDAY[d.getDay()]})`;
  };
  const time = ev.startTime ? ` ${ev.startTime}${ev.endTime ? `~${ev.endTime}` : ''}` : '';
  if (ev.end <= ev.start) return `${day(ev.start)}${time}`;
  return `${day(ev.start)} ~ ${day(ev.end, ev.end.slice(0, 7) !== ev.start.slice(0, 7))}${time}`;
}

export interface ScheduleProps {
  me: string;
  /** 남이 올린 일정 지우기. 브라우저 저장 모드는 계정이 없어 누구나 */
  admin: boolean;
  onNotice(text: string, tone?: 'ok' | 'err'): void;
}

type Editing = { ev: TeamEvent | null; text: EventText };

const blank = (day: string): EventText => ({
  title: '', kind: 'meeting', start: day, end: day, startTime: null, endTime: null, place: '', people: [], note: '',
});

export default function Schedule({ me, admin, onNotice }: ScheduleProps) {
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;
  const store = useScheduleStore({ onError: (text) => noticeRef.current(text, 'err') });
  const members = useMembers();
  const [confirm, confirmNode] = useConfirm();
  const compact = useMediaQuery('(max-width: 640px)');

  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [picked, setPicked] = useState<string | null>(null);
  const [openWeek, setOpenWeek] = useState<number | null>(null);
  const [mineOnly, setMineOnly] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [drag, setDrag] = useState<{ id: string; toStart: number } | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);

  const todayKey = iso(new Date());
  const shownMonth = iso(cursor).slice(0, 7);
  const sel = picked ?? (todayKey.startsWith(shownMonth) ? todayKey : iso(cursor));

  const nameOf = (id: string | null) => members.find((m) => m.id === id)?.name ?? (id ? '떠난 팀원' : '알 수 없음');

  /** 내 일정만 - 내가 올렸거나 함께하는 일정, 그리고 사람을 정하지 않은(팀 전체) 일정 */
  const events = useMemo(
    () => (mineOnly ? store.events.filter((ev) => ev.author === me || ev.people.length === 0 || ev.people.includes(me)) : store.events),
    [store.events, mineOnly, me],
  );

  const weeks = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const gridStart = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());
    return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) =>
      new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + w * 7 + i)));
  }, [cursor]);

  const layout = useMemo(() => weeks.map((days) => {
    const keys = days.map(iso);
    const k0 = keys[0], k6 = keys[6];
    const segs: Seg[] = [];
    events.forEach((ev) => {
      const end0 = ev.end < ev.start ? ev.start : ev.end;
      if (end0 < k0 || ev.start > k6) return;
      const col = ev.start < k0 ? 0 : keys.indexOf(ev.start);
      const end = end0 > k6 ? 6 : keys.indexOf(end0);
      if (col < 0 || end < col) return;
      segs.push({ ev, col, span: end - col + 1, lane: 0, fromBefore: ev.start < k0, toAfter: end0 > k6 });
    });
    segs.sort((a, b) => a.col - b.col || b.span - a.span || (a.ev.startTime ?? '99:99').localeCompare(b.ev.startTime ?? '99:99')
      || a.ev.title.localeCompare(b.ev.title, 'ko'));
    const laneEnd: number[] = [];
    segs.forEach((s) => {
      let lane = laneEnd.findIndex((e) => e < s.col);
      if (lane < 0) { lane = laneEnd.length; laneEnd.push(-1); }
      laneEnd[lane] = s.col + s.span - 1;
      s.lane = lane;
    });
    return { keys, segs, lanes: laneEnd.length };
  }), [weeks, events]);

  const byDay = useMemo(() => {
    const map = new Map<string, TeamEvent[]>();
    layout.forEach(({ keys, segs }) => segs.forEach((s) => {
      for (let i = s.col; i < s.col + s.span; i++) map.set(keys[i], [...(map.get(keys[i]) ?? []), s.ev]);
    }));
    map.forEach((list) => list.sort((a, b) => (a.startTime ?? '99:99').localeCompare(b.startTime ?? '99:99')));
    return map;
  }, [layout]);

  /** 다가오는 일정 - 오늘 걸친 것부터 가까운 순으로 */
  const upcoming = useMemo(
    () => events.filter((ev) => (ev.end < ev.start ? ev.start : ev.end) >= todayKey).sort(byWhen).slice(0, 12),
    [events, todayKey],
  );

  const move = (n: number) => { setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + n, 1)); setOpenWeek(null); setPicked(null); };
  const toThisMonth = () => { const d = new Date(); setCursor(new Date(d.getFullYear(), d.getMonth(), 1)); setOpenWeek(null); setPicked(null); };
  const openNew = (day: string) => setEditing({ ev: null, text: blank(day) });
  const openEdit = (ev: TeamEvent) => setEditing({
    ev,
    text: {
      title: ev.title, kind: ev.kind, start: ev.start, end: ev.end < ev.start ? ev.start : ev.end,
      startTime: ev.startTime, endTime: ev.endTime, place: ev.place, people: ev.people ?? [], note: ev.note ?? '',
    },
  });

  const dropAt = (key: string, e: React.DragEvent) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain') || drag?.id;
    const ev = id ? store.events.find((x) => x.id === id) : undefined;
    if (ev) {
      const start = addDays(key, drag?.id === ev.id ? drag.toStart : 0);
      if (start !== ev.start) store.update(ev.id, { start, end: addDays(start, Math.max(0, daysBetween(ev.start, ev.end))) }, me);
    }
    setDrag(null);
    setOverKey(null);
  };

  const save = (text: EventText) => {
    if (!editing) return;
    if (editing.ev) store.update(editing.ev.id, text, me);
    else store.create(me, text);
    setEditing(null);
  };

  const remove = async (ev: TeamEvent) => {
    const ok = await confirm({
      title: '일정을 지울까요?', body: `'${ev.title}' 일정이 팀 달력에서 사라집니다. 되돌릴 수 없습니다.`, ok: '지우기', tone: 'danger',
    });
    if (!ok) return;
    store.remove(ev.id);
    setEditing(null);
  };

  if (!store.ready) {
    return <div className={`${tmCard} tm-fill grid flex-1 place-items-center text-[15px] font-semibold text-tm-sub`}>팀 일정을 불러오는 중…</div>;
  }

  if (store.missing) {
    return (
      <div className={`${tmCard} mx-auto mt-6 flex max-w-[620px] flex-col items-start gap-3 p-8`}>
        <p className="text-[20px] font-extrabold text-tm-deep">팀 일정을 아직 열 수 없습니다</p>
        <p className="text-[15.5px] leading-[1.7] text-tm-ink">
          서버에 팀 일정 표가 없습니다. 관리자가 <b className="font-bold">supabase/taskmanager.sql</b> 의 ‘팀 일정’ 블록을
          Supabase SQL Editor 에서 실행한 뒤 이 화면을 새로 고치면 바로 쓸 수 있습니다.
        </p>
        <button type="button" className={tmBtn} onClick={() => window.location.reload()}>새로 고침</button>
      </div>
    );
  }

  const selDate = new Date(`${sel}T00:00:00`);
  const selItems = byDay.get(sel) ?? [];

  const row = (ev: TeamEvent) => {
    const k = kindOf(ev.kind);
    const past = (ev.end < ev.start ? ev.start : ev.end) < todayKey;
    return (
      <li key={ev.id} className="border-b border-tm-line last:border-0">
        <button type="button" onClick={() => openEdit(ev)}
          style={{ boxShadow: `inset 4px 0 0 ${PAINT[k.color].solid}` }}
          className={`flex w-full items-start gap-3 py-3 pl-4 pr-3 text-left transition-colors duration-150 hover:bg-tm-tint ${past ? 'opacity-60' : ''}`}>
          <span className="min-w-0 flex-1">
            <span className="block text-[12.5px] font-bold tabular-nums text-tm-sub">{whenLabel(ev)} · {k.label}</span>
            <span className="block text-[15px] font-semibold leading-[1.45] text-tm-ink">{ev.title}</span>
            {ev.place && <span className="block truncate text-[13px] text-tm-sub">{ev.place}</span>}
          </span>
          <span className="flex flex-none items-center pt-0.5">
            {(ev.people ?? []).length === 0
              ? <span className="text-[12.5px] font-semibold text-tm-sub">팀 전체</span>
              : (
                <>
                  {ev.people.slice(0, 3).map((id) => <span key={id} className="-ml-1 first:ml-0"><Avatar id={id} size={24} /></span>)}
                  {ev.people.length > 3 && <span className="ml-1 text-[12.5px] font-bold text-tm-sub">+{ev.people.length - 3}</span>}
                </>
              )}
          </span>
        </button>
      </li>
    );
  };

  return (
    <>
      <PageHead title="팀 일정"
        lead="팀이 함께 보는 일정 달력입니다. 회의 · 행사 · 휴가 · 외근처럼 날짜가 정해진 일을 올립니다. 업무는 업무 캘린더에 그대로 있고 여기에는 섞이지 않습니다."
        phone={{
          tabs: {
            label: '보기', value: mineOnly ? 'mine' : 'all', onPick: (v) => setMineOnly(v === 'mine'),
            items: [{ id: 'all', label: '전체 일정' }, { id: 'mine', label: '내 일정' }],
          },
          primary: { label: '일정 올리기', onClick: () => openNew(sel) },
        }}>
        <button type="button" onClick={() => openNew(sel)} className={`${tmBtnPrimary} max-[720px]:ml-auto`}>
          <IconPlus />
          일정 올리기
        </button>
      </PageHead>

      {/* 넓은 화면은 본문이 화면 높이에 갇혀 있어 이 안에서 스크롤한다(좁은 화면은 쪽째 스크롤) */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-1">
      {store.loadError && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-3 rounded-tm border border-tm-line bg-tm-card px-4 py-3 text-[14.5px] font-semibold text-tm-red-deep">
          {store.loadError}
          <button type="button" className={tmGhostBtn} onClick={() => void store.reload()}>다시 시도</button>
        </div>
      )}

      <div className="mb-3.5 flex flex-none flex-wrap items-center gap-2.5 max-[720px]:mb-2.5 max-[720px]:gap-1">
        <button type="button" onClick={() => move(-1)} className={tmIconBtn} aria-label="이전 달"><IconArrow dir="left" /></button>
        <button type="button" onClick={() => move(1)} className={`${tmIconBtn} max-[720px]:order-2`} aria-label="다음 달"><IconArrow dir="right" /></button>
        <h2 className="mx-1 text-[20px] font-extrabold tabular-nums tracking-[-0.01em] text-tm-deep max-[720px]:order-1 max-[720px]:text-[18px]">
          {cursor.getFullYear()}년 {cursor.getMonth() + 1}월
        </h2>
        <button type="button" onClick={toThisMonth} className={`${tmGhostBtn} max-[720px]:order-3 max-[720px]:ml-auto`}>이번 달</button>
        <label className="ml-auto inline-flex cursor-pointer items-center gap-2 text-[14.5px] font-semibold text-tm-ink max-[720px]:hidden [@media(pointer:coarse)]:min-h-11">
          <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} className="h-[18px] w-[18px] accent-[rgb(var(--tm-blue))]" />
          내 일정만
        </label>
      </div>

      <div className="grid items-start gap-4 min-[1280px]:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          <div className="overflow-hidden rounded-tm border border-tm-line bg-tm-card shadow-tm">
            <div className="grid grid-cols-7 border-b border-tm-line bg-tm-bg">
              {WEEKDAY.map((w, i) => (
                <div key={w} className={`py-2.5 text-center text-[13px] font-bold ${
                  i === 0 ? 'text-tm-red-deep' : i === 6 ? 'text-tm-blue' : 'text-tm-sub'}`}>{w}</div>
              ))}
            </div>
            {layout.map(({ keys, segs, lanes }, w) => {
              const expanded = openWeek === w;
              const cap = compact ? LANES : expanded ? lanes : LANES;
              const shown = Math.min(lanes, cap);
              const hidden = keys.map((_, i) => segs.filter((s) => s.lane >= cap && s.col <= i && i < s.col + s.span).length);
              const more = !compact && (expanded ? lanes > LANES : hidden.some((n) => n > 0));
              const rows = `${compact ? 28 : 34}px ${shown ? `repeat(${shown}, auto) ` : ''}${more || (compact && hidden.some((n) => n > 0)) ? 'auto ' : ''}1fr`;
              return (
                <div key={keys[0]} className={`relative grid grid-cols-7 ${compact ? 'min-h-[60px]' : 'min-h-[118px]'} ${
                  w < 5 ? 'border-b border-tm-line' : ''}`} style={{ gridTemplateRows: rows }}>
                  {weeks[w].map((d, i) => {
                    const key = keys[i];
                    const count = byDay.get(key)?.length ?? 0;
                    const outside = d.getMonth() !== cursor.getMonth();
                    const isToday = key === todayKey;
                    const picked1 = compact && key === sel;
                    return (
                      <div key={key} style={{ gridColumn: i + 1, gridRow: '1 / -1' }}
                        onClick={(e) => {
                          if (compact) setPicked(key);
                          else if (e.target === e.currentTarget) openNew(key);
                        }}
                        {...(compact ? {
                          role: 'button', tabIndex: 0, 'aria-pressed': picked1,
                          'aria-label': `${d.getMonth() + 1}월 ${d.getDate()}일${count ? ` 일정 ${count}건` : ''}`,
                          onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPicked(key); } },
                        } : {})}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (overKey !== key) setOverKey(key);
                        }}
                        onDragLeave={() => setOverKey((k) => (k === key ? null : k))}
                        onDrop={(e) => dropAt(key, e)}
                        className={`group cursor-pointer p-2 transition-colors duration-150 max-[640px]:px-1 max-[640px]:pt-1
                                    ${i < 6 ? 'border-r border-tm-line' : ''}
                                    ${overKey === key || picked1
                                      ? 'bg-tm-tint shadow-[inset_0_0_0_2px_rgb(var(--tm-blue))]'
                                      : outside ? 'bg-tm-bg/60 hover:bg-tm-tint/60' : 'hover:bg-tm-tint/60'}`}>
                        <div className="pointer-events-none flex items-center justify-between max-[640px]:justify-center">
                          <span className={`grid h-6 min-w-6 place-items-center rounded-full px-1 text-[13px] tabular-nums ${
                            isToday ? 'bg-tm-blue font-bold text-white'
                              : outside ? 'font-semibold text-tm-edge'
                                : d.getDay() === 0 ? 'font-bold text-tm-red-deep' : d.getDay() === 6 ? 'font-bold text-tm-blue'
                                  : 'font-semibold text-tm-ink'}`}>
                            {d.getDate()}
                          </span>
                          <button type="button" onClick={(e) => { e.stopPropagation(); openNew(key); }}
                            aria-label={`${d.getMonth() + 1}월 ${d.getDate()}일에 일정 올리기`}
                            className="pointer-events-auto grid h-6 w-6 place-items-center rounded-md text-tm-sub opacity-0 transition
                                       hover:bg-tm-card hover:text-tm-blue focus-visible:opacity-100 group-hover:opacity-100 max-[640px]:hidden">
                            <IconPlus size={15} />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {segs.filter((s) => s.lane < cap).map((s) => {
                    const { ev } = s;
                    const p = PAINT[kindOf(ev.kind).color];
                    const round = `${s.fromBefore ? 'rounded-l-none' : ''} ${s.toAfter ? 'rounded-r-none' : ''}`;
                    const place = { gridColumn: `${s.col + 1} / span ${s.span}`, gridRow: s.lane + 2 };
                    if (compact) {
                      return (
                        <span key={ev.id} aria-hidden style={{ ...place, backgroundColor: p.solid }}
                          className={`pointer-events-none z-[1] my-[1.5px] block h-[5px] rounded-full ${round} ${
                            s.fromBefore ? '' : 'ml-1'} ${s.toAfter ? '' : 'mr-1'}`} />
                      );
                    }
                    const at = ev.startTime && ev.end <= ev.start ? ev.startTime : null;
                    return (
                      <button key={ev.id} type="button" onClick={() => openEdit(ev)}
                        title={`${whenLabel(ev)} · ${ev.title}${ev.place ? ` · ${ev.place}` : ''} · 다른 날로 끌어다 놓으면 옮깁니다`}
                        draggable
                        onDragStart={(e) => {
                          e.stopPropagation();
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', ev.id);
                          const r = e.currentTarget.getBoundingClientRect();
                          const grabbed = Math.min(s.span - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * s.span)));
                          setDrag({ id: ev.id, toStart: daysBetween(keys[s.col + grabbed], ev.start) });
                        }}
                        onDragEnd={() => { setDrag(null); setOverKey(null); }}
                        style={{ ...place, backgroundColor: p.bg, boxShadow: s.fromBefore ? undefined : `inset 3px 0 0 ${p.solid}` }}
                        className={`z-[1] my-[2px] flex min-w-0 items-center rounded-md py-1 pl-2.5 pr-1.5 text-left text-[13px] leading-[1.35]
                                    transition-[filter] hover:brightness-95 [@media(pointer:coarse)]:py-[7px]
                                    ${s.fromBefore ? 'ml-0' : 'ml-1.5'} ${s.toAfter ? 'mr-0' : 'mr-1.5'} ${round}
                                    ${drag ? 'pointer-events-none' : ''} ${drag?.id === ev.id ? 'opacity-40' : ''}`}>
                        <span className="truncate font-semibold text-tm-ink">
                          {s.fromBefore && <span aria-hidden className="mr-0.5 text-tm-sub">‹</span>}
                          {at && <span className="mr-1 font-bold tabular-nums">{at}</span>}
                          {ev.title}
                        </span>
                      </button>
                    );
                  })}

                  {compact && hidden.map((n, i) => n > 0 && (
                    <span key={`m${i}`} aria-hidden style={{ gridColumn: i + 1, gridRow: shown + 2 }}
                      className="pointer-events-none z-[1] block pb-1 text-center text-[12px] font-bold leading-none text-tm-sub">+{n}</span>
                  ))}
                  {more && (expanded ? (
                    <button type="button" style={{ gridColumn: '1 / span 7', gridRow: shown + 2 }} aria-expanded onClick={() => setOpenWeek(null)}
                      className="z-[1] mx-1.5 mb-1 justify-self-start rounded-md px-1.5 py-0.5 text-[12.5px] font-semibold text-tm-sub transition-colors hover:bg-tm-card hover:text-tm-blue">
                      접기
                    </button>
                  ) : hidden.map((n, i) => n > 0 && (
                    <button key={`m${i}`} type="button" style={{ gridColumn: i + 1, gridRow: shown + 2 }} aria-expanded={false}
                      aria-label={`${weeks[w][i].getMonth() + 1}월 ${weeks[w][i].getDate()}일 일정 ${n}건 더 보기`}
                      onClick={() => setOpenWeek(w)}
                      className="z-[1] mx-1.5 mb-1 justify-self-start rounded-md px-1.5 py-0.5 text-[12.5px] font-semibold text-tm-sub transition-colors hover:bg-tm-card hover:text-tm-blue">
                      +{n}건 더
                    </button>
                  )))}
                </div>
              );
            })}
          </div>

          {/* 범례 */}
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 px-1">
            {EVENT_KINDS.map((k) => (
              <span key={k.id} className="inline-flex items-center gap-2 text-[13.5px] font-semibold text-tm-sub">
                <Swatch color={k.color} />
                {k.label}
              </span>
            ))}
          </div>

          {compact && (
            <section aria-label={`${selDate.getMonth() + 1}월 ${selDate.getDate()}일 일정`} className={`mt-3 ${tmCard}`}>
              <div className="flex items-center gap-2 border-b border-tm-line py-2 pl-4 pr-2">
                <h3 className="text-[16px] font-extrabold tabular-nums text-tm-deep">
                  {selDate.getMonth() + 1}월 {selDate.getDate()}일 ({WEEKDAY[selDate.getDay()]})
                </h3>
                <span className={tmCount}>{selItems.length}</span>
                <button type="button" onClick={() => openNew(sel)} className={`ml-auto ${tmGhostBtn} max-[720px]:hidden`}>
                  <IconPlus size={16} />
                  일정 올리기
                </button>
              </div>
              {selItems.length === 0
                ? <p className="px-4 py-5 text-center text-[14px] font-semibold text-tm-sub">이날 일정이 없습니다</p>
                : <ul>{selItems.map(row)}</ul>}
            </section>
          )}
        </div>

        <section aria-label="다가오는 일정" className={tmCard}>
          <div className="flex items-center gap-2 border-b border-tm-line px-4 py-3">
            <h3 className="text-[16px] font-extrabold text-tm-deep">다가오는 일정</h3>
            <span className={tmCount}>{upcoming.length}</span>
          </div>
          {upcoming.length === 0 ? (
            <p className="px-4 py-8 text-center text-[14.5px] font-semibold leading-[1.7] text-tm-sub">
              올라온 일정이 없습니다.<br />달력의 날짜를 눌러 첫 일정을 올려 보세요.
            </p>
          ) : <ul>{upcoming.map(row)}</ul>}
        </section>
      </div>
      </div>

      {editing && (
        <EventDialog key={editing.ev?.id ?? 'new'} initial={editing.text} existing={editing.ev} members={members}
          nameOf={nameOf}
          canRemove={!!editing.ev && (admin || editing.ev.author === me)}
          onSave={save} onRemove={() => { if (editing.ev) void remove(editing.ev); }} onClose={() => setEditing(null)} />
      )}
      {confirmNode}
    </>
  );
}

function EventDialog({ initial, existing, members, nameOf, canRemove, onSave, onRemove, onClose }: {
  initial: EventText;
  existing: TeamEvent | null;
  members: { id: string; name: string; active?: boolean }[];
  nameOf(id: string | null): string;
  canRemove: boolean;
  onSave(text: EventText): void;
  onRemove(): void;
  onClose(): void;
}) {
  const formId = useId();
  const [text, setText] = useState<EventText>(initial);
  const allDay = text.startTime === null;
  const set = (p: Partial<EventText>) => setText((t) => ({ ...t, ...p }));

  const people = useMemo(() => {
    const known = members.filter((m) => m.active !== false || text.people.includes(m.id)).map((m) => ({ id: m.id, name: m.name }));
    const gone = text.people.filter((id) => !members.some((m) => m.id === id)).map((id) => ({ id, name: '떠난 팀원' }));
    return [...known, ...gone];
  }, [members, text.people]);
  const toggle = (id: string) => set({ people: text.people.includes(id) ? text.people.filter((x) => x !== id) : [...text.people, id] });

  const title = text.title.trim();
  const badTime = !allDay && !!text.endTime && text.start === text.end && text.endTime < (text.startTime ?? '');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title || !text.start || badTime) return;
    onSave({
      ...text, title, place: text.place.trim(), note: text.note.trim(),
      end: text.end && text.end >= text.start ? text.end : text.start,
      endTime: allDay ? null : text.endTime || null,
    });
  };

  return (
    <Modal title={existing ? '일정 고치기' : '일정 올리기'}
      sub={existing ? `${nameOf(existing.author)} 님이 올림` : '올리면 팀원 모두의 팀 일정 달력에 보입니다'}
      onClose={onClose}
      foot={
        <>
          {existing && canRemove && <button type="button" onClick={onRemove} className={tmGhostDanger}>지우기</button>}
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={tmBtn}>취소</button>
          <button type="submit" form={formId} disabled={!title || !text.start || badTime} className={tmBtnPrimary}>{existing ? '저장' : '올리기'}</button>
        </>
      }>
      <form id={formId} onSubmit={submit} className="flex flex-col gap-4">
        <div>
          <label htmlFor={`${formId}-t`} className={tmLabel}>제목</label>
          <input id={`${formId}-t`} autoFocus value={text.title} maxLength={EVENT_TITLE_MAX} onChange={(e) => set({ title: e.target.value })}
            placeholder="예: 주간 회의, 전시회 참가, 연차" className={tmInput} />
        </div>
        <div className="grid gap-4 min-[560px]:grid-cols-3">
          <div>
            <label htmlFor={`${formId}-k`} className={tmLabel}>종류</label>
            <select id={`${formId}-k`} value={text.kind} onChange={(e) => set({ kind: e.target.value as EventKind })} className={`${tmSelect} w-full`}>
              {EVENT_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={`${formId}-s`} className={tmLabel}>시작하는 날</label>
            <input id={`${formId}-s`} type="date" required value={text.start} className={tmInput}
              onChange={(e) => set({ start: e.target.value, end: text.end < e.target.value || text.end === text.start ? e.target.value : text.end })} />
          </div>
          <div>
            <label htmlFor={`${formId}-e`} className={tmLabel}>끝나는 날</label>
            <input id={`${formId}-e`} type="date" value={text.end} min={text.start} onChange={(e) => set({ end: e.target.value || text.start })} className={tmInput} />
          </div>
        </div>
        <div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-[15px] font-semibold text-tm-ink">
            <input type="checkbox" checked={allDay} className="h-[18px] w-[18px] accent-[rgb(var(--tm-blue))]"
              onChange={(e) => set(e.target.checked ? { startTime: null, endTime: null } : { startTime: '10:00', endTime: '11:00' })} />
            하루 종일
          </label>
          {!allDay && (
            <div className="mt-3 grid grid-cols-2 gap-4">
              <div>
                <label htmlFor={`${formId}-st`} className={tmLabel}>시작 시각</label>
                <input id={`${formId}-st`} type="time" required value={text.startTime ?? ''} onChange={(e) => set({ startTime: e.target.value || '10:00' })} className={tmInput} />
              </div>
              <div>
                <label htmlFor={`${formId}-et`} className={tmLabel}>끝 시각</label>
                <input id={`${formId}-et`} type="time" value={text.endTime ?? ''} onChange={(e) => set({ endTime: e.target.value || null })} className={tmInput} />
              </div>
              {badTime && <p className="col-span-2 -mt-2 text-[13.5px] font-semibold text-tm-red-deep">끝 시각이 시작 시각보다 앞섭니다</p>}
            </div>
          )}
        </div>
        <div>
          <label htmlFor={`${formId}-p`} className={tmLabel}>장소</label>
          <input id={`${formId}-p`} value={text.place} maxLength={EVENT_PLACE_MAX} onChange={(e) => set({ place: e.target.value })}
            placeholder="회의실, 주소, 화상 회의 주소" className={tmInput} />
        </div>
        <div>
          <p className={tmLabel}>함께하는 팀원 <span className="font-semibold text-tm-sub">고르지 않으면 팀 전체 일정</span></p>
          <div className="flex flex-wrap gap-2">
            {people.map((p) => {
              const on = text.people.includes(p.id);
              return (
                <button key={p.id} type="button" aria-pressed={on} onClick={() => toggle(p.id)}
                  className={`inline-flex h-10 items-center gap-2 rounded-full border pl-1.5 pr-3.5 text-[14.5px] font-semibold transition-colors duration-150
                              ${on ? 'border-tm-blue bg-tm-tint text-tm-deep' : 'border-tm-line bg-tm-card text-tm-ink hover:border-tm-edge'}`}>
                  <Avatar id={p.id} size={26} />
                  {p.name}
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <label htmlFor={`${formId}-n`} className={tmLabel}>메모</label>
          <textarea id={`${formId}-n`} rows={3} value={text.note} maxLength={EVENT_NOTE_MAX} onChange={(e) => set({ note: e.target.value })}
            placeholder="준비물, 안건, 연락처처럼 함께 알아야 할 것" className={tmTextarea} />
        </div>
      </form>
    </Modal>
  );
}
