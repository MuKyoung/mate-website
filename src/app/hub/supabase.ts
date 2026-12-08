'use client';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  cleanRefs, initialOf, isDomainColor, isTaskColor,
  type ColorPick, type Doc, type DocComment, type DocVersion, type Domain, type DomainKey, type Member, type Memo, type Priority, type Status, type Task,
} from './types';

/*
 * 팀이 함께 쓰는 저장소(Supabase) 연결.
 *
 * 빌드할 때 아래 두 값이 있으면 작업 · 문서 · 팀원을 Supabase 에 두고 로그인해서 쓴다.
 * 없으면 예전처럼 이 브라우저(localStorage)에만 저장한다 - 키 없이 돌리는 로컬 개발용.
 * NEXT_PUBLIC_ 값은 빌드할 때 코드에 박히므로, Vercel 에 넣은 뒤에는 다시 배포해야 한다.
 *
 * anon(publishable) 키는 브라우저에 실려도 되는 키다. 누가 무엇을 읽고 쓰는지는 DB 의 RLS 가 정한다
 * (supabase/taskmanager.sql). service_role 키는 이 사이트 어디에도 넣지 않는다.
 */
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const SUPABASE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';

export const isRemote = SUPABASE_URL !== '' && SUPABASE_KEY !== '';

let client: SupabaseClient | null = null;

/**
 * 로그인 · 가입 요청 · 토큰 새로 받기(/auth/v1)의 제한 시간 — 끊긴 연결(잠에서 깬 노트북 등)에서 답이 오지 않으면
 * '로그인 중…' 이 끝없이 그대로였다. 표 저장 · 파일 올리기는 느린 연결에서 오래 걸릴 수 있어 제한하지 않는다(실패하면 remote.ts 가 다시 보낸다)
 */
const AUTH_TIMEOUT_MS = 15_000;
function authTimedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.includes('/auth/v1/')) return fetch(input, init);
  const ctrl = new AbortController();
  const outer = init?.signal ?? null;
  const follow = () => ctrl.abort(outer?.reason);
  if (outer?.aborted) ctrl.abort(outer.reason);
  else outer?.addEventListener('abort', follow, { once: true });
  const timer = setTimeout(() => ctrl.abort(new DOMException('로그인 서버가 답하지 않습니다', 'TimeoutError')), AUTH_TIMEOUT_MS);
  return fetch(input, { ...init, signal: ctrl.signal }).finally(() => {
    clearTimeout(timer);
    outer?.removeEventListener('abort', follow);
  });
}

/** 브라우저에서만 부른다 - 첫 호출 때 만든다(서버에서 미리 그릴 때는 만들지 않는다) */
export function sb(): SupabaseClient {
  if (!isRemote) throw new Error('Supabase 가 설정되지 않았습니다');
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'mate.taskmanager.auth' },
      global: { fetch: authTimedFetch },
    });
  }
  return client;
}

/** 표가 아직 없을 때(SQL 을 실행하지 않았을 때)의 응답인가 */
export function isMissingTable(e: { code?: string; message?: string } | null | undefined): boolean {
  if (!e) return false;
  return e.code === '42P01' || e.code === 'PGRST205' || /does not exist|schema cache/i.test(e.message ?? '');
}

/* ── 표의 한 줄 ↔ 화면의 모양 ─────────────────────────────── */

export interface TaskRow {
  id: string;
  num: number;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  domain: DomainKey;
  assignee: string | null;
  start_date: string | null;
  due_date: string | null;
  /** 마감 시각 'HH:MM:SS' - SQL 로 뒤에 더한 칸이라 아직 없는 DB 에서는 오지 않는다 */
  due_time?: string | null;
  labels: string[] | null;
  /** 상위 업무 - SQL 로 뒤에 더한 칸이라 아직 없는 DB 에서는 오지 않는다 */
  parent_id?: string | null;
  /** 나만 보기 · 참고자료 - SQL 로 뒤에 더한 칸이라 아직 없는 DB 에서는 오지 않는다 */
  private?: boolean;
  refs?: unknown;
  created_by?: string | null;
  /** 담당자 여럿 · 스프린트 - SQL 로 뒤에 더한 칸이라 아직 없는 DB 에서는 오지 않는다 */
  assignees?: string[] | null;
  sprint_id?: string | null;
  sort: number;
  created_at: string;
  updated_at: string;
}

export interface DocRow {
  id: string;
  parent_id: string | null;
  title: string;
  body: string;
  author: string | null;
  labels: string[] | null;
  sort: number;
  created_at: string;
  updated_at: string;
  /* 위키 칸 - SQL 을 다시 실행하기 전의 표에는 없다 */
  icon?: string;
  updated_by?: string | null;
  trashed_at?: string | null;
  trashed_by?: string | null;
}

