/** 작업 관리 도구 - 마케팅 사이트의 타입과 공유하지 않는 독립 모델 */

export type Status = 'backlog' | 'todo' | 'doing' | 'review' | 'done';
export type Priority = 'urgent' | 'high' | 'normal' | 'low';
/** 영역 id - 처음 네 개(web · game · edu · ops) 말고는 관리자가 만든 영역이다(tm_domains) */
export type DomainKey = string;
/** 영역 색 - 빨강 · 호박색 · 초록은 급함 · 임박 · 끝남의 뜻으로만 써서 영역에는 주지 않는다 */
export type DomainColor = 'blue' | 'violet' | 'teal' | 'gray';

export interface Member {
  id: string;
  name: string;
  /** 아바타에 쓰는 이니셜 */
  initial: string;
  role: string;
  /** Supabase 계정일 때만 - 로그인 메일 */
  email?: string;
  /** Supabase 계정일 때만 - 다른 팀원이 승인했는지. 브라우저 저장 모드의 자리표시 목록은 늘 참으로 본다 */
  active?: boolean;
  /** Supabase 계정일 때만 - 승인 · 승인 취소 · 관리자 지정을 할 수 있는지 */
  isAdmin?: boolean;
  /** Supabase 계정일 때만 - 영역을 고칠 수 있는지. 관리자와 따로, SQL Editor 에서만 정한다 */
  domainEditor?: boolean;
  /** Supabase 계정일 때만 - 프로필 사진 주소(공개 저장소의 256px 정사각 그림). 없으면 이니셜을 그린다 */
  avatar?: string;
}

/** 작업을 가르는 갈래(웹 · 앱, 게임 · XR …). 메뉴 · 보드 · 타임라인 · 로드맵이 이 순서로 줄을 세운다 */
export interface Domain {
  id: DomainKey;
  label: string;
  /** 보드 카드의 알약에 쓰는 짧은 이름 - 비어 있으면 이름을 쓴다 */
  short: string;
  color: DomainColor;
  /** 메뉴 순서. 작을수록 위 */
  order: number;
  /**
   * 업무 키워드 - 이 영역 작업 번호의 앞머리(젤리몰리 = JM → JM-123). 비어 있으면 MATE.
   * 예전 저장본 · 칸이 없는 DB 에서는 비어 있다
   */
  prefix?: string;
  /**
   * 개인 영역 - 이 영역의 작업은 늘 나만 보기(만든 사람만 본다). 개인 일정처럼 남에게 보일 필요가 없는 갈래.
   * 예전 저장본 · 칸이 없는 DB 에서는 비어 있다
   */
  personal?: boolean;
}

/* ── 업무 키워드(작업 번호의 앞머리) ── 번호(숫자)는 영역과 상관없이 하나뿐이라, 영역을 옮겨 앞머리가 바뀌어도
   문서에 적어 둔 예전 번호(MATE-123 · 옛 영역의 JM-123)는 숫자로 같은 작업을 찾는다 */

/** 키워드를 정하지 않은 영역의 앞머리 */
export const KEY_FALLBACK = 'MATE';
export const KEY_PREFIX_MAX = 6;
/** 키워드로 쓸 수 있는 꼴 - 영문 대문자로 시작하는 영문 · 숫자 */
export const isKeyPrefix = (v: string) => new RegExp(`^[A-Z][A-Z0-9]{0,${KEY_PREFIX_MAX - 1}}$`).test(v);
/** 친 글자를 키워드 꼴로 다듬는다 */
export const cleanKeyPrefix = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^[0-9]+/, '').slice(0, KEY_PREFIX_MAX);

/**
 * 영역의 업무 키워드 - 정해 둔 키워드, 없으면 짧은 이름이 키워드 꼴(JM · RA 처럼 영문 대문자)일 때 그것.
 * 둘 다 아니면 undefined(→ MATE). 짧은 이름으로 JM 을 적어 둔 영역은 키워드 칸 SQL 전에도 JM-123 으로 보인다
 */
export function domainPrefix(d: Pick<Domain, 'prefix' | 'short'> | undefined): string | undefined {
  if (!d) return undefined;
  if (d.prefix && isKeyPrefix(d.prefix)) return d.prefix;
  const s = d.short.trim();
  return isKeyPrefix(s) ? s : undefined;
}

/** 번호의 앞머리를 영역 키워드로 바꾼다 - 'MATE-123' + 'JM' → 'JM-123'. 저장 중인 새 작업('MATE-…')도 같다 */
export function keyWithPrefix(key: string, prefix: string | undefined): string {
  const p = prefix && isKeyPrefix(prefix) ? prefix : KEY_FALLBACK;
  const at = key.indexOf('-');
  return at < 0 ? key : `${p}${key.slice(at)}`;
}

/* ── 제목 앞 키워드('JM) 로그인 화면') ── 팀이 손으로 적던 꼴 그대로. 설정에서 켠 사람이 만드는 업무에만 붙는다(Settings.tsx) */

