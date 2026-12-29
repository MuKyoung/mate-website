'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LOCAL_ME_KEY, LOCAL_TASKS_KEY, isUntouchedSample, type Store, type StoreOptions, type SyncState } from './store';
import { LOCAL_DOCS_KEY, isUntouchedSampleDoc, type DocStore, type SaveResult } from './docStore';
import { byOrder, defaultDomain, nextOrder, type DomainStore } from './domainStore';
import type { ColorStore } from './colorStore';
import type { MemoStore } from './memoStore';
import { readRowCache, writeRowCache } from './rowCache';
import {
  PENDING_KEY, colorFromRow, colorToRow, docCommentFromRow, docCommentToRow, docFromRow, docToRow, docVersionFromRow, domainFromRow, domainToRow, isMissingTable,
  memoFromRow, memoToRow, sb, taskFromRow, taskToRow,
  type ColorRow, type DocCommentRow, type DocRow, type DocVersionRow, type DomainRow, type MemoRow, type TaskRow,
} from './supabase';
import { DEFAULT_DOMAINS, type ColorPick, type Doc, type DocComment, type Domain, type Memo, type Task } from './types';

/*
 * Supabase 저장소 - 작업 · 문서를 팀이 함께 쓴다. 개인 메모는 쓴 사람만 읽고 쓴다(표의 RLS).
 *
 * 화면은 먼저 바꾸고(누르는 즉시 반영) 서버에는 뒤에서 보낸다.
 *   · 글자를 칠 때마다 보내지 않는다 - 한 줄에 대해 0.45초 동안 모아 한 번에 보낸다.
 *   · 한 줄에 대한 요청은 차례대로 보낸다(앞 요청이 끝나야 다음). 만들기 전에 고치기가 먼저 닿지 않게.
 *   · 다른 사람이 고친 것은 실시간(Realtime)으로 받는다. 내가 아직 보내는 중인 칸은 덮지 않는다.
 *   · 연결 문제로 못 보낸 것은 화면에 그대로 두고 다시 보낸다(연결이 돌아올 때 · 탭으로 돌아올 때 · 잠시 뒤).
 *   · 서버가 거절한 것(권한 · 규칙)은 알리고 서버의 내용으로 화면을 다시 맞춘다.
 *   · 본문이 긴 표(문서 · 블로그 글 · 회의록)는 다시 읽을 때 고친 시각만 먼저 보고 바뀐 줄만 받는다(fresh). 받은 줄은
 *     이 브라우저에 두어(rowCache.ts) Hub 를 새로 열 때도 바뀐 것만 받는다 - 탭으로 돌아올 때마다 위키 전체(5MB 넘음)를 받던 것을 줄였다.
 */

type Entity = { id: string };
type Change<R> = { eventType: 'INSERT' | 'UPDATE' | 'DELETE'; new: R; old: Partial<R>; errors?: string[] | null };
type DbError = { message?: string; code?: string };
type Read<R> = { rows: R[] | null; error: DbError | null };
type Result = { error: DbError | null; status?: number };
/** ok 됐다 · retry 연결 문제라 다시 보낸다 · gone 고칠 줄이 서버에 없다 · fail 서버가 거절했다 */
type Outcome = 'ok' | 'retry' | 'gone' | 'fail';

interface SyncOptions<T, R> {
  table: string;
  fromRow(r: R): T;
  toRow(p: Partial<T>): Partial<R>;
  /** gone = 다른 곳에서 지운 줄에 보내지 못한 고침이 있었다, createFail = 서버가 새 줄을 받지 않았다 */
  texts: { gone: string; createFail(item: T): string };
  onError?(text: string): void;
  /** 참이면 붙지 않는다(읽지도 듣지도 않는다) - 표가 아직 없을 때. 거짓이 되면 그때 붙는다 */
  disabled?: boolean;
  /**
   * 있으면 바뀐 줄만 받는다. 줄이 바뀌면 updated_at 도 바뀌는 표에만 쓴다(DB 트리거가 적는다).
   * light 는 updated_at 을 그대로 둔 채 바뀔 수 있는 짧은 칸 - 고친 시각과 함께 늘 새로 읽는다
   */
  fresh?: { light: string[] };
}

interface SyncView<T> {
  items: T[];
  sync: SyncState;
  ready: boolean;
  /** 처음 목록을 읽지 못했다(빈 목록과 구별한다). 한 번 읽은 뒤의 실패로는 생기지 않는다 */
  loadError: string | null;
  /** 다른 곳에서 지워 화면에서 뺀 줄 → 보내지 못한 고침이 있었는가. 같은 줄이 되살아나면 빠진다 */
  deleted: ReadonlyMap<string, boolean>;
}

const MISSING = 'Supabase 에 Hub 표가 없습니다. supabase/taskmanager.sql 을 실행해 주세요.';
const LOAD_FAIL = '목록을 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.';
/** 연결 문제 알림 - 다 보내고 나면 화면이 이 알림을 거둔다 */
export const RETRY = '서버에 닿지 않아 아직 저장하지 못했습니다. 연결되면 저절로 다시 보냅니다.';
const FAIL_RESYNCED = '저장하지 못했습니다. 서버가 받아 주지 않아 화면을 저장된 내용으로 되돌렸습니다.';
const FAIL_UNSENT = '저장하지 못했습니다. 서버가 받아 주지 않았고 화면도 다시 맞추지 못했습니다. 새로고침해 주세요.';

/** 목록을 한 번에 읽는 줄 수 - Supabase Data API 의 기본 상한(Max rows)이 1000 이다 */
const PAGE = 1000;
/** 바뀐 줄을 id 로 받을 때 한 번에 묻는 수 - 주소가 너무 길어지지 않게 */
const PICK = 100;
/** 바뀐 줄만 받는 표는 읽기를 겹치지 않고 차례로 한다 - 답이 오지 않는 연결에 다음 읽기가 막히지 않게 끊는 시간 */
const READ_WAIT = 120_000;

/** 고친 줄이 0개 - 그사이 누가 지웠다 */
const GONE = 'TM_GONE';
/** 새 줄이 아직 서버에 없다 - 고치기를 보내지 않고 만들기 뒤로 미룬다 */
const WAIT: Result = { error: { code: '', message: 'waiting for insert' }, status: 0 };

function outcomeOf(res: Result | null): Outcome {
  if (!res) return 'retry';
  const { error, status = 0 } = res;
  if (!error) return 'ok';
  if (error.code === GONE) return 'gone';
  // 코드 없음 · 상태 0 은 요청이 서버에 닿지 않은 것. 401 은 잠에서 깬 직후 만료된 로그인(곧 새로 받는다)
  if (!error.code || error.code.startsWith('PGRST00') || [0, 401, 408, 429, 502, 503, 504].includes(status)) return 'retry';
  return 'fail';
}

const NONE: ReadonlyMap<string, boolean> = new Map();

const stampOf = (r: unknown) => (r as { updated_at?: unknown } | undefined)?.updated_at;
/** 가진 줄이 서버의 것과 같은 판인가 */
const sameStamp = (have: unknown, mark: unknown) => stampOf(have) !== undefined && stampOf(have) === stampOf(mark);
const differs = (a: unknown, b: unknown, cols: string[]) =>
  cols.some((k) => (a as Record<string, unknown>)[k] !== (b as Record<string, unknown>)[k]);

/** 답이 오지 않으면 READ_WAIT 뒤에 끊는다 */
async function timed<X>(ask: (s: AbortSignal) => PromiseLike<X>): Promise<X> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), READ_WAIT);
  try {
    return await ask(ctl.signal);
  } finally {
    clearTimeout(timer);
  }
}

class RowSync<T extends Entity, R extends Entity> {
  items: T[] = [];
  /** 서버에 아직 확정되지 않은 칸 - 실시간으로 온 값이 이 칸을 덮지 않는다 */
  private dirty = new Map<string, Set<string>>();
  /** 묶어 보내려고 기다리는 칸 */
  private queued = new Map<string, Partial<T>>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private chains = new Map<string, Promise<void>>();
  /** 만들었지만 아직 서버에 들어가지 않은 줄 - 목록을 다시 읽어도 지우지 않는다 */
  private creating = new Set<string>();
  /** 지웠지만 아직 서버에서 지워지지 않은 줄 - 목록을 다시 읽어도 되살리지 않는다 */
  private removing = new Set<string>();
  private inflight = 0;
  /** 연결 문제로 못 보내 다시 보낼 고치기 - 칸 값은 queued 에 그대로 있다 */
  private failed = new Set<string>();
  /** 연결 문제로 못 넣은 새 줄 · 못 지운 줄 - 다시 보낼 때 부른다 */
  private redo = new Map<string, () => void>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private tries = 0;
  /** 연결 문제를 이미 알렸는가 - 다시 보낼 때마다 알리지 않는다 */
  private warned = false;
  /** 서버가 거절한 뒤 화면을 아직 서버와 다시 맞추지 못했다 */
  private stale = false;
  private loaded = false;
  /** 화면에 붙어 있는가 - 떨어진 뒤에는 다시 보내기를 잡지 않는다 */
  private live = false;
  /** 줄이 바뀐 차례 - 다시 읽는 사이에 실시간 · 만들기 · 지우기로 바뀐 줄을 옛 목록으로 덮지 않는다 */
  private tick = 0;
  private touched = new Map<string, number>();
  private deleted = new Map<string, boolean>();
  /** 칸마다 그 값을 마지막으로 실어 보낸 요청의 차례 - 앞 요청이 늦게 끝나도 뒤 요청이 실어 간 값을 옛 값으로 덮지 않는다 */
  private sentSeq = new Map<string, Record<string, number>>();
  private seq = 0;
  /** 한 줄의 저장이 끝나기를 기다리는 쪽(whenSettled) - 그사이 가장 나빴던 결과를 돌려준다. 쓰지 않으면 비어 있다 */
  private waiters = new Map<string, { worst: SaveResult; done: ((r: SaveResult) => void)[] }>();
  /** 서버에서 받은 그대로의 줄(보내는 중인 칸을 섞지 않는다) - fresh 표만. 고친 시각이 같으면 다시 받지 않고 이것을 쓴다 */
  private known = new Map<string, R>();
  /** 이 브라우저에 두는 자리(사람 · 표). null 이면 아직 열어 보지 않았다 */
  private scope: string | null = null;
  private reading: Promise<boolean> | null = null;
  private next: { quiet: boolean; done: Promise<boolean> } | null = null;