export interface DocVersionRow {
  id: string;
  doc_id: string;
  title: string;
  body: string;
  edited_by: string | null;
  edited_at: string;
}

export interface DocCommentRow {
  id: string;
  doc_id: string;
  parent_id: string | null;
  author: string | null;
  body: string;
  resolved: boolean;
  removed: boolean;
  created_at: string;
  updated_at: string;
}

export interface MemoRow {
  id: string;
  owner: string;
  title: string;
  body: string;
  created_at: string;
  updated_at: string;
}

export interface DomainRow {
  id: string;
  label: string;
  short: string;
  color: string;
  sort: number;
  /** 업무 키워드 · 개인 영역 - SQL 로 뒤에 더한 칸이라 아직 없는 DB 에서는 오지 않는다 */
  prefix?: string;
  personal?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ColorRow {
  id: string;
  color: string;
  updated_at: string;
}

export interface MemberRow {
  id: string;
  email: string;
  name: string;
  role: string;
  initial: string;
  active: boolean;
  /** 승인 · 승인 취소 · 관리자 지정을 할 수 있다. SQL 을 다시 실행하기 전의 표에는 없다 */
  is_admin?: boolean;
  /** 영역을 고칠 수 있다(SQL Editor 에서만 정한다). SQL 을 다시 실행하기 전의 표에는 없다 */
  domain_editor?: boolean;
  /** 프로필 사진의 저장소 경로(tm-avatars 의 <id>/<무작위>.webp). 비면 이니셜. SQL 을 다시 실행하기 전의 표에는 없다 */
  avatar?: string;
  created_at: string;
}

/** 프로필 사진 저장소(공개 버킷) - 파일 이름이 늘 새것이라 주소가 바뀌지 않고, 브라우저 · CDN 이 1년 동안 들고 있는다 */
export const AVATARS = 'tm-avatars';

/** 저장소 경로 → 사진 주소. 공개 주소라 서버에 묻지 않고 만든다 */
export function avatarUrl(path: string): string {
  return `${SUPABASE_URL}/storage/v1/object/public/${AVATARS}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** 아직 번호를 받지 못한(저장 중인) 새 작업의 번호 자리 */
export const PENDING_KEY = 'MATE-…';

export function taskFromRow(r: TaskRow): Task {
  return {
    id: r.id,
    key: `MATE-${r.num}`,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    domain: r.domain,
    assignee: r.assignee,
    start: r.start_date,
    due: r.due_date,
    dueTime: r.due_time ? r.due_time.slice(0, 5) : null,
    labels: r.labels ?? [],
    parentId: r.parent_id ?? null,
    private: r.private ?? false,
    owner: r.created_by ?? null,
    refs: cleanRefs(r.refs),
    assignees: r.assignees ?? [],
    sprintId: r.sprint_id ?? null,
    order: r.sort,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** 바뀐 칸만 표의 칸 이름으로 옮긴다. id · key · 시각은 DB 가 맡는다.
    상위 업무를 비우는 고침(null)도 보낸다 - 새 줄을 넣을 때 비어 있는 상위 칸은 remote.ts 가 뺀다 */
export function taskToRow(p: Partial<Task>): Partial<TaskRow> {
  const r: Partial<TaskRow> = {};
  if (p.title !== undefined) r.title = p.title;
  if (p.description !== undefined) r.description = p.description;
  if (p.status !== undefined) r.status = p.status;
  if (p.priority !== undefined) r.priority = p.priority;
  if (p.domain !== undefined) r.domain = p.domain;
  if (p.assignee !== undefined) r.assignee = p.assignee;
  if (p.start !== undefined) r.start_date = p.start;
  if (p.due !== undefined) r.due_date = p.due;
  if (p.dueTime !== undefined) r.due_time = p.dueTime;
  if (p.labels !== undefined) r.labels = p.labels;
  if (p.parentId !== undefined) r.parent_id = p.parentId;
  // 만든 사람(created_by)은 DB 가 정한다(auth.uid()) - 보내지 않는다
  if (p.private !== undefined) r.private = p.private;
  if (p.refs !== undefined) r.refs = p.refs;
  if (p.assignees !== undefined) r.assignees = p.assignees;
  if (p.sprintId !== undefined) r.sprint_id = p.sprintId;
  if (p.order !== undefined) r.sort = p.order;
  return r;
}

export function docFromRow(r: DocRow): Doc {
  return {
    id: r.id,
    parentId: r.parent_id,
    title: r.title,
    body: r.body,
    author: r.author ?? '',
    labels: r.labels ?? [],
    order: r.sort,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    icon: r.icon ?? '',
    // 칸이 생기기 전에 만든 문서는 쓴 사람이 마지막으로 고친 사람이다
    updatedBy: r.updated_by ?? r.author,
    trashedAt: r.trashed_at ?? null,
    trashedBy: r.trashed_by ?? null,
  };
}

/** 바뀐 칸만 옮긴다. 마지막으로 고친 사람은 DB 트리거가 로그인한 사람으로 적는다 */
export function docToRow(p: Partial<Doc>): Partial<DocRow> {
  const r: Partial<DocRow> = {};
  if (p.parentId !== undefined) r.parent_id = p.parentId;
  if (p.title !== undefined) r.title = p.title;
  if (p.body !== undefined) r.body = p.body;
  if (p.author !== undefined) r.author = p.author || null;
  if (p.labels !== undefined) r.labels = p.labels;
  if (p.order !== undefined) r.sort = p.order;
  if (p.icon !== undefined) r.icon = p.icon;
  if (p.trashedAt !== undefined) r.trashed_at = p.trashedAt;
  if (p.trashedBy !== undefined) r.trashed_by = p.trashedBy;
  return r;
}

export function docVersionFromRow(r: DocVersionRow): DocVersion {
  return {
    id: r.id, docId: r.doc_id, title: r.title, body: r.body, editedBy: r.edited_by, editedAt: r.edited_at,
  };
}

export function docCommentFromRow(r: DocCommentRow): DocComment {
  return {
    id: r.id,
    docId: r.doc_id,
    parentId: r.parent_id,
    author: r.author ?? '',
    body: r.body,
    resolved: r.resolved,
    removed: r.removed,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** 쓴 사람 · 문서 · 위 댓글은 만들 때만 보낸다(DB 가 바꾸지 못하게 막는다) - 고칠 때는 본문 · 해결 · 지움만 */
export function docCommentToRow(p: Partial<DocComment>): Partial<DocCommentRow> {
  const r: Partial<DocCommentRow> = {};
  if (p.body !== undefined) r.body = p.body;
  if (p.resolved !== undefined) r.resolved = p.resolved;
  if (p.removed !== undefined) r.removed = p.removed;
  return r;
}

export function memoFromRow(r: MemoRow): Memo {
  return {
    id: r.id,
    owner: r.owner,
    title: r.title,
    body: r.body,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** 주인(owner)은 만들 때 한 번만 보낸다 - 고칠 때는 제목 · 본문만 */
export function memoToRow(p: Partial<Memo>): Partial<MemoRow> {
  const r: Partial<MemoRow> = {};
  if (p.title !== undefined) r.title = p.title;
  if (p.body !== undefined) r.body = p.body;
  return r;
}

export function domainFromRow(r: DomainRow): Domain {
  return {
    id: r.id, label: r.label, short: r.short, color: isDomainColor(r.color) ? r.color : 'gray', order: r.sort,
    prefix: r.prefix ?? '', personal: r.personal === true,
  };
}

/** 바뀐 칸만 옮긴다. id 는 만들 때 한 번만 보낸다 */
export function domainToRow(p: Partial<Domain>): Partial<DomainRow> {
  const r: Partial<DomainRow> = {};
  if (p.label !== undefined) r.label = p.label;
  if (p.short !== undefined) r.short = p.short;
  if (p.color !== undefined) r.color = p.color;
  if (p.order !== undefined) r.sort = p.order;
  if (p.prefix !== undefined) r.prefix = p.prefix;
  if (p.personal !== undefined) r.personal = p.personal;
  return r;
}

export function colorFromRow(r: ColorRow): ColorPick {
  return { id: r.id, color: isTaskColor(r.color) ? r.color : 'gray' };
}

/** 바뀐 칸만 옮긴다. id 는 만들 때 한 번만 보낸다 */
export function colorToRow(p: Partial<ColorPick>): Partial<ColorRow> {
  const r: Partial<ColorRow> = {};
  if (p.color !== undefined) r.color = p.color;
  return r;
}

export function memberFromRow(r: MemberRow): Member {
  const name = r.name.trim() || r.email.split('@')[0] || '이름 없음';
  return {
    id: r.id,
    name,
    role: r.role,
    initial: r.initial.trim() || initialOf(name),
    email: r.email,
    active: r.active,
    isAdmin: r.is_admin === true,
    domainEditor: r.domain_editor === true,
    avatar: r.avatar ? avatarUrl(r.avatar) : undefined,
  };
}