/** 영역의 제목 키워드 - 업무 키워드가 없는 영역은 undefined(붙이지 않는다) */
export const titleTag = (d: Pick<Domain, 'prefix' | 'short'> | undefined): string | undefined => {
  const p = domainPrefix(d);
  return p ? `${p})` : undefined;
};

/** 앞에 이미 키워드를 적은 제목인가 - 'JM) …' 'mg) …'처럼 무엇이든, 또는 '[JM] …' '(JM) …'처럼 그 키워드를 다른 꼴로 */
function hasTitleTag(title: string, tag: string): boolean {
  const t = title.trimStart();
  if (/^[A-Za-z][A-Za-z0-9]{0,5}\s*[)）]/.test(t)) return true;
  const word = tag.slice(0, -1);
  const m = /^[[(（]\s*([A-Za-z][A-Za-z0-9]{0,5})\s*[\])）]/.exec(t);
  return !!m && m[1].toUpperCase() === word;
}

/** 이 제목에 붙을 키워드 - 없는 영역이거나 이미 적었으면 null */
export function tagToAdd(title: string, d: Pick<Domain, 'prefix' | 'short'> | undefined): string | null {
  const tag = titleTag(d);
  return tag && !hasTitleTag(title, tag) ? tag : null;
}

/** 제목 앞에 영역 키워드를 붙인다 */
export function tagTitle(title: string, d: Pick<Domain, 'prefix' | 'short'> | undefined): string {
  const tag = tagToAdd(title, d);
  return tag ? `${tag} ${title.trimStart()}` : title;
}

/**
 * 영역을 옮길 때 앞의 키워드도 바꾼다 - 옛 영역의 키워드가 붙어 있을 때만. 옛 영역에 키워드가 있는데 제목에는 없으면
 * (일부러 뺐거나 기능을 켜기 전에 만든 것) 그대로 두고, 옛 영역에 키워드가 없었으면 새 키워드를 붙인다
 */
export function retagTitle(title: string, from: Pick<Domain, 'prefix' | 'short'> | undefined, to: Pick<Domain, 'prefix' | 'short'> | undefined): string {
  const old = titleTag(from);
  if (!old) return tagTitle(title, to);
  if (!title.startsWith(old)) return title;
  const rest = title.slice(old.length).trimStart();
  // 키워드만 있고 제목이 비면(아직 적는 중) 건드리지 않는다
  return rest ? tagTitle(rest, to) : title;
}

/** 본문에서 작업 번호일 수 있는 글자 - 앞머리가 아는 키워드일 때만 작업 번호로 본다(UTF-8 같은 글자를 건드리지 않게) */
export const TASK_REF_RE = /(?<![\w-])[A-Z][A-Z0-9]{0,5}-\d+(?!\d)/g;

/**
 * 적힌 번호 → 작업. 지금 번호와 똑같으면 그 작업, 아니면 앞머리가 아는 키워드(MATE · 지금 쓰이는 키워드)일 때 숫자로 찾는다.
 * 돌려주는 값: 작업 · null(작업 번호 꼴인데 없는 작업) · undefined(작업 번호가 아닌 글자)
 */
export function taskFinder<T extends { key: string }>(tasks: readonly T[]): (ref: string) => T | null | undefined {
  const byKey = new Map<string, T>();
  const byNum = new Map<string, T>();
  const known = new Set<string>([KEY_FALLBACK]);
  tasks.forEach((t) => {
    byKey.set(t.key, t);
    const at = t.key.indexOf('-');
    if (at < 0) return;
    known.add(t.key.slice(0, at));
    const num = t.key.slice(at + 1);
    if (/^\d+$/.test(num)) byNum.set(num, t);
  });
  return (ref) => {
    const hit = byKey.get(ref);
    if (hit) return hit;
    const at = ref.indexOf('-');
    if (at < 0 || !known.has(ref.slice(0, at))) return undefined;
    return byNum.get(ref.slice(at + 1)) ?? null;
  };
}

/** 이름에서 아바타 글자를 만든다 - 한글은 이름 두 글자(박무경 → 무경), 영문은 머리글자 */
export function initialOf(name: string): string {
  const n = name.trim();
  if (!n) return '?';
  if (/[가-힣]/.test(n)) return n.length >= 3 ? n.slice(-2) : n;
  const words = n.split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : n.slice(0, 2)).toUpperCase();
}