  constructor(
    public opt: SyncOptions<T, R>,
    private emit: (s: Partial<SyncView<T>>) => void,
  ) {}

  private set(items: T[]) {
    this.items = items;
    this.emit({ items });
  }

  private touch(id: string) {
    this.tick += 1;
    this.touched.set(id, this.tick);
  }

  /** 지워졌다고 알린 줄이 되살아났다(되돌리기 등) */
  private revive(id: string) {
    if (this.deleted.delete(id)) this.emit({ deleted: new Map(this.deleted) });
  }

  /** 저장 상태 - 못 보낸 것이 남아 있으면 error, 보내는 중이면 saving */
  private status() {
    const sync: SyncState = this.failed.size || this.redo.size || this.stale ? 'error' : this.busy() ? 'saving' : 'idle';
    this.emit({ sync });
  }

  private withLocal(server: T, local: T | undefined): T {
    if (!local) return server;
    const d = this.dirty.get(server.id);
    const merged = { ...server } as Record<string, unknown>;
    const mine = local as Record<string, unknown>;
    // 실시간 알림에서 빠진 칸(긴 본문은 바뀌지 않았으면 Postgres 가 싣지 않는다 - TOAST)은 화면의 값을 둔다
    Object.keys(mine).forEach((k) => { if (merged[k] === undefined) merged[k] = mine[k]; });
    d?.forEach((k) => { merged[k] = mine[k]; });
    return merged as T;
  }

  private merge(server: T) {
    this.touch(server.id);
    this.revive(server.id);
    const i = this.items.findIndex((x) => x.id === server.id);
    if (i < 0) {
      this.set([...this.items, server]);
      return;
    }
    const next = this.items.slice();
    next[i] = this.withLocal(server, this.items[i]);
    this.set(next);
  }

  /** 서버 목록을 다시 읽는다. quiet 면 실패해도 알리지 않는다(뒤에서 저절로 읽을 때). 읽었으면 참 */
  reload(quiet = false): Promise<boolean> {
    if (!this.opt.fresh) return this.load(quiet);
    // 앞의 읽기가 끝나야 무엇이 바뀌었는지 안다 - 그 뒤에 한 번만 더 읽고, 기다리는 동안 온 것은 그 한 번에 묶는다
    if (!this.reading) {
      const p = this.load(quiet).finally(() => { this.reading = null; });
      this.reading = p;
      return p;
    }
    if (this.next) {
      this.next.quiet = this.next.quiet && quiet;
      return this.next.done;
    }
    const next = { quiet, done: Promise.resolve(false) };
    next.done = this.reading.then(() => {
      this.next = null;
      return this.reload(next.quiet);
    });
    this.next = next;
    return next.done;
  }

  /** 표를 끝까지 읽는다. 한 번에 PAGE 줄까지만 온다 - 덜 읽은 줄을 지워진 것으로 보지 않게 id 순으로 나눠 읽는다 */
  private async pages(cols: string): Promise<Read<R>> {
    const all: R[] = [];
    for (;;) {
      const after = all.length ? all[all.length - 1].id : null;
      const q = sb().from(this.opt.table).select(cols);
      const page = (after ? q.gt('id', after) : q).order('id').limit(PAGE);
      const res = await (this.opt.fresh ? timed((s) => page.abortSignal(s)) : page);
      if (res.error || !res.data) return { rows: null, error: res.error };
      all.push(...(res.data as unknown as R[]));
      if (res.data.length < PAGE) return { rows: all, error: null };
    }
  }

  /** 바뀐 줄만 받아 온전한 목록을 만든다 - 고친 시각을 모두 읽어 가진 줄과 견주고, 다른 줄만 본문째 받는다 */
  private async readFresh(light: string[], from: number): Promise<Read<R>> {
    if (this.scope === null) await this.openCache();
    const base = new Map(this.known);
    const all = async () => {
      const got = await this.pages('*');
      if (got.rows) this.keep(got.rows, from, true);
      return got;
    };
    if (!base.size) return all();
    const marks = await this.pages(['id', 'updated_at', ...light].join(','));
    if (!marks.rows) return marks;
    const need = marks.rows.filter((m) => !sameStamp(base.get(m.id), m)).map((m) => m.id);
    if (need.length > PICK && need.length * 2 > marks.rows.length) return all();
    const got = new Map<string, R>();
    for (let i = 0; i < need.length; i += PICK) {
      const ids = need.slice(i, i + PICK);
      const res = await timed((s) => sb().from(this.opt.table).select('*').in('id', ids).abortSignal(s));
      if (res.error || !res.data) return { rows: null, error: res.error };
      (res.data as R[]).forEach((r) => got.set(r.id, r));
    }
    // 표에 칸이 늘거나 줄었으면 가진 줄은 옛 모양이다 - 모두 새로 받는다
    const [fresh] = got.values();
    const [old] = base.values();
    if (fresh && Object.keys(fresh).length !== Object.keys(old).length) return all();
    const rows: R[] = [];
    marks.rows.forEach((m) => {
      const news = got.get(m.id);
      const have = base.get(m.id);
      if (news) rows.push(news);
      // 고친 시각을 읽은 뒤 지워져 오지 않은 줄은 뺀다
      else if (have && sameStamp(have, m)) rows.push(differs(have, m, light) ? { ...have, ...m } : have);
    });
    this.keep(rows, from, false);
    return { rows, error: null };
  }

  /** 이 브라우저에 둔 줄을 꺼낸다 */
  private async openCache() {
    const { data } = await sb().auth.getSession();
    const uid = data.session?.user.id;
    if (!uid) return;
    this.scope = `${uid}|${this.opt.table}`;
    (await readRowCache<R>(this.scope)).forEach((r) => { if (!this.known.has(r.id)) this.known.set(r.id, r); });
  }

  /** 읽은 목록을 가진 줄로 삼는다. 읽는 사이 실시간으로 온 줄(from 뒤에 바뀐 줄)은 온 것을 그대로 둔다 */
  private keep(rows: R[], from: number, full: boolean) {
    const late = (id: string) => (this.touched.get(id) ?? 0) > from;
    const before = this.known;
    const after = new Map<string, R>();
    rows.forEach((r) => { if (!late(r.id)) after.set(r.id, r); });
    before.forEach((r, id) => { if (late(id)) after.set(id, r); });
    this.known = after;
    if (this.scope === null) return;
    void writeRowCache(
      this.scope,
      [...after.values()].filter((r) => full || before.get(r.id) !== r),
      [...before.keys()].filter((id) => !after.has(id)),
      full,
    );
  }

  /** 한 줄을 가진 줄로 삼는다. null 이면 잊는다 - 다음에 읽을 때 그 줄만 다시 받는다 */
  private note(id: string, row: R | null) {
    if (!this.opt.fresh) return;
    if (row) this.known.set(id, row);
    else this.known.delete(id);
    if (this.scope !== null) void writeRowCache(this.scope, row ? [row] : [], row ? [] : [id]);
  }

  /** 실시간으로 온 줄이 온전한가 - 바뀌지 않은 긴 본문은 빠져서 오고(TOAST), 너무 큰 줄은 긴 칸이 잘려 온다 */
  private whole(c: Change<R>) {
    const [any] = this.known.values();
    const like = this.known.get(c.new.id) ?? any;
    if (!like || c.errors?.length) return false;
    const got = c.new as Record<string, unknown>;
    const cols = Object.keys(like);
    return cols.length === Object.keys(got).length && cols.every((k) => got[k] !== undefined);
  }

  private async load(quiet: boolean): Promise<boolean> {
    const from = this.tick;
    let rows: R[] | null = null;
    let error: DbError | null = null;
    try {
      ({ rows, error } = await (this.opt.fresh ? this.readFresh(this.opt.fresh.light, from) : this.pages('*')));
    } catch (e) {
      error = { message: e instanceof Error ? e.message : String(e) };
    }
    if (error || !rows) {
      const text = isMissingTable(error) ? MISSING : LOAD_FAIL;
      if (!quiet) this.opt.onError?.(text);
      // 한 번 읽은 목록은 잠깐의 끊김으로 지우지 않는다 - 처음 읽기에 실패했을 때만 '불러오지 못함'
      this.emit(this.loaded ? { ready: true } : { ready: true, loadError: text });
      if (this.stale || !this.loaded) this.later();
      return false;
    }
    const byId = new Map(this.items.map((x) => [x.id, x]));
    const since = (id: string) => (this.touched.get(id) ?? 0) > from;
    const server: T[] = [];
    let revived = false;
    rows.forEach((r) => {
      const x = this.opt.fromRow(r);
      const local = byId.get(x.id);
      // 지우는 중이거나 읽는 사이 지워진 줄은 되살리지 않는다
      if (this.removing.has(x.id) || (!local && since(x.id))) return;
      if (this.deleted.delete(x.id)) revived = true;
      // 읽는 사이 실시간으로 더 새 값이 왔으면 그것을 둔다
      server.push(local && since(x.id) ? local : this.withLocal(x, local));
    });
    const ids = new Set(server.map((x) => x.id));
    const keep: T[] = [];
    const lost: string[] = [];
    this.items.forEach((x) => {
      if (ids.has(x.id)) return;
      // 아직 서버에 들어가는 중이거나 읽는 사이 생긴 줄은 남긴다. 나머지는 다른 곳에서 지운 것
      if (this.creating.has(x.id) || since(x.id)) keep.push(x);
      else lost.push(x.id);
    });
    this.set([...keep, ...server]);
    if (revived) this.emit({ deleted: new Map(this.deleted) });
    if (lost.length) this.gone(lost);
    this.loaded = true;
    this.stale = false;
    this.tries = 0;
    this.emit({ ready: true, loadError: null });
    this.status();
    return true;
  }

