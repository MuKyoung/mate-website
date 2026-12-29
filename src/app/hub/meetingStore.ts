'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { StoreOptions, SyncState } from './store';
import { localUpload, teamFileUrl, uploadTeamFile } from './blogStore';
import { useRowSync, useTablesExist } from './remote';
import { isRemote, sb } from './supabase';

/**
 * 회의록(문서 > 회의록, 2026-11-29) - 팀이 함께 보는 회의 기록. 회의한 날 · 시각 · 장소 · 참석자를 칸으로 두고
 * 안건 · 논의 · 결정 · 할 일은 위키와 같은 마크다운 본문에 적는다. 회의록 화면(Meetings.tsx)을 열 때만 받는다.
 *
 *   · Supabase 모드: 표 tm_meetings (supabase/taskmanager.sql 의 '회의록' 블록). 표가 아직 없으면 missing 을 세우고 읽지 않는다.
 *   · 브라우저 저장 모드: 이 브라우저(localStorage)에 둔다 - 시험용.
 *
 * 승인된 팀원은 모두 읽고 쓰고 고친다(회의록은 여럿이 보탠다). 지우기는 쓴 사람과 관리자.
 */

export interface Meeting {
  id: string;
  title: string;
  /** 회의한 날 YYYY-MM-DD */
  date: string;
  /** 시작 시각 HH:MM - 정하지 않았으면 null */
  time: string | null;
  /** 장소 · 화상 회의 주소 */
  place: string;
  /** 참석한 팀원(Member.id) */
  attendees: string[];
  /** 팀 밖에서 온 사람 - 이름을 쉼표로 */
  guests: string;
  /** 위키와 같은 마크다운 */
  body: string;
  author: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

/** 쓰기 화면이 보내는 칸 */
export type MeetingText = Pick<Meeting, 'title' | 'date' | 'time' | 'place' | 'attendees' | 'guests' | 'body'>;

export interface MeetingStore {
  ready: boolean;
  /** Supabase 모드 - 회의록 표가 아직 없다(SQL 을 아직 돌리지 않았다) */
  missing: boolean;
  loadError: string | null;
  sync: SyncState;
  meetings: Meeting[];
  create(author: string, text: MeetingText): Meeting;
  update(id: string, text: Partial<MeetingText>, by: string): void;
  remove(id: string): void;
  /** 그림 · 파일을 올리고 본문에 넣을 주소를 돌려준다 */
  upload(file: File): Promise<string>;
  /** tmfile: 주소 → 볼 수 있는 주소 */
  fileUrl(src: string): Promise<string>;
  reload(): Promise<void>;
}

export const MEETING_TITLE_MAX = 200;
export const MEETING_PLACE_MAX = 200;
export const MEETING_GUESTS_MAX = 500;

const newId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID() : `mt${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

/** 같은 사람은 한 번만 */
const cleanPeople = (ids: string[]) => Array.from(new Set(ids.filter(Boolean))).slice(0, 100);

function build(author: string, text: MeetingText): Meeting {
  const t = new Date().toISOString();
  return {
    id: newId(), ...text, attendees: cleanPeople(text.attendees),
    author, createdAt: t, updatedAt: t, updatedBy: author,
  };
}

/* ── 브라우저 저장 모드 ─────────────────────────────────── */

const KEY = 'mate.taskmanager.meetings.v1';

function readLocal(): Meeting[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as Meeting[]) : [];
  } catch {
    return [];
  }
}

const passThrough = async (src: string) => src;

function useLocalMeetingStore(): MeetingStore {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setMeetings(readLocal());
    setReady(true);
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) setMeetings(readLocal());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const change = useCallback((fn: (list: Meeting[]) => Meeting[]) => {
    setMeetings((prev) => {
      const next = fn(prev);
      try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
      } catch { /* 저장이 막혀 있어도 화면은 계속 동작해야 한다 */ }
      return next;
    });
  }, []);

  return useMemo<MeetingStore>(() => ({
    ready, missing: false, loadError: null, sync: 'idle', meetings,
    create: (author, text) => {
      const m = build(author, text);
      change((list) => [m, ...list]);
      return m;
    },
    update: (id, text, by) => change((list) => list.map((m) => (m.id === id
      ? { ...m, ...text, ...(text.attendees ? { attendees: cleanPeople(text.attendees) } : {}), updatedAt: new Date().toISOString(), updatedBy: by }
      : m))),
    remove: (id) => change((list) => list.filter((m) => m.id !== id)),
    upload: localUpload,
    fileUrl: passThrough,
    reload: async () => setMeetings(readLocal()),
  }), [ready, meetings, change]);
}

/* ── Supabase 모드 ────────────────────────────────────── */

interface MeetingRow {
  id: string; title: string; held_on: string; held_time: string | null; place: string;
  attendees: string[]; guests: string; body: string;
  author: string | null; updated_by: string | null; created_at: string; updated_at: string;
}

/** 실시간 알림에서 빠진 칸(바뀌지 않은 긴 본문 · 참석자)은 undefined 로 둔다 - 화면에 있던 값이 남는다 */
const fromRow = (r: MeetingRow): Meeting => ({
  id: r.id, title: r.title, date: r.held_on,
  time: r.held_time ? r.held_time.slice(0, 5) : null,
  place: r.place,
  attendees: r.attendees === undefined ? (undefined as unknown as string[]) : (r.attendees ?? []),
  guests: r.guests, body: r.body,
  author: r.author ?? null, createdAt: r.created_at, updatedAt: r.updated_at, updatedBy: r.updated_by ?? null,
});

/** 글 칸만 보낸다 - 쓴 사람 · 고친 사람 · 시각은 DB 가 적는다 */
function toRow(p: Partial<Meeting>): Partial<MeetingRow> {
  const r: Partial<MeetingRow> = {};
  if (p.title !== undefined) r.title = p.title;
  if (p.date !== undefined) r.held_on = p.date;
  if (p.time !== undefined) r.held_time = p.time;
  if (p.place !== undefined) r.place = p.place;
  if (p.attendees !== undefined) r.attendees = p.attendees;
  if (p.guests !== undefined) r.guests = p.guests;
  if (p.body !== undefined) r.body = p.body;
  return r;
}

/** 회의록 표가 있는가 - 모듈 수준에 두어 useTablesExist 가 한 번만 묻게 한다 */
const meetingProbe = () => [sb().from('tm_meetings').select('id').limit(1)];

const uploadMeetingFile = (file: File) => uploadTeamFile('meetings', file);

/** 떠난 팀원을 비우는 것은 회의록의 고친 시각을 바꾸지 않는다(tm_meetings_guard) */
const MEETING_FRESH = { light: ['author', 'updated_by'] };

function useRemoteMeetingStore(opts: StoreOptions): MeetingStore {
  const exists = useTablesExist(meetingProbe);
  const { items, ready, sync, loadError, eng } = useRowSync<Meeting, MeetingRow>({
    table: 'tm_meetings', fromRow, toRow, onError: opts.onError, disabled: exists !== true, fresh: MEETING_FRESH,
    texts: {
      gone: '그사이 지워진 회의록이라 고친 내용을 저장하지 못했습니다.',
      createFail: ({ title }) => `'${title}' 회의록을 올리지 못했습니다. 서버가 받아 주지 않아 목록에서 뺐습니다.`,
    },
  });

  const create = useCallback<MeetingStore['create']>((author, text) => {
    const m = build(author, text);
    eng.create(m, { id: m.id, ...toRow(m) });
    return m;
  }, [eng]);

  // 저장 단추로만 고치므로 모으지 않고 바로 보낸다
  const update = useCallback<MeetingStore['update']>((id, text, by) => {
    eng.patch(id, {
      ...text, ...(text.attendees ? { attendees: cleanPeople(text.attendees) } : {}),
      updatedAt: new Date().toISOString(), updatedBy: by,
    }, true);
  }, [eng]);

  const remove = useCallback<MeetingStore['remove']>((id) => eng.remove([id], id), [eng]);
  const reload = useCallback(async () => {
    await eng.reload();
  }, [eng]);

  return {
    ready: exists === false || (exists === true && ready),
    missing: exists === false,
    loadError, sync, meetings: items,
    create, update, remove, upload: uploadMeetingFile, fileUrl: teamFileUrl, reload,
  };
}

/** 키가 있으면 Supabase, 없으면 이 브라우저 - 빌드할 때 정해지므로 훅 순서는 바뀌지 않는다 */
export const useMeetingStore: (opts: StoreOptions) => MeetingStore = isRemote
  ? useRemoteMeetingStore
  : () => useLocalMeetingStore();