export interface Task {
  id: string;
  /** MATE-12 처럼 보이는 사람이 부르는 번호 */
  key: string;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  domain: DomainKey;
  /** 책임자(Member.id) - 업무 하나에 한 사람. 없으면 null. DB 칸 이름은 예전 그대로 assignee */
  assignee: string | null;
  /**
   * 담당자(Member.id) - 실제로 맡아 하는 사람들, 여럿일 수 있다. 책임자가 들어 있을 수도 있다.
   * 예전 저장본 · 칸이 없는 DB 에서는 비어 있다(그때는 책임자만 있다)
   */
  assignees?: string[];
  /**
   * 스프린트(Sprint.id) - 백로그 탭에서 스프린트 칸에 넣은 업무. 없으면 백로그.
   * 끝난 · 지운 스프린트를 가리키면 화면은 백로그로 본다. 예전 저장본 · 칸이 없는 DB 에서는 비어 있다
   */
  sprintId?: string | null;
  /** YYYY-MM-DD, 없으면 null - 타임라인 막대의 시작 */
  start: string | null;
  /** YYYY-MM-DD, 없으면 null */
  due: string | null;
  /**
   * 마감 시각 HH:MM - 회의처럼 시간이 정해진 일. 없으면 그날 안. 마감일이 있을 때만 뜻이 있다.
   * 예전 저장본 · 칸이 없는 DB 에서는 비어 있다
   */
  dueTime?: string | null;
  labels: string[];
  /**
   * 상위 업무(Task.id) - 없으면 맨 위 업무. 상위 업무를 지워도 이 칸은 그대로 두어 실행 취소로 되살리면 다시 이어진다.
   * 그래서 없는 작업을 가리킬 수 있고, 화면은 그때 맨 위 업무로 본다(parentOf). 예전 저장본 · 칸이 없는 DB 에서는 비어 있다
   */
  parentId?: string | null;
  /**
   * 나만 보기 - 참이면 만든 사람(owner)만 본다. Supabase 에서는 RLS(tm_tasks_members)가 남에게 주지 않는다.
   * 예전 저장본 · 칸이 없는 DB 에서는 비어 있다(공개)
   */
  private?: boolean;
  /** 만든 사람(Member.id) - 나만 보기 작업의 주인. 모르면 null */
  owner?: string | null;
  /** 참고자료 - 위키 문서 · 드라이브 파일 · 올린 파일 · 링크. 예전 저장본 · 칸이 없는 DB 에서는 비어 있다 */
  refs?: TaskRef[];
  /** 같은 상태 안에서의 정렬 순서. 작을수록 위. */
  order: number;
  createdAt: string;
  updatedAt: string;
}

/* ── 참고자료 ── 작업 창의 '참고자료' 칸. 설명과 따로, 무엇인지 아이콘(PDF · 한글 · 위키 …)으로 보인다 */

/** wiki: 팀 위키 문서(target = 문서 id) · drive: 구글 드라이브(target = 주소) · file: 올린 파일(target = tmfile:경로) · link: 그 밖의 주소 */
export type TaskRefKind = 'wiki' | 'drive' | 'file' | 'link';
export interface TaskRef {
  kind: TaskRefKind;
  title: string;
  target: string;
  /** 파일 형식(드라이브 · 올린 파일) - 아이콘을 고르는 데만 쓴다 */
  mime?: string;
}

/** 아이콘 · 이름 뒤 괄호에 쓰는 갈래 */
export type RefType = 'wiki' | 'pdf' | 'hwp' | 'doc' | 'sheet' | 'slide' | 'image' | 'video' | 'archive' | 'folder' | 'link' | 'file';
export const REF_TYPE_LABEL: Record<RefType, string> = {
  wiki: '위키 문서', pdf: 'PDF', hwp: '한글', doc: '문서', sheet: '시트', slide: '슬라이드',
  image: '이미지', video: '동영상', archive: '압축 파일', folder: '폴더', link: '링크', file: '파일',
};