  /** 다른 곳에서 지운 줄을 화면에서 빼고, 그 줄에 걸린 저장은 버린다(지워진 줄에 다시 보내지 않는다) */
  private gone(ids: string[]) {
    const drop = new Set(ids);
    let unsaved = false;
    ids.forEach((id) => {
      const had = this.dirty.has(id) || this.queued.has(id);
      if (had) unsaved = true;
      const t = this.timers.get(id);
      if (t) clearTimeout(t);
      this.timers.delete(id);
      this.queued.delete(id);
      this.dirty.delete(id);
      this.sentSeq.delete(id);
      this.failed.delete(id);
      this.redo.delete(id);
      this.creating.delete(id);
      this.deleted.set(id, had);
    });
    this.set(this.items.filter((x) => !drop.has(x.id)));
    this.emit({ deleted: new Map(this.deleted) });
    if (unsaved) this.opt.onError?.(this.opt.texts.gone);
    this.status();
  }

  private onChange(c: Change<R>) {
    if (c.eventType === 'DELETE') {
      const id = c.old?.id;
      if (!id) return;
      this.touch(id);
      this.note(id, null);
      if (this.items.some((x) => x.id === id)) this.gone([id]);
      return;
    }
    this.note(c.new.id, this.whole(c) ? c.new : null);
    const item = this.opt.fromRow(c.new);
    if (this.removing.has(item.id)) return;
    // 칸이 빠진 알림인데 화면에 없는 줄이면 채울 값이 없다 - 목록을 다시 읽어 온전한 줄을 받는다
    if (Object.values(item).some((v) => v === undefined) && !this.items.some((x) => x.id === item.id)) {
      void this.reload(true);
      return;
    }
    this.merge(item);
  }

  /** 한 줄에 대한 요청을 앞 요청 뒤에 잇는다. failText 는 서버가 거절했을 때의 알림(없으면 기본 문구) */
  private run(id: string, job: () => PromiseLike<Result>, after?: (o: Outcome) => void, failText?: string): Promise<void> {
    this.inflight += 1;
    this.status();
    const prev = this.chains.get(id) ?? Promise.resolve();
    const p = prev.then(async () => {
      let res: Result | null = null;
      try {
        res = await job();
      } catch {
        res = null;
      }
      const o = outcomeOf(res);
      after?.(o);
      this.inflight -= 1;
      if (o === 'ok') {
        this.tries = 0;
      } else if (o === 'retry') {
        if (!this.warned) this.opt.onError?.(RETRY);
        this.warned = true;
        this.later();
      } else if (o === 'fail') {
        this.stale = true;
        void this.reload(true).then((ok) => {
          this.opt.onError?.(failText ?? (ok ? FAIL_RESYNCED : FAIL_UNSENT));
          // 기다리는 쪽에는 서버 목록으로 되돌린 뒤에 알린다 - 그쪽의 자세한 알림이 마지막에 남게
          this.settleWaiters(id, 'fail', p);
        });
      }
      if (!this.failed.size && !this.redo.size) this.warned = false;
      this.status();
      if (o === 'ok' || o === 'gone') this.settleWaiters(id, o, p);
    });
    this.chains.set(id, p);
    void p.then(() => {
      if (this.chains.get(id) === p) this.chains.delete(id);
    });
    return p;
  }

  /** id 줄에 아직 보낼 것 · 보내는 중인 것이 남았는가(except = 지금 끝난 요청) */
  private pending(id: string, except?: Promise<void>) {
    const chain = this.chains.get(id);
    return (!!chain && chain !== except) || this.queued.has(id) || this.timers.has(id)
      || this.failed.has(id) || this.redo.has(id) || this.creating.has(id);
  }

  /**
   * id 줄의 고치기 · 만들기 · 지우기가 서버에서 끝나면 결과를 알린다. 연결 문제로 다시 보내는 동안은 기다리고,
   * 그사이 한 번이라도 거절당했으면 fail. 보낼 것이 없으면 바로 ok
   */
  whenSettled(id: string): Promise<SaveResult> {
    if (!this.pending(id)) return Promise.resolve('ok');
    return new Promise((resolve) => {
      const w = this.waiters.get(id) ?? { worst: 'ok' as SaveResult, done: [] };
      w.done.push(resolve);
      this.waiters.set(id, w);
    });
  }

  private settleWaiters(id: string, o: Outcome, finished?: Promise<void>) {
    const w = this.waiters.get(id);
    if (!w) return;
    if (o === 'fail') w.worst = 'fail';
    else if (o === 'gone' && w.worst !== 'fail') w.worst = 'gone';
    if (o === 'retry' || this.pending(id, finished)) return;
    this.waiters.delete(id);
    w.done.forEach((f) => f(w.worst));
  }

