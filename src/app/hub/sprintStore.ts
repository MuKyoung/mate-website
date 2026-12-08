'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { StoreOptions, SyncState } from './store';
import { useRowSync, useTablesExist } from './remote';
import { isRemote, sb } from './supabase';
import { localISO } from './types';

/**
 * 스프린트(2026-12-08) - 백로그 탭에서 만들고, 해야 할 업무를 넣은 뒤 시작한다. 진행 중인 스프린트가 있으면
 * 보드 탭은 그 스프린트의 업무만 보인다. 업무 쪽은 tm_tasks.sprint_id 로 스프린트를 가리킨다.
 *
 *   · Supabase 모드: 표 tm_sprints (supabase/taskmanager.sql 의 '스프린트' 블록). 표가 아직 없으면 missing 을 세우고 읽지 않는다.
 *   · 브라우저 저장 모드: 이 브라우저(localStorage)에 둔다 - 시험용.
 *
 * 영역 하나에서 동시에 진행하는 스프린트는 하나(영역을 정하지 않은 스프린트도 하나). 승인된 팀원은 모두 만들고 고치며,
 * 지우기는 만든 사람과 관리자.
 */

export type SprintState = 'planned' | 'active' | 'closed';

export interface Sprint {
  id: string;
  name: string;
  /** 스프린트 목표 */
  goal: string;
  /** 영역(Domain.id) - 그 영역 화면에서 만든 스프린트. 모든 작업 화면에서 만들면 null */
  domain: string | null;
  /** 시작 · 종료 날짜 YYYY-MM-DD(종료 날도 스프린트 안) */
  start: string;
  end: string;
  state: SprintState;
  /** 스프린트 칸의 순서 - 작을수록 위 */
  order: number;
  author: string | null;
  startedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 만들기 · 고치기 창이 보내는 칸 */
export type SprintText = Pick<Sprint, 'name' | 'goal' | 'domain' | 'start' | 'end'>;
export type SprintPatch = Partial<Pick<Sprint, 'name' | 'goal' | 'start' | 'end' | 'state' | 'order' | 'startedAt' | 'closedAt'>>;

export interface SprintStore {
  ready: boolean;
  /** Supabase 모드 - 스프린트 표가 아직 없다(SQL 을 아직 돌리지 않았다) */
  missing: boolean;
  loadError: string | null;
  sync: SyncState;
  sprints: Sprint[];
  create(author: string, text: SprintText): Sprint;
  update(id: string, patch: SprintPatch): void;
  remove(id: string): void;
}

export const SPRINT_NAME_MAX = 60;
export const SPRINT_GOAL_MAX = 1000;
/** 기간 고르기 - 주 단위. 0 은 날짜를 직접 고른 것 */
export const SPRINT_WEEKS = [1, 2, 3, 4] as const;

/* ── 날짜 ── */

export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return localISO(new Date(y, m - 1, d + n));
}

/** 두 날 사이 날 수(같은 날이면 0) */
export function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/** 시작 날 + n 주 → 종료 날(그날까지 스프린트) */
export const sprintEnd = (start: string, weeks: number) => addDays(start, weeks * 7 - 1);

/** 기간이 꼭 n 주이면 n, 아니면 0(직접 고른 날짜) */
export function sprintWeeks(start: string, end: string): number {
  const days = daysBetween(start, end) + 1;
  return days > 0 && days % 7 === 0 ? days / 7 : 0;
}

/** 'M/D' */
export const shortDate = (iso: string) => {
  const [, m, d] = iso.split('-').map(Number);
  return `${m}/${d}`;
};

/** 기간 글 - '12/8 ~ 12/21 · 2주' */
export function sprintSpan(s: Pick<Sprint, 'start' | 'end'>): string {
  const w = sprintWeeks(s.start, s.end);
  return `${shortDate(s.start)} ~ ${shortDate(s.end)}${w ? ` · ${w}주` : ` · ${daysBetween(s.start, s.end) + 1}일`}`;
}

/** 아직 끝나지 않은 스프린트(계획 · 진행) */
export const isOpen = (s: Pick<Sprint, 'state'>) => s.state !== 'closed';

/** 이 화면(영역)에 속한 스프린트 - 영역 화면은 그 영역 것과 영역 없는 것, 그 밖의 화면은 전부 */
export const sprintInScope = (s: Pick<Sprint, 'domain'>, domain: string | null) => !domain || !s.domain || s.domain === domain;

/* ── 저장 ── */

