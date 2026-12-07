'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { StoreOptions, SyncState } from './store';
import { useRowSync, useTablesExist } from './remote';
import { isRemote, sb } from './supabase';
import type { TaskColor } from './types';

/**
 * 팀 일정(팀 > 팀 일정, 2026-12-07) - 팀이 함께 보는 일정 캘린더. 회의 · 행사 · 휴가 · 외근 · 납품처럼 '언제 무슨 일이 있는지'만 적는다.
 * 업무(작업)는 업무 캘린더에 그대로 두고, 여기에는 섞지 않는다 - 둘이 한 달력에 겹치면 헷갈린다는 피드백에서 나왔다.
 * 팀 일정 화면(Schedule.tsx)을 열 때만 받는다.
 *
 *   · Supabase 모드: 표 tm_events (supabase/taskmanager.sql 의 '팀 일정' 블록). 표가 아직 없으면 missing 을 세우고 읽지 않는다.
 *   · 브라우저 저장 모드: 이 브라우저(localStorage)에 둔다 - 시험용.
 *
 * 승인된 팀원은 모두 읽고 올리고 고친다. 지우기는 올린 사람과 관리자.
 */

export type EventKind = 'meeting' | 'event' | 'leave' | 'out' | 'due' | 'etc';

/** 종류 - 색은 사람 · 라벨 색과 같은 팔레트(빨강 · 호박색 · 초록은 급함 · 임박 · 끝남의 뜻이라 쓰지 않는다) */
export const EVENT_KINDS: { id: EventKind; label: string; color: TaskColor }[] = [
  { id: 'meeting', label: '회의', color: 'blue' },
  { id: 'event', label: '행사', color: 'violet' },
  { id: 'leave', label: '휴가 · 부재', color: 'teal' },
  { id: 'out', label: '외근 · 출장', color: 'sky' },
  { id: 'due', label: '납품 · 마감', color: 'pink' },
  { id: 'etc', label: '기타', color: 'gray' },
];
export const kindOf = (id: string) => EVENT_KINDS.find((k) => k.id === id) ?? EVENT_KINDS[EVENT_KINDS.length - 1];