  /** 잠시 뒤 다시 보낸다 - 2초에서 시작해 30초까지 늘린다 */
  private later() {
    if (!this.live || this.retryTimer) return;
    const wait = Math.min(30000, 2000 * 2 ** this.tries);
    this.tries = Math.min(this.tries + 1, 10);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.retryNow();
    }, wait);
  }

  /** 못 보낸 것을 지금 다시 보낸다. reload 면 서버 목록도 다시 읽는다 */
  private retryNow(reload = this.stale || !this.loaded) {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const again = [...this.redo.values()];
    this.redo.clear();
    again.forEach((f) => f());
    [...this.failed].forEach((id) => this.flush(id));
    if (reload) void this.reload(true);
  }

  /** 보낸 칸을 확정한다. seq 를 주면 뒤 요청이 같은 칸을 실어 간 경우는 그 요청이 끝날 때까지 둔다 */
  private settle(id: string, sent: Partial<T>, seq?: number) {
    const d = this.dirty.get(id);
    if (!d) return;
    const again = this.queued.get(id);
    const last = this.sentSeq.get(id);
    Object.keys(sent).forEach((k) => {
      if ((!again || !(k in again)) && (seq === undefined || last?.[k] === seq)) d.delete(k);
    });
    if (d.size === 0) this.dirty.delete(id);
  }

  /** 연결 문제로 못 보낸 칸을 다시 기다리게 둔다. 그 뒤에 고친 값이나 뒤 요청이 실어 간 값이 있으면 그것이 이긴다 */
  private requeue(id: string, sent: Partial<T>, seq: number) {
    if (!this.items.some((x) => x.id === id)) {
      this.settle(id, sent);
      return;
    }
    const queued = this.queued.get(id) ?? {};
    const last = this.sentSeq.get(id);
    const back = Object.fromEntries(
      Object.entries(sent).filter(([k]) => last?.[k] === seq && !(k in queued)),
    ) as Partial<T>;
    if (Object.keys(back).length === 0) return;
    this.queued.set(id, { ...back, ...queued });
    this.failed.add(id);
  }

  private flush(id: string) {
    const t = this.timers.get(id);
    if (t) {
      clearTimeout(t);
      this.timers.delete(id);
    }
    const sent = this.queued.get(id);
    if (!sent) {
      this.failed.delete(id);
      return;
    }
    this.queued.delete(id);
    const row = this.opt.toRow(sent);
    if (Object.keys(row).length === 0) {
      this.failed.delete(id);
      this.settle(id, sent);
      this.status();
      return;
    }
    const table = this.opt.table;
    const seq = ++this.seq;
    const last = this.sentSeq.get(id) ?? {};
    Object.keys(sent).forEach((k) => { last[k] = seq; });
    this.sentSeq.set(id, last);
    void this.run(id, async () => {
      // 새 줄이 아직 서버에 없다(만들기를 다시 보내는 중) - 만들기 뒤에 같이 보낸다
      if (this.creating.has(id)) return WAIT;
      // 고친 줄이 0개면 그사이 누가 지운 것이다 - 성공으로 넘기지 않는다
      const res = await sb().from(table).update(row as Record<string, unknown>).eq('id', id).select('id');
      if (!res.error && !res.data?.length) return { error: { code: GONE, message: 'row not found' }, status: res.status };
      return res;
    }, (o) => {
      if (o === 'retry') {
        this.requeue(id, sent, seq);
        return;
      }
      // 앞 요청에서 못 보내 다시 기다리는 칸이 남아 있으면 다시 보낼 목록에서 빼지 않는다
      if (!this.queued.has(id)) this.failed.delete(id);
      if (o === 'gone' && this.items.some((x) => x.id === id)) this.gone([id]);
      else this.settle(id, sent, seq);
    });
  }

  /** 기다리는 것을 모두 보내고, 보낸 것이 끝날 때까지 기다린다(로그아웃 전에) */
  async flushAll() {
    this.retryNow(false);
    [...this.queued.keys()].forEach((id) => this.flush(id));
    await Promise.all([...this.chains.values()]);
  }

  busy() {
    return this.inflight > 0 || this.queued.size > 0 || this.redo.size > 0;
  }

  /** 화면을 바로 바꾸고 서버에는 모아서(또는 바로) 보낸다 */
  patch(id: string, p: Partial<T>, immediate = false) {
    this.set(this.items.map((x) => (x.id === id ? { ...x, ...p } : x)));
    const d = this.dirty.get(id) ?? new Set<string>();
    Object.keys(p).forEach((k) => d.add(k));
    this.dirty.set(id, d);
    this.queued.set(id, { ...(this.queued.get(id) ?? {}), ...p });
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    if (immediate) {
      this.flush(id);
    } else {
      this.timers.set(id, setTimeout(() => this.flush(id), 450));
      this.status();
    }
  }

  /**
   * 새 줄. upsert 는 되돌리기(지운 것 되살리기)에 쓴다. again 이면 같은 id 로 다시 보내는 것이다 -
   * 앞서 보낸 것이 실은 들어갔으면(중복 키) 그 줄을 읽어 와 두 번 생기지 않게 한다
   */
  create(item: T, row: Partial<R> & Entity, upsert = false, again = false) {
    this.creating.add(item.id);
    this.removing.delete(item.id);
    this.redo.delete(item.id);
    this.touch(item.id);
    this.revive(item.id);
    this.set([item, ...this.items.filter((x) => x.id !== item.id)]);
    this.insert(item, row, upsert, again);
  }

  /** again = 다시 보내기. 앞서 보낸 것이 실은 들어갔는데 답만 못 받았으면 이미 있는 줄을 읽어 온다 */
  private insert(item: T, row: Partial<R> & Entity, upsert: boolean, again: boolean) {
    const table = this.opt.table;
    void this.run(item.id, async () => {
      const q = sb().from(table);
      let res = await (upsert ? q.upsert(row) : q.insert(row)).select('*').single();
      if (again && res.error?.code === '23505') res = await sb().from(table).select('*').eq('id', item.id).single();
      // 그사이 지웠으면 화면에 되살리지 않는다
      if (!res.error && !this.removing.has(item.id)) {
        this.note(item.id, res.data as R);
        this.merge(this.opt.fromRow(res.data as R));
      }
      return res;
    }, (o) => {
      // 연결 문제면 화면에 둔 채 다시 넣는다. 그 줄의 고치기는 넣은 뒤로 미뤄진다
      if (o === 'retry' && !this.removing.has(item.id)) {
        this.redo.set(item.id, () => this.insert(item, row, upsert, true));
        return;
      }
      this.creating.delete(item.id);
      if (o === 'fail') this.set(this.items.filter((x) => x.id !== item.id));
    }, this.opt.texts.createFail(item));
  }

  /** ids 를 화면에서 지우고 서버에서는 rootId 한 줄만 지운다(문서의 아래 문서는 DB 가 함께 지운다) */
  remove(ids: string[], rootId: string) {
    ids.forEach((id) => {
      const t = this.timers.get(id);
      if (t) clearTimeout(t);
      this.timers.delete(id);
      this.queued.delete(id);
      this.dirty.delete(id);
      this.sentSeq.delete(id);
      this.failed.delete(id);
      this.redo.delete(id);
      this.creating.delete(id);
      this.removing.add(id);
      this.touch(id);
    });
    this.set(this.items.filter((x) => !ids.includes(x.id)));
    this.drop(ids, rootId);
  }

  private drop(ids: string[], rootId: string) {
    void this.run(rootId, () => sb().from(this.opt.table).delete().eq('id', rootId), (o) => {
      // 연결 문제면 화면에서 뺀 채로 두고 다시 지운다. 그사이 되돌리기로 되살렸으면 다시 지우지 않는다
      if (o === 'retry') {
        if (this.removing.has(rootId)) this.redo.set(rootId, () => this.drop(ids, rootId));
      } else ids.forEach((id) => this.removing.delete(id));
    });
  }

  /** 실시간 구독을 열고 처음 목록을 읽는다. 돌려주는 함수가 닫는다 */
  start() {
    this.live = true;
    const client = sb();
    // 이름이 같으면 realtime-js 가 닫히는 중인 옛 채널을 돌려준다 - 붙일 때마다 새 이름을 쓴다
    const channel = client
      .channel(`tm-${this.opt.table}-${Math.random().toString(36).slice(2, 10)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: this.opt.table }, (payload) => {
        this.onChange(payload as unknown as Change<R>);
      })
      // 다시 연결될 때마다 못 보낸 것을 보내고, 한 번 읽어 그동안 놓친 것을 메운다
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') this.retryNow(true);
      });
    void this.reload();

    // 탭을 떠날 때는 기다리는 저장을 보내고, 돌아오면 못 보낸 것을 보내고 다시 읽는다(노트북을 덮었다 열면 실시간이 끊겨 있을 수 있다)
    const onHide = () => {
      if (document.visibilityState === 'hidden') [...this.queued.keys()].forEach((id) => this.flush(id));
      else this.retryNow(this.stale || !this.loaded || !this.busy());
    };
    const onOnline = () => this.retryNow();
    const onLeave = (e: BeforeUnloadEvent) => {
      [...this.queued.keys()].forEach((id) => this.flush(id));
      if (this.busy()) e.preventDefault();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('online', onOnline);
    window.addEventListener('beforeunload', onLeave);
    return () => {
      this.live = false;
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = null;
      [...this.queued.keys()].forEach((id) => this.flush(id));
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('beforeunload', onLeave);
      void client.removeChannel(channel);
    };
  }
}

/** 표 하나를 화면 상태로 붙인다. 보고(reportRemote.ts)처럼 따로 받는 화면도 쓴다 */
export function useRowSync<T extends Entity, R extends Entity>(opt: SyncOptions<T, R>) {
  const [state, setState] = useState<SyncView<T>>({
    items: [], sync: 'idle', ready: false, loadError: null, deleted: NONE,
  });
  const ref = useRef<RowSync<T, R> | null>(null);
  if (!ref.current) ref.current = new RowSync<T, R>(opt, (s) => setState((prev) => ({ ...prev, ...s })));
  const eng = ref.current;
  // 알림 함수가 바뀌어도 엔진은 그대로 두고 설정만 갈아 끼운다
  eng.opt = opt;
  const off = !!opt.disabled;
  useEffect(() => (off ? undefined : eng.start()), [eng, off]);
  return { ...state, eng };
}

const noop = () => {};
/** 되돌리기 비교 - 담당자 목록처럼 배열인 칸은 내용으로 */
const same = (a: unknown, b: unknown) => (Array.isArray(a) && Array.isArray(b) ? a.join() === b.join() : a === b);
const keyNum = (key: string) => {
  const n = Number(key.split('-')[1]);
  return Number.isFinite(n) ? n : undefined;
};

/* ── 작업 ─────────────────────────────────────────────────── */

/** 상위 업무 칸(SQL 의 tm_tasks.parent_id) */
const parentProbe = () => [sb().from('tm_tasks').select('parent_id').limit(1)];
/** 나만 보기 · 참고자료 칸(SQL 의 tm_tasks.private · refs) */
const extrasProbe = () => [sb().from('tm_tasks').select('private,refs').limit(1)];
/** 마감 시각 칸(SQL 의 tm_tasks.due_time) */
const timeProbe = () => [sb().from('tm_tasks').select('due_time').limit(1)];
/** 담당자 여럿 칸(SQL 의 tm_tasks.assignees) */
const crewProbe = () => [sb().from('tm_tasks').select('assignees').limit(1)];
/** 스프린트(SQL 의 tm_sprints · tm_tasks.sprint_id) */
const sprintProbe = () => [sb().from('tm_tasks').select('sprint_id').limit(1), sb().from('tm_sprints').select('id').limit(1)];

/** 새 줄로 넣는 작업 - 상위 업무가 없으면 그 칸을 빼고 보낸다. 상위 업무 SQL 을 아직 돌리지 않은 DB 에서도 만들어지게.
    나만 보기 · 참고자료도 처음 값(공개 · 없음)이면 뺀다 */
const insertRow = (t: Task): Partial<TaskRow> => {
  const row = taskToRow(t);
  if (!row.parent_id) delete row.parent_id;
  if (!row.private) delete row.private;
  if (!t.refs?.length) delete row.refs;
  if (!row.due_time) delete row.due_time;
  if (!row.assignees?.length) delete row.assignees;
  if (!row.sprint_id) delete row.sprint_id;
  return row;
};

export function useRemoteTaskStore(opts: StoreOptions = {}): Store {
  /* 상위 · 하위 업무는 그 칸이 있을 때만 - 앱을 먼저 배포하고 SQL 을 나중에 돌려도 예전처럼 돈다 */
  const hierarchy = useTablesExist(parentProbe) === true;
  const extras = useTablesExist(extrasProbe) === true;
  const times = useTablesExist(timeProbe) === true;
  const crew = useTablesExist(crewProbe) === true;
  const sprints = useTablesExist(sprintProbe) === true;
  const { items, ready, sync, loadError, deleted, eng } = useRowSync<Task, TaskRow>({
    table: 'tm_tasks', fromRow: taskFromRow, toRow: taskToRow, onError: opts.onError,
    texts: {
      gone: '다른 팀원이 지운 작업이라 고치던 내용을 저장하지 못했습니다.',
      createFail: ({ title }) => `${title ? `'${title}' ` : '새 '}작업을 만들지 못했습니다. 서버가 받아 주지 않아 목록에서 뺐습니다.`,
    },
  });

  /* 되돌리기 - 마지막 한 동작(지우기 · 상태 옮기기 · 캘린더에서 마감일 옮기기)만 거꾸로 되돌린다.
     브라우저 저장 모드처럼 전체를 통째로 되돌리면 그 사이 다른 사람이 고친 것까지 지워진다.
     되돌릴 때 그 줄이 그 동작 직후 그대로인지 보고, 그사이 누가 바꿨으면 손대지 않는다. */
  const last = useRef<(() => boolean) | null>(null);
  const [undoState, setUndoState] = useState<{ label: string | null; seq: number }>({ label: null, seq: 0 });
  const push = useCallback((label: string, revert: () => boolean) => {
    last.current = revert;
    setUndoState((s) => ({ label, seq: s.seq + 1 }));
  }, []);
  const dropUndo = useCallback(() => {
    last.current = null;
    setUndoState((s) => (s.label === null ? s : { ...s, label: null }));
  }, []);
  const undo = useCallback(() => {
    const revert = last.current;
    dropUndo();
    return revert ? revert() : false;
  }, [dropUndo]);

  const create = useCallback<Store['create']>((input) => {
    const now = new Date().toISOString();
    const status = input.status ?? 'todo';
    // 새 작업은 그 상태 칸 맨 위로
    const column = eng.items.filter((t) => t.status === status);
    const top = column.length ? Math.min(...column.map((t) => t.order)) - 1000 : 1000;
    const task: Task = {
      id: crypto.randomUUID(),
      key: PENDING_KEY,
      title: input.title,
      description: input.description ?? '',
      status,
      priority: input.priority ?? 'normal',
      domain: input.domain ?? 'ops',
      assignee: input.assignee ?? null,
      start: input.start ?? null,
      due: input.due ?? null,
      // 마감 시각은 마감일이 있고 그 칸이 있는 DB 에서만
      dueTime: times && input.due ? input.dueTime ?? null : null,
      labels: input.labels ?? [],
      parentId: input.parentId ?? null,
      private: input.private ?? false,
      // 서버는 created_by 를 auth.uid() 로 채운다 - 받기 전에도 내 나만 보기 작업이 보이게 미리 적는다
      owner: input.owner ?? null,
      refs: input.refs ?? [],
      // 담당자 여럿 · 스프린트는 그 칸이 있는 DB 에서만
      assignees: crew ? input.assignees ?? [] : [],
      sprintId: sprints ? input.sprintId ?? null : null,
      order: top,
      createdAt: now,
      updatedAt: now,
    };
    eng.create(task, { id: task.id, ...insertRow(task) });
    return task;
  }, [eng, times, crew, sprints]);

  const update = useCallback<Store['update']>((id, given, undoLabel) => {
    // 마감 시각 칸이 없는 DB(SQL 전)에는 보내지 않는다 - 모르는 칸이 섞이면 그 저장이 통째로 실패한다
    const patch = { ...given };
    if (!times) delete patch.dueTime;
    if (!crew) delete patch.assignees;
    if (!sprints) delete patch.sprintId;
    if (!Object.keys(patch).length) return;
    const was = undoLabel ? eng.items.find((t) => t.id === id) : undefined;
    if (undoLabel && was) {
      const keys = Object.keys(patch) as (keyof Task)[];
      const back = Object.fromEntries(keys.map((k) => [k, was[k]])) as Partial<Task>;
      push(undoLabel, () => {
        // 그사이 다른 사람이 그 칸을 또 바꿨거나 지웠으면 되돌리지 않는다
        const cur = eng.items.find((t) => t.id === id);
        if (!cur || keys.some((k) => !same(cur[k], patch[k]))) return false;
        eng.patch(id, { ...back, updatedAt: new Date().toISOString() }, true);
        return true;
      });
    }
    eng.patch(id, { ...patch, updatedAt: new Date().toISOString() });
  }, [eng, push, times, crew, sprints]);

  const remove = useCallback<Store['remove']>((id) => {
    const gone = eng.items.find((t) => t.id === id);
    if (!gone) return;
    push(`'${gone.title || '작업'}' 삭제`, () => {
      // 그사이 누가 되살렸으면 두 번 만들지 않는다
      if (eng.items.some((t) => t.id === id)) return false;
      // 같은 번호로 되살린다 - 문서에 적어 둔 MATE-### 가 그대로 이어진다
      eng.create(gone, {
        id: gone.id, num: keyNum(gone.key), ...insertRow(gone), created_at: gone.createdAt,
      } as Partial<TaskRow> & { id: string }, true);
      return true;
    });
    eng.remove([id], id);
  }, [eng, push]);

  const move = useCallback<Store['move']>((id, status, beforeId) => {
    const moving = eng.items.find((t) => t.id === id);
    if (!moving) return;
    const column = eng.items
      .filter((t) => t.status === status && t.id !== id)
      .sort((a, b) => a.order - b.order);
    const at = beforeId ? column.findIndex((t) => t.id === beforeId) : column.length;
    const idx = at < 0 ? column.length : at;
    const prev = column[idx - 1];
    const next = column[idx];

    // 앞뒤 카드 사이 값 하나만 고친다 - 칸 전체에 번호를 다시 매기면 여러 줄을 보내야 한다
    let order = prev && next ? (prev.order + next.order) / 2 : prev ? prev.order + 1000 : next ? next.order - 1000 : 1000;
    if (prev && next && next.order - prev.order < 1e-6) {
      // 같은 자리에 수십 번 끼워 넣어 사이가 바닥나면 그때만 칸 전체를 다시 매긴다
      [...column.slice(0, idx), moving, ...column.slice(idx)].forEach((t, i) => {
        const o = (i + 1) * 1000;
        if (t.id === id) order = o;
        else if (t.order !== o) eng.patch(t.id, { order: o }, true);
      });
    }
    if (moving.status === status && moving.order === order) return;

    if (moving.status !== status) {
      const back = { status: moving.status, order: moving.order };
      const to = { status, order };
      push(`'${moving.title || '작업'}' 상태 변경`, () => {
        // 그사이 다른 사람이 옮겼거나 지웠으면 되돌리지 않는다
        const cur = eng.items.find((t) => t.id === id);
        if (!cur || cur.status !== to.status || cur.order !== to.order) return false;
        eng.patch(id, { ...back, updatedAt: new Date().toISOString() }, true);
        return true;
      });
    }
    eng.patch(id, { status, order, updatedAt: new Date().toISOString() }, true);
  }, [eng, push]);

  const flush = useCallback(() => eng.flushAll(), [eng]);
  const reload = useCallback(async () => {
    await eng.reload();
  }, [eng]);

  return {
    tasks: items, ready, persistent: true, sync, loadError, deletedElsewhere: deleted,
    create, update, remove, move, flush, reload,
    reset: noop, clearSamples: noop, hierarchy, extras, times, crew, sprints,
    undoLabel: undoState.label, undoSeq: undoState.seq, undo, dropUndo,
  };
}

/* ── 문서 ─────────────────────────────────────────────────── */

/** 팀 저장소의 파일 칸(Storage 버킷) - 본문에는 tmfile:<경로> 로 적는다 */
const FILES = 'tm-files';
const FILE_MAX = 20 * 1024 * 1024;
/**
 * 형식을 그대로 두고 올리는 파일 - 버킷이 받는 형식(SQL 의 allowed_mime_types)과 같다.
 * 그 밖(HTML · SVG · 스크립트처럼 브라우저가 열어 실행할 수 있는 것, 형식을 모르는 것)은 내려받기 전용으로 올린다
 */
const FILE_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  'application/pdf', 'text/plain', 'text/csv', 'text/markdown', 'application/json',
  'application/zip', 'application/x-zip-compressed', 'application/x-7z-compressed',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/x-hwp', 'application/haansofthwp', 'application/vnd.hancom.hwp', 'application/vnd.hancom.hwpx',
  'video/mp4', 'video/webm', 'video/quicktime', 'audio/mpeg', 'audio/mp4', 'audio/wav',
]);
/** 파일을 볼 수 있는 주소는 한 시간짜리 - 50분 동안 다시 쓴다 */
const signed = new Map<string, { url: string; until: number }>();

/** 위키 표(SQL 의 위키 칸 · 기록 · 댓글) */
const wikiProbe = () => [
  sb().from('tm_docs').select('id,icon,trashed_at,updated_by').limit(1),
  sb().from('tm_doc_comments').select('id').limit(1),
];
/** 영역 표 */
const domainProbe = () => [sb().from('tm_domains').select('id').limit(1)];
/** 업무 키워드 · 개인 영역 칸(SQL 의 tm_domains.prefix · personal) */
const domainExtrasProbe = () => [sb().from('tm_domains').select('prefix,personal').limit(1)];

/**
 * 뒤에 SQL 로 더한 표 · 칸이 있는가. 앱을 먼저 배포하고 SQL 을 나중에 실행해도 예전처럼
 * 돌 수 있게 열 때 한 번 물어본다. 연결 문제로 못 물었으면 잠시 뒤 다시 묻는다. probe 는 모듈의 고정 함수로 준다
 */
export function useTablesExist(probe: () => PromiseLike<{ error: DbError | null }>[]): boolean | null {
  const [ok, setOk] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ask = async (tries: number) => {
      const res = await Promise.all(probe());
      if (!live) return;
      const errs = res.map((r) => r.error).filter(Boolean) as DbError[];
      // 표 · 칸이 없다는 답(42P01 · 42703 · PGRST2xx)이면 그 기능을 끈다
      if (errs.some((e) => isMissingTable(e) || e.code === '42703' || e.code?.startsWith('PGRST2'))) { setOk(false); return; }
      if (errs.length) {
        if (tries < 5) timer = setTimeout(() => void ask(tries + 1), 3000 * (tries + 1));
        else setOk(false);
        return;
      }
      setOk(true);
    };
    void ask(0);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [probe]);
  return ok;
}

/** 문서는 무엇을 고치든 고친 시각이 바뀐다(tm_docs_touch) */
const DOC_FRESH = { light: [] };

export function useRemoteDocStore(opts: StoreOptions = {}): DocStore {
  const wiki = useTablesExist(wikiProbe);
  const { items, ready, sync, loadError, deleted, eng } = useRowSync<Doc, DocRow>({
    table: 'tm_docs', fromRow: docFromRow, toRow: docToRow, onError: opts.onError, fresh: DOC_FRESH,
    texts: {
      gone: '다른 팀원이 지운 문서라 고치던 내용을 저장하지 못했습니다.',
      createFail: ({ title }) => `${title ? `'${title}' ` : '새 '}문서를 만들지 못했습니다. 서버가 받아 주지 않아 목록에서 뺐습니다.`,
    },
  });
  const notes = useRowSync<DocComment, DocCommentRow>({
    table: 'tm_doc_comments', fromRow: docCommentFromRow, toRow: docCommentToRow, onError: opts.onError,
    disabled: wiki !== true,
    texts: {
      gone: '다른 곳에서 지운 댓글이라 고치던 내용을 저장하지 못했습니다.',
      createFail: () => '댓글을 남기지 못했습니다. 서버가 받아 주지 않았습니다.',
    },
  });

  const create = useCallback<DocStore['create']>((input) => {
    // id 를 정해 만드는 문서(맨 위 문서)는 이미 있으면 그대로 쓴다
    const had = input.id ? eng.items.find((d) => d.id === input.id) : undefined;
    if (had) return had;
    const now = new Date().toISOString();
    const doc: Doc = {
      id: input.id ?? crypto.randomUUID(),
      title: input.title,
      parentId: input.parentId,
      body: input.body,
      author: input.author,
      labels: input.labels ?? [],
      order: input.order ?? Date.now(),
      createdAt: now,
      updatedAt: now,
      icon: input.icon ?? '',
      updatedBy: input.author,
      trashedAt: null,
      trashedBy: null,
    };
    // 빈 위키 칸은 보내지 않는다 - 위키 칸이 없는 표(SQL 을 다시 실행하기 전)에도 들어가게
    const row = docToRow(doc);
    if (!doc.icon) delete row.icon;
    delete row.trashed_at;
    delete row.trashed_by;
    // 정한 id 면 두 팀원이 동시에 만들어도 하나만 - 겹치면(중복 키) 먼저 들어간 줄을 읽어 온다
    eng.create(doc, { id: doc.id, ...row }, false, !!input.id);
    return doc;
  }, [eng]);

  const update = useCallback<DocStore['update']>((id, patch) => {
    eng.patch(id, { ...patch, updatedAt: new Date().toISOString() });
  }, [eng]);

  /* 바로 보내고 서버가 받을 때까지 기다린다 - 성공 알림은 그다음에 */
  const save = useCallback<DocStore['save']>((id, patch) => {
    if (!eng.items.some((d) => d.id === id)) return Promise.resolve('gone');
    eng.patch(id, { ...patch, updatedAt: new Date().toISOString() }, true);
    return eng.whenSettled(id);
  }, [eng]);

  const remove = useCallback<DocStore['remove']>((id) => {
    const doomed = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      eng.items.forEach((d) => {
        if (d.parentId && doomed.has(d.parentId) && !doomed.has(d.id)) {
          doomed.add(d.id);
          grew = true;
        }
      });
    }
    if (!eng.items.some((d) => d.id === id)) return Promise.resolve('gone');
    eng.remove([...doomed], id);
    return eng.whenSettled(id);
  }, [eng]);

  const versions = useCallback<DocStore['versions']>(async (docId) => {
    const { data, error } = await sb().from('tm_doc_versions').select('id,doc_id,title,body,edited_by,edited_at')
      .eq('doc_id', docId).order('created_at', { ascending: false }).limit(100);
    if (error) throw new Error('기록을 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.');
    return (data as DocVersionRow[]).map(docVersionFromRow);
  }, []);

  const snapshot = useCallback<DocStore['snapshot']>(async (docId) => {
    // 아직 보내지 않은 고침을 먼저 보내야 '지금 모습'이 서버의 모습과 같다
    await eng.flushAll();
    const { error } = await sb().rpc('tm_doc_snapshot', { target: docId });
    if (error) throw new Error('지금 모습을 기록에 남기지 못해 되돌리지 않았습니다.');
  }, [eng]);

  const addComment = useCallback<DocStore['addComment']>((input) => {
    const id = input.id ?? crypto.randomUUID();
    // 같은 제출을 다시 보냈다 - 보내는 중이면 그 결과를 기다리고, 이미 들어가 있으면 ok
    if (notes.eng.items.some((x) => x.id === id)) return notes.eng.whenSettled(id);
    const now = new Date().toISOString();
    const c: DocComment = {
      id, docId: input.docId, parentId: input.parentId, author: input.author,
      body: input.body, resolved: false, removed: false, createdAt: now, updatedAt: now,
    };
    // id 를 받았으면 다시 보내기일 수 있다 - 앞서 보낸 것이 실은 들어갔으면(중복 키) 그 줄을 읽어 온다
    notes.eng.create(c, { id: c.id, doc_id: c.docId, parent_id: c.parentId, author: c.author, body: c.body }, false, !!input.id);
    return notes.eng.whenSettled(id);
  }, [notes.eng]);

  const updateComment = useCallback<DocStore['updateComment']>((id, patch) => {
    if (!notes.eng.items.some((x) => x.id === id)) return Promise.resolve('gone');
    const now = new Date().toISOString();
    const body = patch.removed ? { body: '' } : {};
    notes.eng.patch(id, { ...patch, ...body, ...(patch.body !== undefined && !patch.removed ? { updatedAt: now } : {}) }, true);
    return notes.eng.whenSettled(id);
  }, [notes.eng]);

  const upload = useCallback<DocStore['upload']>(async (file, docId) => {
    if (file.size > FILE_MAX) throw new Error('20MB 넘는 파일은 올릴 수 없습니다');
    const ext = (/\.([A-Za-z0-9]{1,8})$/.exec(file.name)?.[1] ?? 'bin').toLowerCase();
    const path = `${docId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await sb().storage.from(FILES).upload(path, file, {
      contentType: FILE_TYPES.has(file.type) ? file.type : 'application/octet-stream', upsert: false,
    });
    if (error) throw new Error(`'${file.name}' 을(를) 올리지 못했습니다. 인터넷 연결을 확인해 주세요.`);
    return `tmfile:${path}`;
  }, []);

  const fileUrl = useCallback<DocStore['fileUrl']>(async (src) => {
    if (!src.startsWith('tmfile:')) return src;
    const path = src.slice('tmfile:'.length);
    const hit = signed.get(path);
    if (hit && hit.until > Date.now()) return hit.url;
    const { data, error } = await sb().storage.from(FILES).createSignedUrl(path, 3600);
    if (error || !data?.signedUrl) throw new Error('파일을 열지 못했습니다');
    signed.set(path, { url: data.signedUrl, until: Date.now() + 50 * 60 * 1000 });
    return data.signedUrl;
  }, []);

  const flush = useCallback(async () => {
    await Promise.all([eng.flushAll(), notes.eng.flushAll()]);
  }, [eng, notes.eng]);
  const reload = useCallback(async () => {
    await Promise.all([eng.reload(), wiki ? notes.eng.reload() : null]);
  }, [eng, notes.eng, wiki]);
  const settled = useCallback((id: string) => eng.whenSettled(id), [eng]);

  // 댓글을 보내는 중 · 못 보낸 것도 저장 상태에 함께 센다
  const allSync: SyncState = sync === 'error' || notes.sync === 'error' ? 'error'
    : sync === 'saving' || notes.sync === 'saving' ? 'saving' : 'idle';

  return {
    docs: items, ready, sync: allSync, loadError, deletedElsewhere: deleted,
    create, update, save, remove, flush, reload, settled, clearSamples: noop,
    features: { wiki: wiki === true, files: wiki === true },
    versions, snapshot, comments: notes.items, addComment, updateComment, upload, fileUrl,
  };
}