export function refTypeOf(r: Pick<TaskRef, 'kind' | 'title' | 'target' | 'mime'>): RefType {
  if (r.kind === 'wiki') return 'wiki';
  const m = (r.mime ?? '').toLowerCase();
  const name = `${r.title} ${r.target.split('?')[0]}`.toLowerCase();
  if (m === 'application/pdf' || /\.pdf\b/.test(name)) return 'pdf';
  if (/hwp|hancom/.test(m) || /\.hwpx?\b/.test(name)) return 'hwp';
  if (m === 'application/vnd.google-apps.folder' || /drive\.google\.com\/drive\/(u\/\d+\/)?folders\//.test(r.target)) return 'folder';
  if (/google-apps\.spreadsheet|spreadsheetml|ms-excel|text\/csv/.test(m) || /docs\.google\.com\/spreadsheets\//.test(r.target) || /\.(xlsx?|csv)\b/.test(name)) return 'sheet';
  if (/google-apps\.presentation|presentationml|ms-powerpoint/.test(m) || /docs\.google\.com\/presentation\//.test(r.target) || /\.pptx?\b/.test(name)) return 'slide';
  if (/google-apps\.document|wordprocessingml|msword|^text\//.test(m) || /docs\.google\.com\/document\//.test(r.target) || /\.(docx?|txt|md)\b/.test(name)) return 'doc';
  if (m.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)\b/.test(name)) return 'image';
  if (m.startsWith('video/') || /\.(mp4|mov|webm)\b/.test(name)) return 'video';
  if (/zip|x-7z|x-rar|gzip/.test(m) || /\.(zip|7z|rar)\b/.test(name)) return 'archive';
  return r.kind === 'link' ? 'link' : 'file';
}

/** 저장된 값(jsonb) → 참고자료 목록. 모양이 틀린 것은 버린다 */
export function cleanRefs(raw: unknown): TaskRef[] {
  if (!Array.isArray(raw)) return [];
  const kinds: TaskRefKind[] = ['wiki', 'drive', 'file', 'link'];
  return raw.flatMap((x): TaskRef[] => {
    if (!x || typeof x !== 'object') return [];
    const o = x as Record<string, unknown>;
    const kind = kinds.find((k) => k === o.kind);
    const target = typeof o.target === 'string' ? o.target.slice(0, 2000) : '';
    if (!kind || !target) return [];
    const title = typeof o.title === 'string' ? o.title.slice(0, 200) : '';
    return [{ kind, title, target, ...(typeof o.mime === 'string' && o.mime ? { mime: o.mime.slice(0, 120) } : {}) }];
  }).slice(0, 50);
}

/** 이 사람에게 보이는 작업인가 - 나만 보기 작업은 만든 사람에게만. 서버(RLS)도 막지만 브라우저 저장 모드 · 늦게 온 알림에도 지킨다 */
export const visibleTo = (t: Task, me: string) => !t.private || t.owner === me;

/** 이 사람이 맡은 업무인가 - 책임자이거나 담당자 중 하나 */
export const involves = (t: Pick<Task, 'assignee' | 'assignees'>, id: string | null) =>
  !!id && (t.assignee === id || !!t.assignees?.includes(id));

/** 책임자 다음에 담당자 - 같은 사람은 한 번만(아바타 줄) */
export const peopleOf = (t: Pick<Task, 'assignee' | 'assignees'>): string[] =>
  Array.from(new Set([...(t.assignee ? [t.assignee] : []), ...(t.assignees ?? [])]));

/* ── 상위 · 하위 업무 ── 고리(서로가 서로의 상위)는 화면과 DB(tm_tasks_guard)가 막지만, 두 사람이 동시에 고치면
   생길 수 있어 위아래로 따라갈 때는 늘 지나온 작업을 센다 */

/** 상위 업무 - 지운 작업 · 자기 자신을 가리키면 없는 것으로 본다 */
export function parentOf(t: Task, byId: ReadonlyMap<string, Task>): Task | null {
  const p = t.parentId ? byId.get(t.parentId) : undefined;
  return p && p.id !== t.id ? p : null;
}

/** 위로 따라간 상위 업무들 - 가까운 것부터 */
export function ancestorsOf(t: Task, byId: ReadonlyMap<string, Task>): Task[] {
  const out: Task[] = [];
  const seen = new Set([t.id]);
  for (let cur = parentOf(t, byId); cur && !seen.has(cur.id); cur = parentOf(cur, byId)) {
    out.push(cur);
    seen.add(cur.id);
  }
  return out;
}

/** 아래로 따라간 모든 하위 업무의 id - 이 작업의 상위로 고르면 고리가 되는 것들 */
export function descendantIds(id: string, tasks: readonly Task[]): Set<string> {
  const kids = new Map<string, string[]>();
  tasks.forEach((t) => {
    if (t.parentId) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t.id]);
  });
  const out = new Set<string>();
  const stack = [id];
  while (stack.length) {
    (kids.get(stack.pop() as string) ?? []).forEach((k) => {
      if (k !== id && !out.has(k)) {
        out.add(k);
        stack.push(k);
      }
    });
  }
  return out;
}

/* ── 업무 층 ── 에픽 · 태스크 · 서브태스크 세 층까지(2026-12-08, 예전 이름 상위 · 중위 · 하위).
   화면이 넘치는 잇기를 막고 DB(tm_tasks_guard)가 다시 막는다. 그 전에 더 깊이 이어 둔 것은 그대로 보인다 */

export const TASK_DEPTH_MAX = 3;
export const DEPTH_LABEL = ['에픽', '태스크', '서브태스크'] as const;
/** 0 에픽 · 1 태스크 · 2 서브태스크 */
export type TaskLevel = 0 | 1 | 2;

/**
 * 업무의 층 - 줄기에 속한 업무(상위나 하위가 있는 것)는 몇째 층인가로 정하고, 혼자인 업무는 태스크다.
 * 그래서 하위 업무를 단 맨 위 업무가 에픽, 그 아래가 태스크, 또 그 아래가 서브태스크
 */
export function levelOf(t: Task, byId: ReadonlyMap<string, Task>, hasKids: boolean): TaskLevel {
  const up = ancestorsOf(t, byId).length;
  if (up === 0 && !hasKids) return 1;
  return Math.min(up, TASK_DEPTH_MAX - 1) as TaskLevel;
}

/** 이 작업의 층 - 맨 위 업무가 1 */
export function depthOf(t: Task, byId: ReadonlyMap<string, Task>): number {
  return ancestorsOf(t, byId).length + 1;
}

/** 이 작업 아래로 이어진 층 수 - 하위 업무가 없으면 1 */
export function heightOf(id: string, tasks: readonly Task[]): number {
  const kids = new Map<string, string[]>();
  tasks.forEach((t) => {
    if (t.parentId && t.parentId !== t.id) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t.id]);
  });
  const seen = new Set<string>();
  const walk = (cur: string): number => {
    if (seen.has(cur)) return 0;
    seen.add(cur);
    return 1 + Math.max(0, ...(kids.get(cur) ?? []).map(walk));
  };
  return walk(id);
}