export interface TeamEvent {
  id: string;
  title: string;
  kind: EventKind;
  /** 시작하는 날 YYYY-MM-DD */
  start: string;
  /** 끝나는 날 YYYY-MM-DD - 하루짜리는 시작하는 날과 같다 */
  end: string;
  /** 시작 · 끝 시각 HH:MM - 하루 종일이면 null */
  startTime: string | null;
  endTime: string | null;
  /** 장소 · 화상 회의 주소 */
  place: string;
  /** 함께하는 팀원(Member.id) - 비우면 팀 전체 */
  people: string[];
  note: string;
  author: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

/** 쓰기 창이 보내는 칸 */
export type EventText = Pick<TeamEvent, 'title' | 'kind' | 'start' | 'end' | 'startTime' | 'endTime' | 'place' | 'people' | 'note'>;

export interface ScheduleStore {
  ready: boolean;
  /** Supabase 모드 - 팀 일정 표가 아직 없다(SQL 을 아직 돌리지 않았다) */
  missing: boolean;
  loadError: string | null;
  sync: SyncState;
  events: TeamEvent[];
  create(author: string, text: EventText): TeamEvent;
  update(id: string, text: Partial<EventText>, by: string): void;
  remove(id: string): void;
  reload(): Promise<void>;
}

export const EVENT_TITLE_MAX = 120;
export const EVENT_PLACE_MAX = 200;
export const EVENT_NOTE_MAX = 2000;

const newId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID() : `ev${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

/** 같은 사람은 한 번만 */
const cleanPeople = (ids: string[]) => Array.from(new Set(ids.filter(Boolean))).slice(0, 100);

/** 끝나는 날이 시작하는 날보다 앞서지 않게, 시각은 하루 종일이면 둘 다 비운다 */
function tidy<T extends Partial<EventText>>(text: T): T {
  const out = { ...text };
  if (out.start && out.end && out.end < out.start) out.end = out.start;
  if (out.startTime === null) out.endTime = null;
  if (out.people) out.people = cleanPeople(out.people);
  return out;
}

function build(author: string, text: EventText): TeamEvent {
  const t = new Date().toISOString();
  return { id: newId(), ...tidy(text), author, createdAt: t, updatedAt: t, updatedBy: author };
}

/* ── 브라우저 저장 모드 ─────────────────────────────────── */

const KEY = 'mate.taskmanager.events.v1';

function readLocal(): TeamEvent[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as TeamEvent[]) : [];
  } catch {
    return [];
  }
}

function useLocalScheduleStore(): ScheduleStore {
  const [events, setEvents] = useState<TeamEvent[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setEvents(readLocal());
    setReady(true);
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) setEvents(readLocal());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const change = useCallback((fn: (list: TeamEvent[]) => TeamEvent[]) => {
    setEvents((prev) => {
      const next = fn(prev);
      try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
      } catch { /* 저장이 막혀 있어도 화면은 계속 동작해야 한다 */ }
      return next;
    });
  }, []);

  return useMemo<ScheduleStore>(() => ({
    ready, missing: false, loadError: null, sync: 'idle', events,
    create: (author, text) => {
      const ev = build(author, text);
      change((list) => [...list, ev]);
      return ev;
    },
    update: (id, text, by) => change((list) => list.map((ev) => (ev.id === id
      ? { ...ev, ...tidy({ ...text, start: text.start ?? ev.start, end: text.end ?? ev.end }), updatedAt: new Date().toISOString(), updatedBy: by }
      : ev))),
    remove: (id) => change((list) => list.filter((ev) => ev.id !== id)),
    reload: async () => setEvents(readLocal()),
  }), [ready, events, change]);
}

/* ── Supabase 모드 ────────────────────────────────────── */

interface EventRow {
  id: string; title: string; kind: string; start_date: string; end_date: string;
  start_time: string | null; end_time: string | null; place: string; people: string[]; note: string;
  author: string | null; updated_by: string | null; created_at: string; updated_at: string;
}

/** 실시간 알림에서 빠진 칸(바뀌지 않은 긴 메모 · 사람)은 undefined 로 둔다 - 화면에 있던 값이 남는다 */
const fromRow = (r: EventRow): TeamEvent => ({
  id: r.id, title: r.title, kind: kindOf(r.kind).id,
  start: r.start_date, end: r.end_date,
  startTime: r.start_time ? r.start_time.slice(0, 5) : null,
  endTime: r.end_time ? r.end_time.slice(0, 5) : null,
  place: r.place,
  people: r.people === undefined ? (undefined as unknown as string[]) : (r.people ?? []),
  note: r.note,
  author: r.author ?? null, createdAt: r.created_at, updatedAt: r.updated_at, updatedBy: r.updated_by ?? null,
});

/** 글 칸만 보낸다 - 올린 사람 · 고친 사람 · 시각은 DB 가 적는다 */
function toRow(p: Partial<TeamEvent>): Partial<EventRow> {
  const r: Partial<EventRow> = {};
  if (p.title !== undefined) r.title = p.title;
  if (p.kind !== undefined) r.kind = p.kind;
  if (p.start !== undefined) r.start_date = p.start;
  if (p.end !== undefined) r.end_date = p.end;
  if (p.startTime !== undefined) r.start_time = p.startTime;
  if (p.endTime !== undefined) r.end_time = p.endTime;
  if (p.place !== undefined) r.place = p.place;
  if (p.people !== undefined) r.people = p.people;
  if (p.note !== undefined) r.note = p.note;
  return r;
}

/** 팀 일정 표가 있는가 - 모듈 수준에 두어 useTablesExist 가 한 번만 묻게 한다 */
const eventProbe = () => [sb().from('tm_events').select('id').limit(1)];

function useRemoteScheduleStore(opts: StoreOptions): ScheduleStore {
  const exists = useTablesExist(eventProbe);
  const { items, ready, sync, loadError, eng } = useRowSync<TeamEvent, EventRow>({
    table: 'tm_events', fromRow, toRow, onError: opts.onError, disabled: exists !== true,
    texts: {
      gone: '그사이 지워진 일정이라 고친 내용을 저장하지 못했습니다.',
      createFail: ({ title }) => `'${title}' 일정을 올리지 못했습니다. 서버가 받아 주지 않아 달력에서 뺐습니다.`,
    },
  });

  const create = useCallback<ScheduleStore['create']>((author, text) => {
    const ev = build(author, text);
    eng.create(ev, { id: ev.id, ...toRow(ev) });
    return ev;
  }, [eng]);

  // 저장 단추 · 끌어 옮기기로만 고치므로 모으지 않고 바로 보낸다
  const update = useCallback<ScheduleStore['update']>((id, text, by) => {
    const cur = eng.items.find((ev) => ev.id === id);
    eng.patch(id, {
      ...tidy({ ...text, start: text.start ?? cur?.start, end: text.end ?? cur?.end }),
      updatedAt: new Date().toISOString(), updatedBy: by,
    } as Partial<TeamEvent>, true);
  }, [eng]);

  const remove = useCallback<ScheduleStore['remove']>((id) => eng.remove([id], id), [eng]);
  const reload = useCallback(async () => {
    await eng.reload();
  }, [eng]);

  return {
    ready: exists === false || (exists === true && ready),
    missing: exists === false,
    loadError, sync, events: items,
    create, update, remove, reload,
  };
}

/** 키가 있으면 Supabase, 없으면 이 브라우저 - 빌드할 때 정해지므로 훅 순서는 바뀌지 않는다 */
export const useScheduleStore: (opts: StoreOptions) => ScheduleStore = isRemote
  ? useRemoteScheduleStore
  : () => useLocalScheduleStore();