const newId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID() : `sp${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

/** 종료 날이 시작 날보다 앞서지 않게, 이름 · 목표 길이를 넘지 않게 */
function tidy<T extends SprintPatch>(p: T, cur?: Pick<Sprint, 'start' | 'end'>): T {
  const out = { ...p };
  const start = out.start ?? cur?.start;
  const end = out.end ?? cur?.end;
  if (start && end && end < start) out.end = start;
  if (out.name !== undefined) out.name = out.name.slice(0, SPRINT_NAME_MAX);
  if (out.goal !== undefined) out.goal = out.goal.slice(0, SPRINT_GOAL_MAX);
  return out;
}

function build(author: string, text: SprintText, order: number): Sprint {
  const t = new Date().toISOString();
  return {
    id: newId(), ...tidy(text), domain: text.domain ?? null, state: 'planned', order,
    author, startedAt: null, closedAt: null, createdAt: t, updatedAt: t,
  };
}

const nextOrder = (list: Sprint[]) => (list.length ? Math.max(...list.map((s) => s.order)) + 1000 : 1000);

/* ── 브라우저 저장 모드 ─────────────────────────────────── */

const KEY = 'mate.taskmanager.sprints.v1';

function readLocal(): Sprint[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as Sprint[]) : [];
  } catch {
    return [];
  }
}

function useLocalSprintStore(): SprintStore {
  const [sprints, setSprints] = useState<Sprint[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setSprints(readLocal());
    setReady(true);
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) setSprints(readLocal());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const change = useCallback((fn: (list: Sprint[]) => Sprint[]) => {
    setSprints((prev) => {
      const next = fn(prev);
      try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
      } catch { /* 저장이 막혀 있어도 화면은 계속 동작해야 한다 */ }
      return next;
    });
  }, []);

  return useMemo<SprintStore>(() => ({
    ready, missing: false, loadError: null, sync: 'idle', sprints,
    create: (author, text) => {
      const sp = build(author, text, nextOrder(sprints));
      change((list) => [...list, sp]);
      return sp;
    },
    update: (id, patch) => change((list) => list.map((s) => (s.id === id
      ? { ...s, ...tidy(patch, s), updatedAt: new Date().toISOString() } : s))),
    remove: (id) => change((list) => list.filter((s) => s.id !== id)),
  }), [ready, sprints, change]);
}

/* ── Supabase 모드 ────────────────────────────────────── */

interface SprintRow {
  id: string; name: string; goal: string; domain: string | null;
  start_date: string; end_date: string; state: string; sort: number;
  author: string | null; started_at: string | null; closed_at: string | null;
  created_at: string; updated_at: string;
}

const STATES: SprintState[] = ['planned', 'active', 'closed'];

const fromRow = (r: SprintRow): Sprint => ({
  id: r.id, name: r.name, goal: r.goal ?? '', domain: r.domain ?? null,
  start: r.start_date, end: r.end_date,
  state: STATES.find((s) => s === r.state) ?? 'planned',
  order: r.sort, author: r.author ?? null,
  startedAt: r.started_at ?? null, closedAt: r.closed_at ?? null,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

/** 바뀐 칸만 - 만든 사람 · 시각은 DB 가 적는다 */
function toRow(p: Partial<Sprint>): Partial<SprintRow> {
  const r: Partial<SprintRow> = {};
  if (p.name !== undefined) r.name = p.name;
  if (p.goal !== undefined) r.goal = p.goal;
  if (p.domain !== undefined) r.domain = p.domain;
  if (p.start !== undefined) r.start_date = p.start;
  if (p.end !== undefined) r.end_date = p.end;
  if (p.state !== undefined) r.state = p.state;
  if (p.order !== undefined) r.sort = p.order;
  if (p.startedAt !== undefined) r.started_at = p.startedAt;
  if (p.closedAt !== undefined) r.closed_at = p.closedAt;
  return r;
}

/** 스프린트 표가 있는가 - 모듈 수준에 두어 useTablesExist 가 한 번만 묻게 한다 */
const tableProbe = () => [sb().from('tm_sprints').select('id').limit(1)];

function useRemoteSprintStore(opts: StoreOptions): SprintStore {
  const exists = useTablesExist(tableProbe);
  const { items, ready, sync, loadError, eng } = useRowSync<Sprint, SprintRow>({
    table: 'tm_sprints', fromRow, toRow, onError: opts.onError, disabled: exists !== true,
    texts: {
      gone: '그사이 지워진 스프린트라 고친 내용을 저장하지 못했습니다.',
      createFail: ({ name }) => `'${name}' 스프린트를 만들지 못했습니다. 서버가 받아 주지 않아 목록에서 뺐습니다.`,
    },
  });

  const create = useCallback<SprintStore['create']>((author, text) => {
    const sp = build(author, text, nextOrder(eng.items));
    eng.create(sp, { id: sp.id, ...toRow(sp) });
    return sp;
  }, [eng]);

  // 창의 저장 단추 · 시작 · 완료로만 고치므로 모으지 않고 바로 보낸다
  const update = useCallback<SprintStore['update']>((id, patch) => {
    const cur = eng.items.find((s) => s.id === id);
    eng.patch(id, { ...tidy(patch, cur), updatedAt: new Date().toISOString() } as Partial<Sprint>, true);
  }, [eng]);

  const remove = useCallback<SprintStore['remove']>((id) => eng.remove([id], id), [eng]);

  return {
    ready: exists === false || (exists === true && ready),
    missing: exists === false,
    loadError, sync, sprints: items,
    create, update, remove,
  };
}

/** 키가 있으면 Supabase, 없으면 이 브라우저 - 빌드할 때 정해지므로 훅 순서는 바뀌지 않는다 */
export const useSprintStore: (opts: StoreOptions) => SprintStore = isRemote
  ? useRemoteSprintStore
  : () => useLocalSprintStore();