/* ── 영역 ─────────────────────────────────────────────────── */

/* 팀원 모두 읽고, 만들기 · 고치기는 영역을 맡은 사람만(RLS). 지우기는 그 영역의 작업을 옮기는 것까지 tm_domain_remove 가 한 번에 한다.
   영역 표가 없는 DB(SQL 을 다시 실행하기 전)에서는 처음 네 영역으로 돌고 고치기를 숨긴다 */
export function useRemoteDomainStore(opts: StoreOptions = {}): DomainStore {
  const { onError } = opts;
  const table = useTablesExist(domainProbe);
  const { items, ready, sync, eng } = useRowSync<Domain, DomainRow>({
    table: 'tm_domains', fromRow: domainFromRow, toRow: domainToRow, onError,
    disabled: table !== true,
    texts: {
      gone: '다른 곳에서 지운 영역이라 고치던 내용을 저장하지 못했습니다.',
      createFail: ({ label }) => `'${label}' 영역을 만들지 못했습니다. 서버가 받아 주지 않아 목록에서 뺐습니다.`,
    },
  });
  // 아직 한 줄도 받지 못했으면(읽기 실패) 처음 네 영역으로 그린다
  const domains = useMemo(() => (table === true && items.length ? items.slice().sort(byOrder) : DEFAULT_DOMAINS), [table, items]);

  const create = useCallback<DomainStore['create']>((input) => {
    const d: Domain = {
      id: crypto.randomUUID(), label: input.label, short: input.short ?? '', color: input.color, order: nextOrder(eng.items),
    };
    eng.create(d, { id: d.id, ...domainToRow(d) });
    return d;
  }, [eng]);

  /* 업무 키워드 · 개인 영역은 그 칸이 있을 때만 보낸다 - 모르는 칸이 섞이면 그 저장이 통째로 실패한다 */
  const extras = useTablesExist(domainExtrasProbe) === true;
  const update = useCallback<DomainStore['update']>((id, given) => {
    const patch = { ...given };
    if (!extras) { delete patch.prefix; delete patch.personal; }
    if (Object.keys(patch).length) eng.patch(id, patch);
  }, [eng, extras]);

  const remove = useCallback<DomainStore['remove']>(async (id, moveTo) => {
    // 기다리는 고치기를 먼저 보낸다 - 지운 뒤에 그 영역을 고치러 가지 않게
    await eng.flushAll();
    const { error } = await sb().rpc('tm_domain_remove', { target: id, move_to: moveTo });
    if (error) {
      // DB 가 거절한 까닭(맡은 사람만 · 옮길 영역 없음)은 그대로 알린다
      onError?.(error.code === 'P0001' && error.message ? error.message : '영역을 지우지 못했습니다. 인터넷 연결을 확인해 주세요.');
      return false;
    }
    await eng.reload(true);
    return true;
  }, [eng, onError]);

  const flush = useCallback(() => eng.flushAll(), [eng]);

  return {
    domains, ready: table === false || (table === true && ready), editable: table === true, extras: table === true && extras, sync,
    create, update, remove, flush,
  };
}