/** 완료한 지(마지막으로 고친 지) 며칠 지났는가 - 완료 작업을 보드에서 내리는 기준 */
export function doneAge(t: Pick<Task, 'updatedAt'>, now = Date.now()): number {
  const at = Date.parse(t.updatedAt);
  return Number.isNaN(at) ? 0 : Math.floor((now - at) / 86400000);
}

export const STATUSES: { id: Status; label: string; hint: string }[] = [
  { id: 'backlog', label: '백로그', hint: '아직 착수하지 않음' },
  { id: 'todo', label: '할 일', hint: '이번 주기에 할 것' },
  { id: 'doing', label: '진행 중', hint: '지금 손대고 있는 것' },
  { id: 'review', label: '리뷰', hint: '확인·검수 대기' },
  { id: 'done', label: '완료', hint: '끝난 것' },
];

export const PRIORITIES: { id: Priority; label: string; rank: number }[] = [
  { id: 'urgent', label: '긴급', rank: 0 },
  { id: 'high', label: '높음', rank: 1 },
  { id: 'normal', label: '보통', rank: 2 },
  { id: 'low', label: '낮음', rank: 3 },
];

/** 처음 네 영역 - 브라우저 저장 모드의 처음 값이자, 영역 표(tm_domains)가 아직 없는 DB 에서 쓰는 값 */
export const DEFAULT_DOMAINS: Domain[] = [
  { id: 'web', label: '웹 · 앱', short: 'WEB', color: 'blue', order: 1000 },
  { id: 'game', label: '게임 · XR', short: 'GAME', color: 'violet', order: 2000 },
  { id: 'edu', label: '교육 · 강의', short: 'EDU', color: 'teal', order: 3000 },
  { id: 'ops', label: '내부 · 운영', short: 'OPS', color: 'gray', order: 4000 },
];

export const DOMAIN_COLORS: { id: DomainColor; label: string }[] = [
  { id: 'blue', label: '파랑' },
  { id: 'violet', label: '보라' },
  { id: 'teal', label: '청록' },
  { id: 'gray', label: '회색' },
];

export const isDomainColor = (v: unknown): v is DomainColor => DOMAIN_COLORS.some((c) => c.id === v);

/**
 * 사람 · 라벨의 색 - 캘린더 · 타임라인의 작업 바탕과 아바타. 영역 색처럼 빨강 · 호박색 · 초록은 주지 않는다.
 * 이 순서가 곧 자동 색의 순서다(팀원은 목록 순서대로 하나씩)
 */
export type TaskColor = 'blue' | 'violet' | 'teal' | 'pink' | 'sky' | 'plum' | 'brown' | 'gray';

export const TASK_COLORS: { id: TaskColor; label: string }[] = [
  { id: 'blue', label: '파랑' },
  { id: 'violet', label: '보라' },
  { id: 'teal', label: '청록' },
  { id: 'pink', label: '분홍' },
  { id: 'sky', label: '하늘' },
  { id: 'plum', label: '자주' },
  { id: 'brown', label: '갈색' },
  { id: 'gray', label: '회색' },
];

export const isTaskColor = (v: unknown): v is TaskColor => TASK_COLORS.some((c) => c.id === v);

/** 고른 색 한 줄 - id 는 'member:<팀원 id>' · 'label:<라벨>' */
export interface ColorPick {
  id: string;
  color: TaskColor;
}

/** 캘린더 · 타임라인에서 작업 바탕을 무엇의 색으로 칠할지 */
export type ColorBy = 'member' | 'label' | 'domain';
export const COLOR_BYS: { id: ColorBy; label: string }[] = [
  { id: 'member', label: '사람 색' },
  { id: 'label', label: '라벨 색' },
  { id: 'domain', label: '영역 색' },
];

export const MEMBERS: Member[] = [
  { id: 'm1', name: '개발 1', initial: 'D1', role: '클라이언트' },
  { id: 'm2', name: '개발 2', initial: 'D2', role: '서버' },
  { id: 'm3', name: '개발 3', initial: 'D3', role: 'XR' },
  { id: 'm4', name: '개발 4', initial: 'D4', role: '웹' },
  { id: 'm5', name: '디자인 1', initial: 'G1', role: 'UI/UX' },
  { id: 'm6', name: '디자인 2', initial: 'G2', role: '그래픽' },
  { id: 'm7', name: '운영 1', initial: 'O1', role: 'PM' },
];

export const memberById = (id: string | null) =>
  id ? MEMBERS.find((m) => m.id === id) ?? null : null;

export const statusLabel = (s: Status) => STATUSES.find((x) => x.id === s)?.label ?? s;
export const priorityLabel = (p: Priority) => PRIORITIES.find((x) => x.id === p)?.label ?? p;

/* ── 날짜 ─────────────────────────────────────────── */

/** Date → 이 기기 시간대의 YYYY-MM-DD. toISOString 은 UTC 라 한국에서는 오전 9시 전이 전날로 나온다 */
export const localISO = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** 오늘(이 기기 시간대) YYYY-MM-DD */
export const localToday = () => localISO(new Date());

/** createdAt · updatedAt 같은 시각 문자열 → 이 기기 시간대의 날짜. 읽지 못하면 앞 10글자 */
export const localDay = (stamp: string) => {
  const d = new Date(stamp);
  return Number.isNaN(d.getTime()) ? stamp.slice(0, 10) : localISO(d);
};

/* ── 문서 ─────────────────────────────────────────── */

export interface Doc {
  id: string;
  title: string;
  /** 상위 문서 id - 최상위는 null */
  parentId: string | null;
  /** 마크다운 본문 - 문법은 docMarkdown.ts */
  body: string;
  /** Member.id */
  author: string;
  labels: string[];
  /** 같은 깊이에서의 정렬 */
  order: number;
  createdAt: string;
  updatedAt: string;
  /** 제목 앞의 이모지. 없으면 '' */
  icon: string;
  /** 마지막으로 제목 · 본문을 고친 사람(Member.id). 모르면 null */
  updatedBy: string | null;
  /** 휴지통에 넣은 시각 - null 이면 살아 있는 문서. 아래 문서는 함께 숨는다 */
  trashedAt: string | null;
  trashedBy: string | null;
}

/** 문서의 예전 모습 - 새로 고치기 시작하기 직전의 제목 · 본문 */
export interface DocVersion {
  id: string;
  docId: string;
  title: string;
  body: string;
  /** 이 모습으로 마지막에 고친 사람 */
  editedBy: string | null;
  /** 이 모습이 저장된 시각 */
  editedAt: string;
}

/** 문서 댓글 - parentId 가 있으면 그 댓글의 답글(한 단계만) */
export interface DocComment {
  id: string;
  docId: string;
  parentId: string | null;
  author: string;
  body: string;
  /** 맨 위 댓글만 - 해결되어 접어 둔 스레드 */
  resolved: boolean;
  /** 지운 댓글 - 답글이 이어지게 자리만 남긴다 */
  removed: boolean;
  createdAt: string;
  /** 본문을 고친 시각. createdAt 과 다르면 '수정됨' */
  updatedAt: string;
}

/** 새 문서를 만들 때 고르는 양식 */
export interface DocTemplate {
  id: string;
  name: string;
  hint: string;
  title: string;
  body: string;
}

const dateLine = '작성일 · 작성자를 채우고 시작하세요.';