/* ── 사람 · 라벨 색 ───────────────────────────────────────── */

/** 색 표 */
const colorProbe = () => [sb().from('tm_colors').select('id').limit(1)];

/* 팀원 누구나 고르고 되돌린다(RLS). 색 표가 없는 DB(SQL 을 다시 실행하기 전)에서는 자동 색만 쓰고 고치기를 숨긴다 */
export function useRemoteColorStore(opts: StoreOptions = {}): ColorStore {
  const table = useTablesExist(colorProbe);
  const { items, sync, eng } = useRowSync<ColorPick, ColorRow>({
    table: 'tm_colors', fromRow: colorFromRow, toRow: colorToRow, onError: opts.onError,
    disabled: table !== true,
    texts: {
      gone: '다른 팀원이 자동 색으로 되돌려 고른 색을 저장하지 못했습니다.',
      createFail: () => '고른 색을 저장하지 못했습니다. 서버가 받아 주지 않아 자동 색으로 되돌렸습니다.',
    },
  });
  const picks = useMemo(() => new Map(items.map((c) => [c.id, c.color])), [items]);

  const set = useCallback<ColorStore['set']>((key, color) => {
    const has = eng.items.some((c) => c.id === key);
    if (!color) {
      if (has) eng.remove([key], key);
    } else if (has) {
      eng.patch(key, { color }, true);
    } else {
      // 다른 팀원이 같은 것을 막 골랐어도 겹치지 않게 upsert 로 넣는다
      eng.create({ id: key, color }, { id: key, color }, true);
    }
  }, [eng]);

  const flush = useCallback(() => eng.flushAll(), [eng]);

  return { picks, editable: table === true, set, sync, flush };
}