export const DOC_TEMPLATES: DocTemplate[] = [
  {
    id: 'blank',
    name: '빈 문서',
    hint: '아무 틀 없이 시작',
    title: '제목 없는 문서',
    body: '',
  },
  {
    id: 'meeting',
    name: '회의록',
    hint: '참석자 · 논의 · 결정 · 액션 아이템',
    title: '회의록',
    body: [
      '## 개요', '', '| 항목 | 내용 |', '| --- | --- |', '| 일시 |  |',
      '| 참석 |  |', '| 안건 |  |', '', '## 논의', '', '- ', '',
      '## 결정', '', '> 결정된 내용만 적습니다. 논의 중인 것은 위에 둡니다.', '',
      '- ', '', '## 할 일', '', '| 내용 | 담당 | 기한 |', '| --- | --- | --- |',
      '|  |  |  |', '',
    ].join('\n'),
  },
  {
    id: 'plan',
    name: '기획서',
    hint: '목표 · 규칙 · 화면 흐름 · 데이터 · 예외 · QA',
    title: '기획서',
    body: [
      '| 항목 | 내용 |', '| --- | --- |', '| 프로젝트 |  |', '| 담당 기획 |  |', '| 담당 개발 |  |', '| 상태 | 초안 |', '',
      '## 한 줄 요약', '', '이 기능이 플레이어에게 무엇을 주는지 한 문장으로.', '',
      '## 목표', '', '> 끝났을 때 무엇이 달라져야 하는지. 재미 · 지표 · 일정 중 무엇을 위한 것인지 적습니다.', '', '- ', '',
      '## 규칙', '', '### 기본 규칙', '', '1. ', '', '### 조건 · 수치', '',
      '| 항목 | 값 | 설명 |', '| --- | --- | --- |', '|  |  |  |', '',
      '## 화면 흐름', '', '> 화면 캡처나 와이어프레임을 붙여 넣고, 누르면 어디로 가는지 적습니다.', '',
      '| 순서 | 화면 | 플레이어 행동 | 결과 |', '| --- | --- | --- | --- |', '| 1 |  |  |  |', '',
      '## 데이터', '', '| 이름 | 종류 | 기본값 | 설명 |', '| --- | --- | --- | --- |', '|  |  |  |  |', '',
      '## 예외 · 엣지 케이스', '', '- 네트워크가 끊기면: ', '- 중간에 앱을 끄면: ', '- 값이 0 이거나 최대이면: ', '',
      '## QA 확인 목록', '', '> 빌드 파일 화면에서 이 목록으로 시험합니다.', '', '- [ ] ', '',
      '## 열린 질문', '', '- ', '',
    ].join('\n'),
  },
  {
    id: 'spec',
    name: '요구사항 정의서',
    hint: '배경 · 범위 · 화면 · 완료 조건',
    title: '요구사항 정의서',
    body: [
      '## 배경', '', '무엇 때문에 만드는지 한 문단으로.', '',
      '## 범위', '', '### 포함', '', '- ', '', '### 제외', '', '- ', '',
      '## 화면', '', '| 화면 | 설명 | 비고 |', '| --- | --- | --- |', '|  |  |  |', '',
      '## 완료 조건', '', '> 이 항목이 전부 참이면 끝난 것으로 본다.', '', '- [ ] ', '',
      '## 열린 질문', '', '- ', '',
    ].join('\n'),
  },
  {
    id: 'adr',
    name: '기술 결정 기록',
    hint: '맥락 · 선택지 · 결정 · 결과',
    title: '기술 결정 기록',
    body: [
      '> 상태: 제안 | 채택 | 폐기', '', '## 맥락', '',
      '어떤 상황에서 이 결정이 필요해졌는지.', '',
      '## 검토한 선택지', '', '| 안 | 장점 | 단점 |', '| --- | --- | --- |',
      '|  |  |  |', '', '## 결정', '', '채택한 안과 그 이유.', '',
      '## 결과', '', '이 결정으로 무엇이 쉬워지고 무엇이 어려워지는지.', '',
    ].join('\n'),
  },
  {
    id: 'handover',
    name: '인수인계 문서',
    hint: '구성 · 배포 · 계정 · 주의점',
    title: '인수인계 문서',
    body: [
      '## 저장소', '', '| 항목 | 값 |', '| --- | --- |', '| 저장소 |  |',
      '| 기본 브랜치 |  |', '', '## 실행', '', '```', 'npm install', 'npm run dev',
      '```', '', '## 배포', '', '- ', '', '## 계정 · 권한', '',
      '> 비밀번호와 키는 이 문서에 적지 않습니다. 보관 위치만 적습니다.', '', '- ', '',
      '## 알아둘 점', '', '- ', '',
    ].join('\n'),
  },
  {
    id: 'retro',
    name: '회고',
    hint: '잘된 것 · 아쉬운 것 · 다음에 할 것',
    title: '회고',
    body: [
      '## 돌아보는 기간', '', dateLine, '', '## 잘된 것', '', '- ', '',
      '## 아쉬운 것', '', '- ', '', '## 다음에 바꿀 것', '',
      '> 다음 주기에 실제로 실행할 것만 적습니다.', '', '- ', '',
    ].join('\n'),
  },
  {
    id: 'project',
    name: '프로젝트 정보',
    hint: '개요 · 고객 · 담당 개발자 · 관련 작업',
    title: '프로젝트 이름',
    body: [
      '## 개요', '', '무엇을 누구에게 만들어 주는지 한 문단으로.', '',
      '## 고객 · 연락 창구', '', '| 항목 | 내용 |', '| --- | --- |', '| 고객 |  |', '| 연락 창구 |  |', '',
      '## 담당 개발자', '', '> 개발자 문서를 문서 링크로 걸면 마인드맵에서 이 문서와 점선으로 이어집니다.', '', '- ', '',
      '## 관련 작업', '', '> 작업 번호를 적으면 마인드맵에서 이 문서에 작업이 붙습니다.', '', '- ', '',
      '## 주요 결정 · 회의록', '', '> 회의록 · 요구사항은 이 문서 아래에 하위 문서로 만듭니다.', '', '- ', '',
    ].join('\n'),
  },
  {
    id: 'people',
    name: '개발자 정보',
    hint: '역할 · 맡은 프로젝트 · 기술 · 연락',
    title: '팀원 이름',
    body: [
      '> 제목을 팀원 이름과 똑같이 쓰면 마인드맵에 그 사람이 맡은 작업 수가 붙습니다.', '',
      '## 역할', '', '- ', '',
      '## 맡은 프로젝트', '', '> 프로젝트 문서를 문서 링크로 걸면 마인드맵에서 점선으로 이어집니다.', '', '- ', '',
      '## 다루는 기술 · 도구', '', '- ', '',
      '## 연락 · 일하는 시간', '', '| 항목 | 내용 |', '| --- | --- |', '| 연락 |  |', '| 일하는 시간 |  |', '',
      '## 인수인계 메모', '', '- ', '',
    ].join('\n'),
  },
];

/* ── 개인 메모 ────────────────────────────────────── */

/** 쓴 사람만 보는 메모 - 팀 위키와 달리 다른 팀원에게 보이지 않는다 */
export interface Memo {
  id: string;
  /** Member.id - 쓴 사람. Supabase 모드에서는 이 사람만 읽고 쓴다(RLS) */
  owner: string;
  /** 비워 둘 수 있다 - 목록에는 본문 첫 줄이 대신 나온다 */
  title: string;
  /** 꾸밈 없는 글 */
  body: string;
  createdAt: string;
  updatedAt: string;
}

/* ── 보고(일간 · 주간) ────────────────────────────── */

/**
 * 보고 명단의 한 사람. 2026-11-17 부터 가입해 승인된 팀원은 저절로 들어오고(서버 트리거), 관리자가 사람마다
 * 보이기 · 빼기 · 순서를 고른다. 계정이 없는 사람도 관리자가 이름으로 넣을 수 있다
 */
export interface ReportPerson {
  id: string;
  /** 넣을 때의 이름 - 계정이 이어져 있으면 화면은 계정의 지금 이름을 쓴다 */
  name: string;
  /** 연결한 팀원 계정(Member.id). 비워 두면 이름이 같은 계정을 쓴다 */
  member: string | null;
  /** 스크럼 순서. 작을수록 위 */
  order: number;
  /** 참이면 일간 · 주간보고에 뜨지 않는다(적은 보고는 남는다) */
  hidden: boolean;
}

/*
 * 2026-11-17 2판 - 팀이 Confluence 에서 쓰던 양식을 따른다.
 *   일간(스크럼): 사람마다 프로젝트 줄(완료 · 예정)과 블로커 · 공유사항.
 *   주간: 사람마다 요약 · 프로젝트 표(완료 · 진행 중 · 다음 주 계획) · 이슈 / 요청 사항 · PM 피드백, 맨 위에 PM 의 팀 요약.
 * 칸 글은 한 줄에 한 가지 - 앞 공백(두 칸 · Tab)은 하위 줄, 끝의 '· 1일'은 소요기간, URL · Jira 번호는 링크로 보인다.
 */

/** 일간보고의 프로젝트 한 줄 - 이름을 비우면 '기타'로 묶는다 */
export interface DailyProject {
  /** 줄 구분용(한 사람의 보고 안에서만 겹치지 않으면 된다) */
  id: string;
  project: string;
  done: string;
  plan: string;
}

/** 주간보고의 프로젝트 한 줄 */
export interface WeeklyProject {
  id: string;
  project: string;
  done: string;
  doing: string;
  next: string;
}

/** 일간보고(스크럼) - 하루 · 한 사람에 하나 */
export interface DailyEntry {
  /** `${day}:${person}` - 두 사람이 같은 칸을 처음 적어도 한 줄로 모인다 */
  id: string;
  /** YYYY-MM-DD */
  day: string;
  /** ReportPerson.id */
  person: string;
  /** 적을 때의 이름 - 명단에서 빠져도 그날 보고에 남는다 */
  name: string;
  projects: DailyProject[];
  /**
   * 2026-11-16 판의 완료 · 예정 글. projects 가 비어 있을 때만 이름 없는 프로젝트 한 줄로 보이고,
   * 그 보고를 새로 고치면 projects 로 옮기며 비운다
   */
  done: string;
  plan: string;
  blocker: string;
  /** 마지막으로 고친 팀원(Member.id) - Supabase 모드에서는 DB 가 적는다 */
  updatedBy: string | null;
  updatedAt: string;
}

/** 주간보고 - 한 주 · 한 사람에 하나 */
export interface WeeklyEntry {
  /** `${week}:${person}` */
  id: string;
  /** 그 주 월요일 YYYY-MM-DD */
  week: string;
  person: string;
  name: string;
  /** 이번 주 핵심 한두 줄 */
  summary: string;
  projects: WeeklyProject[];
  /** 아직 풀리지 않은 블로커 · 결정이나 도움이 필요한 것 */
  issues: string;
  /** PM 이 남기는 작성 피드백 */
  feedback: string;
  updatedBy: string | null;
  updatedAt: string;
}

/**
 * 한 주의 팀 요약 - 한 주에 하나(id = 그 주 월요일). PM 이 팀원 요약을 읽고 적는다.
 * status 는 2026-11-16 판의 확정 표시 - final 이면 서버가 요약 고침을 거절하므로 먼저 다시 연다
 */
export interface WeeklyTeam {
  id: string;
  summary: string;
  status: 'draft' | 'final';
  updatedBy: string | null;
  updatedAt: string;
}