/* ── 함께 보는 사람 ───────────────────────────────────────── */

export interface PresenceEntry {
  member: string;
  /** 편집 중 */
  editing: boolean;
  /** 편집을 시작한 시각(ms) - 2026-12-17 부터 보낸다. 옛 화면은 보내지 않는다 */
  since?: number;
}

export interface Presence {
  /** 문서 id → 그 문서를 보고 있는 팀원(나 빼고) */
  byDoc: ReadonlyMap<string, PresenceEntry[]>;
  /** 문서 id → 내가 편집 중(이 탭 + 내 다른 탭 · 기기). 남에게 보이는 표시를 나도 보게(2026-12-18) */
  mine: ReadonlyMap<string, PresenceEntry>;
}

const PRESENCE_NONE: Presence = { byDoc: new Map(), mine: new Map() };

type PresencePayload = { member: string; doc: string | null; editing: boolean; since?: number | null };

/** 채널의 presence 상태 → 문서별 팀원. 같은 사람의 탭 여럿은 하나로 묶는다(하나라도 편집 중이면 편집 중, 가장 이른 시작 시각) */
export function presenceByDoc(raw: Record<string, PresencePayload[]>, me: string): Map<string, PresenceEntry[]> {
  const byDoc = new Map<string, PresenceEntry[]>();
  Object.values(raw).flat().forEach((p) => {
    if (!p || !p.doc || !p.member || p.member === me) return;
    const since = p.editing && typeof p.since === 'number' && Number.isFinite(p.since) ? p.since : undefined;
    const list = byDoc.get(p.doc) ?? [];
    const same = list.find((x) => x.member === p.member);
    if (same) {
      same.editing = same.editing || !!p.editing;
      if (since !== undefined) same.since = same.since === undefined ? since : Math.min(same.since, since);
    } else {
      list.push(since !== undefined ? { member: p.member, editing: !!p.editing, since } : { member: p.member, editing: !!p.editing });
    }
    byDoc.set(p.doc, list);
  });
  return byDoc;
}

/** 내 다른 탭 · 기기에서 편집 중인 문서 - 이 탭(selfKey)은 빼고, 이 탭의 편집은 화면 상태로 더한다 */
export function myEditsElsewhere(raw: Record<string, PresencePayload[]>, me: string, selfKey: string): Map<string, PresenceEntry> {
  const mine = new Map<string, PresenceEntry>();
  Object.entries(raw).forEach(([key, list]) => {
    if (key === selfKey) return;
    list.forEach((p) => {
      if (!p || !p.doc || p.member !== me || !p.editing) return;
      const since = typeof p.since === 'number' && Number.isFinite(p.since) ? p.since : undefined;
      mine.set(p.doc, withSince(me, mine.get(p.doc)?.since, since));
    });
  });
  return mine;
}

/** 편집 중 항목 - 시작 시각은 둘 중 이른 것, 모르면 적지 않는다 */
function withSince(member: string, a: number | undefined, b: number | undefined): PresenceEntry {
  const since = a === undefined ? b : b === undefined ? a : Math.min(a, b);
  return since === undefined ? { member, editing: true } : { member, editing: true, since };
}

/**
 * 지금 어느 문서를 누가 보고 · 고치는지 - Supabase Realtime presence.
 * 비공개 채널이라 승인된 팀원만 붙는다(SQL 의 tm_presence_* 정책). 정책이 없으면 조용히 아무도 안 보인다
 */
export function useRemotePresence(me: string, docId: string | null, editing: boolean, enabled = true): Presence {
  const [state, setState] = useState<Presence>(PRESENCE_NONE);
  const channel = useRef<ReturnType<ReturnType<typeof sb>['channel']> | null>(null);
  const joined = useRef(false);
  /* 편집을 시작한 시각 - 같은 문서를 계속 고치는 동안은 그대로, 다른 문서로 가거나 편집을 끝내면 새로 */
  const started = useRef<{ doc: string | null; at: number } | null>(null);
  if (!editing || !docId) started.current = null;
  else if (started.current?.doc !== docId) started.current = { doc: docId, at: Date.now() };
  const since = started.current?.at ?? null;
  const mine = useRef({ docId, editing, since });
  mine.current = { docId, editing, since };

  useEffect(() => {
    // 위키 SQL(채널 권한)을 넣기 전에는 붙지 않는다 - 권한 없이 붙으면 거절당한 채 계속 다시 붙으려 한다
    if (!enabled) {
      setState(PRESENCE_NONE);
      return;
    }
    let cancelled = false;
    let ch: ReturnType<ReturnType<typeof sb>['channel']> | null = null;
    const start = async () => {
      // 채널 이름이 권한 규칙에 묶여 있어 바꿀 수 없다. 같은 이름의 채널이 아직 닫히는 중이면 realtime-js 가
      // 그 채널을 돌려주므로(위키를 빨리 다시 열 때) 먼저 치운다
      const stale = sb().getChannels().filter((c) => c.topic === 'realtime:tm-docs-presence');
      await Promise.all(stale.map((c) => sb().removeChannel(c)));
      if (cancelled) return;
      // 탭마다 따로 센다 - 같은 사람이 탭 둘을 열어도 하나로 보이게 아래에서 사람으로 묶는다
      const key = `${me}:${Math.random().toString(36).slice(2, 8)}`;
      const c = sb().channel('tm-docs-presence', { config: { private: true, presence: { key } } });
      ch = c;
      channel.current = c;
      c.on('presence', { event: 'sync' }, () => {
        const raw = c.presenceState<PresencePayload>();
        setState({ byDoc: presenceByDoc(raw, me), mine: myEditsElsewhere(raw, me, key) });
      }).subscribe((status) => {
        joined.current = status === 'SUBSCRIBED';
        const m = mine.current;
        if (joined.current) void c.track({ member: me, doc: m.docId, editing: m.editing, since: m.since } satisfies PresencePayload);
      });
    };
    void start().catch(() => { /* 함께 보기는 덤이다 - 붙지 못하면 아무도 안 보일 뿐 */ });
    return () => {
      cancelled = true;
      joined.current = false;
      channel.current = null;
      if (ch) void sb().removeChannel(ch);
    };
  }, [me, enabled]);

  useEffect(() => {
    if (joined.current) void channel.current?.track({ member: me, doc: docId, editing, since } satisfies PresencePayload);
  }, [me, docId, editing, since]);

  /* 이 탭의 편집은 서버를 거치지 않고 바로 - 채널 권한(enabled)이 없으면 남에게도 안 보이니 나에게도 띄우지 않는다 */
  return useMemo(() => {
    if (!enabled || !editing || !docId) return state;
    const edits = new Map(state.mine);
    edits.set(docId, withSince(me, edits.get(docId)?.since, since ?? undefined));
    return { ...state, mine: edits };
  }, [state, enabled, editing, docId, since, me]);
}

/** 브라우저 저장 모드 - 함께 보는 사람이 없다 */
export function useNoPresence(): Presence {
  return PRESENCE_NONE;
}

/* ── 개인 메모 ────────────────────────────────────────────── */

/* 표의 RLS 가 쓴 사람의 줄만 돌려주고 실시간도 그 줄만 보낸다 - 다른 팀원의 메모는 이 브라우저에 오지 않는다 */
export function useRemoteMemoStore(opts: StoreOptions = {}): MemoStore {
  const { items, ready, sync, loadError, deleted, eng } = useRowSync<Memo, MemoRow>({
    table: 'tm_memos', fromRow: memoFromRow, toRow: memoToRow, onError: opts.onError,
    texts: {
      gone: '다른 창이나 기기에서 지운 메모라 고치던 내용을 저장하지 못했습니다.',
      createFail: () => '새 메모를 만들지 못했습니다. 서버가 받아 주지 않아 목록에서 뺐습니다.',
    },
  });

  const create = useCallback<MemoStore['create']>((owner, text = {}) => {
    const now = new Date().toISOString();
    const memo: Memo = {
      id: crypto.randomUUID(), owner, title: text.title ?? '', body: text.body ?? '', createdAt: now, updatedAt: now,
    };
    eng.create(memo, { id: memo.id, owner, ...memoToRow(memo) });
    return memo;
  }, [eng]);

  const update = useCallback<MemoStore['update']>((id, patch) => {
    eng.patch(id, { ...patch, updatedAt: new Date().toISOString() });
  }, [eng]);

  const remove = useCallback<MemoStore['remove']>((id) => eng.remove([id], id), [eng]);

  const flush = useCallback(() => eng.flushAll(), [eng]);
  const reload = useCallback(async () => {
    await eng.reload();
  }, [eng]);

  return { memos: items, ready, sync, loadError, deletedElsewhere: deleted, create, update, remove, flush, reload };
}

/* ── 이 브라우저에 남은 예전 데이터 옮기기 ───────────────────
   Supabase 로 옮기기 전에는 각자 브라우저(localStorage)에 저장했다. 사람이 만든 작업 · 문서가
   남아 있으면 한 번에 올린다. 예시 데이터는 올리지 않고, 브라우저의 원본은 지우지 않는다.
   작업 번호는 Supabase 가 새로 매기므로, 문서와 설명에 적힌 MATE-### 를 새 번호로 바꿔 적는다. */

const IMPORT_KEY = 'mate.taskmanager.imported.v1';
/**
 * tasks = 작업을 넣기 직전. 작업마다 미리 정한 새 id(옛 id → 새 id) - 넣었는데 답을 못 받고 끊겨도 같은 id 로 다시 넣어 두 번 생기지 않는다.
 * docs = 작업까지 옮기고 문서에서 멈췄다. keyMap 으로 다시 누를 때 작업을 두 번 올리지 않고,
 * rewrite 에는 설명 속 번호를 아직 못 바꾼 작업([새 id, 옛 id])이 남는다.
 * docIds 는 문서를 넣기 직전에 정한 새 id(옛 id → 새 id) - 작업의 plan 과 같은 까닭이다.
 */
type ImportMark =
  | { state: 'done' | 'skip' }
  | { state: 'tasks'; plan: Record<string, string> }
  | { state: 'docs'; keyMap: Record<string, string>; rewrite?: [string, string][]; docIds?: Record<string, string> };

function readJson<V>(key: string): V | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as V) : null;
  } catch {
    return null;
  }
}
function writeMark(mark: ImportMark) {
  try {
    window.localStorage.setItem(IMPORT_KEY, JSON.stringify(mark));
  } catch { /* 저장이 막혀 있으면 다음에 다시 묻는다 */ }
}

export function localLeftovers(): { tasks: Task[]; docs: Doc[] } | null {
  const mark = readJson<ImportMark>(IMPORT_KEY);
  if (mark && mark.state !== 'docs' && mark.state !== 'tasks') return null;
  const tasks = mark?.state === 'docs' ? [] : (readJson<Task[]>(LOCAL_TASKS_KEY) ?? []).filter((t) => !isUntouchedSample(t));
  const docs = (readJson<Doc[]>(LOCAL_DOCS_KEY) ?? []).filter((d) => !isUntouchedSampleDoc(d));
  return tasks.length || docs.length ? { tasks, docs } : null;
}

export function skipImport() {
  writeMark({ state: 'skip' });
}

export async function importLocal(userId: string): Promise<{ tasks: number; docs: number }> {
  const left = localLeftovers();
  if (!left) return { tasks: 0, docs: 0 };
  const mark = readJson<ImportMark>(IMPORT_KEY);
  const keyMap: Record<string, string> = mark?.state === 'docs' ? mark.keyMap : {};
  let rewrite: [string, string][] = mark?.state === 'docs' ? mark.rewrite ?? [] : [];
  const docIds: Record<string, string> = mark?.state === 'docs' ? mark.docIds ?? {} : {};
  const swap = (text: string) => text.replace(/MATE-\d+/g, (k) => keyMap[k] ?? k);

  if (left.tasks.length) {
    // 브라우저에서 '나'로 고른 사람이 맡은 작업만 지금 계정에 붙인다. 자리표시 팀원(개발 1 …)은 미배정으로
    const localMe = (() => {
      try { return window.localStorage.getItem(LOCAL_ME_KEY) ?? 'm7'; } catch { return 'm7'; }
    })();
    // 브라우저에서 만든 영역은 옮기지 않는다 - 팀 영역에 없는 영역의 작업은 새 작업과 같은 영역으로
    const got = await sb().from('tm_domains').select('*');
    const team = got.error ? DEFAULT_DOMAINS : (got.data as DomainRow[]).map(domainFromRow);
    const domainFor = (id: string) => (team.some((d) => d.id === id) ? id : defaultDomain(team.slice().sort(byOrder)));
    const plan = mark?.state === 'tasks' ? mark.plan : {};
    const rows = left.tasks
      .slice()
      .sort((a, b) => (keyNum(a.key) ?? 0) - (keyNum(b.key) ?? 0))
      .map((old) => ({ id: plan[old.id] ?? crypto.randomUUID(), old }));
    // 넣기 전에 새 id 를 적어 둔다 - 넣고 나서 답을 못 받아도 다시 누르면 같은 줄로 보고 건너뛴다
    writeMark({ state: 'tasks', plan: Object.fromEntries(rows.map(({ id, old }) => [old.id, id])) });
    // 상위 업무는 새 id 로 잇는다. 상위 업무가 예시라 옮기지 않았거나 DB 에 상위 업무 칸이 아직 없으면 맨 위 업무로
    const newId = new Map(rows.map(({ id, old }) => [old.id, id]));
    const parents = !(await sb().from('tm_tasks').select('parent_id').limit(1)).error;
    const { data, error } = await sb()
      .from('tm_tasks')
      .upsert(rows.map(({ id, old }) => ({
        id,
        ...insertRow({
          ...old, domain: domainFor(old.domain), assignee: old.assignee === localMe ? userId : null,
          parentId: parents && old.parentId ? newId.get(old.parentId) ?? null : null,
        }),
        created_at: old.createdAt,
        updated_at: old.updatedAt,
      })), { onConflict: 'id', ignoreDuplicates: true })
      .select('id,num');
    if (error) throw new Error(error.message);
    const nums = new Map((data as { id: string; num: number }[]).map((r) => [r.id, r.num]));
    // 앞서 들어간 줄은 위에서 건너뛰어 번호가 오지 않는다 - 따로 읽는다
    const missing = rows.filter(({ id }) => !nums.has(id)).map(({ id }) => id);
    if (missing.length) {
      const got = await sb().from('tm_tasks').select('id,num').in('id', missing);
      if (got.error) throw new Error(got.error.message);
      (got.data as { id: string; num: number }[]).forEach((r) => nums.set(r.id, r.num));
    }
    rows.forEach(({ id, old }) => {
      const n = nums.get(id);
      if (n !== undefined) keyMap[old.key] = `MATE-${n}`;
    });
    rewrite = rows.filter(({ old }) => /MATE-\d+/.test(old.description)).map(({ id, old }): [string, string] => [id, old.id]);
    // 작업은 들어갔다 - 바로 적어 두어 아래에서 멈춰도 다시 누를 때 작업을 또 올리지 않는다
    writeMark({ state: 'docs', keyMap, rewrite, docIds });
  }

  if (rewrite.length) {
    // 설명 속 번호 바꾸기는 덤이다 - 실패해도 멈추지 않고 남은 것은 표시에 적어 다음에 마저 한다.
    // 브라우저의 원본에서 바꾸고, 서버 설명이 아직 원본 그대로일 때만 덮는다(그사이 누가 고쳤으면 두고, 두 번 해도 같다)
    const originals = new Map((readJson<Task[]>(LOCAL_TASKS_KEY) ?? []).map((t) => [t.id, t]));
    for (const [id, oldId] of rewrite.slice()) {
      const old = originals.get(oldId);
      if (old) {
        const res = await sb().from('tm_tasks').update({ description: swap(old.description) })
          .eq('id', id).eq('description', old.description);
        if (res.error) continue;
      }
      rewrite = rewrite.filter(([n]) => n !== id);
      writeMark({ state: 'docs', keyMap, rewrite, docIds });
    }
  }

  if (left.docs.length) {
    // 넣기 전에 새 id 를 적어 둔다 - 넣고 나서 답을 못 받아도 다시 누르면 같은 줄로 보고 건너뛴다
    left.docs.forEach((d) => {
      if (!docIds[d.id]) docIds[d.id] = crypto.randomUUID();
    });
    writeMark({ state: 'docs', keyMap, rewrite, docIds });
    const ids = new Map(left.docs.map((d) => [d.id, docIds[d.id]]));
    const byId = new Map(left.docs.map((d) => [d.id, d]));
    const depth = (d: Doc) => {
      let n = 0;
      let cur = d.parentId;
      while (cur && byId.has(cur) && n < 50) {
        n += 1;
        cur = byId.get(cur)?.parentId ?? null;
      }
      return n;
    };
    // 위 문서가 먼저 들어가게 깊이 순으로. 위 문서가 예시라 옮기지 않았으면 최상위로
    const ordered = left.docs.slice().sort((a, b) => depth(a) - depth(b));
    const { error } = await sb()
      .from('tm_docs')
      .upsert(ordered.map((d) => ({
        id: ids.get(d.id),
        parent_id: d.parentId && ids.has(d.parentId) ? ids.get(d.parentId) : null,
        title: d.title,
        body: swap(d.body),
        author: userId,
        labels: d.labels ?? [],
        sort: d.order,
        created_at: d.createdAt,
        updated_at: d.updatedAt,
      })), { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }

  writeMark({ state: 'done' });
  return { tasks: left.tasks.length, docs: left.docs.length };
}
