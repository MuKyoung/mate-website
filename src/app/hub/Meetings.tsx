'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DocEditor, { type WikiRefs } from './DocEditor';
import { plainText } from './docMarkdown';
import { useMembers } from './members';
import { isRemote } from './supabase';
import { localToday, type Doc, type Member, type Task } from './types';
import {
  Avatar, IconArrow, IconPlus, IconSearch, MoreMenu, PageHead, PhoneHead,
  tmBtn, tmBtnPrimary, tmCard, tmFieldBase, tmGhostBtn, tmGhostDanger, tmInput, tmLabel, useConfirm, usePhone,
} from './ui';
import {
  MEETING_GUESTS_MAX, MEETING_PLACE_MAX, MEETING_TITLE_MAX, useMeetingStore,
  type Meeting, type MeetingStore, type MeetingText,
} from './meetingStore';

/*
 * 회의록(문서 > 회의록) - 팀이 함께 보는 회의 기록.
 * 왼쪽에 회의한 날 순서의 목록(달마다 묶음), 오른쪽에 고른 회의록. 회의한 날 · 시각 · 장소 · 참석자는 칸으로 적고
 * 안건 · 논의 · 결정 · 할 일은 팀 위키 편집기(DocEditor)로 적는다 - 마크다운 저장, 그림 붙여 넣기, / 메뉴, [[ 문서 · 작업 링크.
 * 쓰는 중인 회의록은 이 브라우저에 저절로 임시 저장되어, 다른 화면에 다녀오거나 창을 닫아도 이어 쓴다.
 * 회의록 주소는 /hub/?meeting=<id> - 링크 복사로 팀원에게 보낸다.
 * 좁은 화면: 목록과 회의록을 하나씩 보고 '목록' 단추로 돌아간다(내 메모와 같다).
 */

/** snap = 고치기 시작할 때의 모습(없으면 새 회의록) - 그사이 다른 팀원이 고쳤는지 저장할 때 견준다 */
type Route = { kind: 'view' } | { kind: 'edit'; snap: Meeting | null };

const DRAFT_KEY = 'mate.taskmanager.meetings.drafts.v1';

/** 새 회의록의 처음 본문 - 팀 위키 '회의록' 양식에서 일시 · 참석 표를 뺀 것(그 둘은 칸으로 적는다) */
const TEMPLATE = [
  '## 안건', '', '- ', '',
  '## 논의', '', '- ', '',
  '## 결정', '', '> 결정된 내용만 적습니다. 논의 중인 것은 위에 둡니다.', '', '- ', '',
  '## 할 일', '', '| 내용 | 담당 | 기한 |', '| --- | --- | --- |', '|  |  |  |', '',
].join('\n');

/** 쓰기 화면 스크롤 - 넓은 화면의 Hub 셸은 본문을 화면 높이에 가두므로 제 스크롤 칸이 있어야 한다(좁은 · 낮은 화면은 셸이 스크롤) */
const scrollBox =
  '-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-6 pt-0.5 max-[900px]:flex-none max-[900px]:overflow-visible '
  + '[@media(max-height:500px)]:flex-none [@media(max-height:500px)]:overflow-visible';

const messageCard =
  'flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 rounded-tm border border-tm-line bg-tm-card px-6 py-16 text-center shadow-tm';

/* ── 작은 도움 ─────────────────────────────────────────── */

const pad = (n: number) => String(n).padStart(2, '0');
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

function parseDay(date: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** '2026. 11. 27. (금)' */
function dayLabel(date: string): string {
  const d = parseDay(date);
  return d ? `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}. (${WEEKDAYS[d.getDay()]})` : date;
}

/** 목록의 달 묶음 - '2026년 11월' */
function monthLabel(date: string): string {
  const d = parseDay(date);
  return d ? `${d.getFullYear()}년 ${d.getMonth() + 1}월` : '날짜 없음';
}

/** '오후 2:00' */
function timeLabel(time: string | null): string {
  const m = time ? /^(\d{1,2}):(\d{2})/.exec(time) : null;
  if (!m) return '';
  const h = Number(m[1]);
  return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${m[2]}`;
}

/** 쓴 때 · 고친 때 - '2026. 11. 27. 14:05' */
function stampLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}. ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 최근 회의가 위로 - 같은 날은 늦은 시각부터, 시각이 없으면 나중에 쓴 것부터 */
const byWhen = (a: Meeting, b: Meeting) =>
  b.date.localeCompare(a.date) || (b.time ?? '').localeCompare(a.time ?? '') || b.createdAt.localeCompare(a.createdAt);

/** 본문 → 찾기용 글. 같은 본문은 다시 풀지 않는다 */
const textCache = new Map<string, string>();
function bodyText(body: string): string {
  const hit = textCache.get(body);
  if (hit !== undefined) return hit;
  let text = '';
  try {
    text = plainText(body);
  } catch {
    text = body.replace(/[#>*_`~[\]()!|-]+/g, ' ');
  }
  text = text.toLowerCase();
  if (textCache.size > 300) textCache.clear();
  textCache.set(body, text);
  return text;
}

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s);

/* 임시 저장 - 사람 · 회의록(새 회의록은 new)마다 하나 */
interface Draft extends MeetingText { savedAt: string }
const draftKey = (me: string, id: string | null) => `${me}:${id ?? 'new'}`;
function readDrafts(): Record<string, Draft> {
  try {
    const v = JSON.parse(window.localStorage.getItem(DRAFT_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, Draft>) : {};
  } catch {
    return {};
  }
}
function writeDraft(key: string, d: Draft | null) {
  try {
    const all = readDrafts();
    if (d) all[key] = d;
    else delete all[key];
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

function IconLink({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2L10 5.8M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1.1-1.1" />
    </svg>
  );
}

/* ── 화면 ─────────────────────────────────────────────── */

export interface MeetingsProps {
  me: string;
  /** 남이 쓴 회의록 지우기. 브라우저 저장 모드는 계정이 없어 누구나 */
  admin: boolean;
  docs: Doc[];
  tasks: Task[];
  onOpenDoc(id: string): void;
  onTaskOpen(key: string): void;
  onNotice(text: string, tone?: 'ok' | 'err'): void;
}

export default function Meetings({ me, admin, docs, tasks, onOpenDoc, onTaskOpen, onNotice }: MeetingsProps) {
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;
  const store = useMeetingStore({ onError: (text) => noticeRef.current(text, 'err') });
  const members = useMembers();
  const [confirm, confirmNode] = useConfirm();

  /** 회의록 링크(?meeting=<id>)로 들어왔으면 그 회의록부터 */
  const [linked] = useState(() => (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('meeting')));
  const [activeId, setActiveId] = useState<string | null>(linked);
  const [route, setRoute] = useState<Route>({ kind: 'view' });
  /** 좁은 화면에서 목록을 보는 중인가. 넓은 화면은 목록과 회의록이 늘 함께 보여 이 값을 쓰지 않는다 */
  const [listing, setListing] = useState(!linked);
  const phone = usePhone();
  const [query, setQuery] = useState('');
  const [mineOnly, setMineOnly] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const nameOf = useCallback(
    (id: string | null) => members.find((m) => m.id === id)?.name ?? (id ? '떠난 팀원' : '알 수 없음'),
    [members],
  );

  const sorted = useMemo(() => store.meetings.slice().sort(byWhen), [store.meetings]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sorted.filter((m) => (!mineOnly || m.attendees.includes(me))
      && (!q || m.title.toLowerCase().includes(q) || m.place.toLowerCase().includes(q) || m.guests.toLowerCase().includes(q)
        || m.attendees.some((id) => nameOf(id).toLowerCase().includes(q)) || bodyText(m.body).includes(q)));
  }, [sorted, query, mineOnly, me, nameOf]);

  /** 달마다 묶는다 - 목록이 이미 날짜 순이라 이어진 것끼리 */
  const groups = useMemo(() => {
    const out: { month: string; items: Meeting[] }[] = [];
    shown.forEach((m) => {
      const month = monthLabel(m.date);
      const last = out[out.length - 1];
      if (last && last.month === month) last.items.push(m);
      else out.push({ month, items: [m] });
    });
    return out;
  }, [shown]);

  const active = activeId ? sorted.find((m) => m.id === activeId) ?? null : null;
  const usable = store.ready && !store.missing && !store.loadError;

  /* 고른 회의록이 없거나 사라졌으면(다른 곳에서 지웠다) 가장 최근 회의록을 고른다 */
  const linkSeen = useRef(false);
  useEffect(() => {
    if (!usable) return;
    if (active) {
      linkSeen.current = true;
      return;
    }
    if (activeId) {
      if (!linkSeen.current && activeId === linked) noticeRef.current('링크의 회의록을 찾을 수 없습니다. 지워졌을 수 있습니다.', 'err');
      setListing(true);
    }
    linkSeen.current = true;
    setActiveId(sorted[0]?.id ?? null);
  }, [usable, active, activeId, linked, sorted]);

  /* 회의록 주소(?meeting=) - 보는 회의록을 주소에 적고, 회의록 화면을 떠나면 지운다. 읽기 전에는 들어온 주소를 건드리지 않는다 */
  useEffect(() => {
    if (!usable) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('meeting') === activeId) return;
    if (activeId) url.searchParams.set('meeting', activeId);
    else url.searchParams.delete('meeting');
    window.history.replaceState(window.history.state, '', url);
  }, [usable, activeId]);
  useEffect(() => () => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('meeting')) return;
    url.searchParams.delete('meeting');
    window.history.replaceState(window.history.state, '', url);
  }, []);

  /* ── 위키 편집기에 넘기는 것 ── */

  const docRefs = useMemo(
    () => docs.map((d) => ({ id: d.id, title: d.title || '제목 없음', icon: d.icon, gone: !!d.trashedAt, parentId: d.parentId, order: d.order })),
    [docs],
  );
  const taskRefs = useMemo(() => tasks.map((t) => ({ key: t.key, title: t.title, status: t.status })), [tasks]);
  // 위 화면이 넘기는 함수는 그릴 때마다 새것이라 ref 로 들고, 편집기에 주는 묶음은 바뀌지 않게 둔다
  const jump = useRef({ onOpenDoc, onTaskOpen });
  jump.current = { onOpenDoc, onTaskOpen };
  const refs = useMemo<WikiRefs>(() => ({
    docs: docRefs,
    tasks: taskRefs,
    openDoc: (id) => jump.current.onOpenDoc(id),
    openTask: (key) => jump.current.onTaskOpen(key),
    fileUrl: store.fileUrl,
    notice: (text) => noticeRef.current(text, 'err'),
  }), [docRefs, taskRefs, store.fileUrl]);

  /* ── 동작 ── */

  const open = (id: string) => {
    setActiveId(id);
    setListing(false);
  };

  const removeMeeting = async (m: Meeting) => {
    const ok = await confirm({
      title: '이 회의록을 삭제할까요?',
      body: (
        <>
          <b className="block [overflow-wrap:anywhere]">{short(m.title)}</b>
          삭제한 뒤에는 되돌릴 수 없습니다.
        </>
      ),
      ok: '삭제', tone: 'danger',
    });
    if (!ok) return;
    store.remove(m.id);
    onNotice('회의록을 삭제했습니다.', 'ok');
    setActiveId(null);
    setListing(true);
  };

  const copyLink = async (m: Meeting) => {
    const url = `${window.location.origin}/hub/?meeting=${m.id}`;
    try {
      await navigator.clipboard.writeText(url);
      onNotice('회의록 주소를 복사했습니다. 팀원에게 붙여 넣어 보내세요.', 'ok');
    } catch {
      onNotice(`복사하지 못했습니다. 주소: ${url}`, 'err');
    }
  };

  /* 처음 목록을 읽지 못했을 때 - 저장소가 저절로도 다시 읽지만 바로 해 볼 수 있게 */
  const retryLoad = async () => {
    setRetrying(true);
    try {
      await store.reload();
    } finally {
      setRetrying(false);
    }
  };

  /* ── 상태 화면 ── */

  if (!store.ready) {
    return (
      <div className="grid min-h-[240px] flex-1 place-items-center text-[15px] text-tm-sub" aria-busy>회의록을 불러오는 중…</div>
    );
  }
  if (store.missing) {
    return (
      <div className={`${tmCard} mx-auto mt-6 flex max-w-[620px] flex-col items-start gap-3 p-8`}>
        <p className="text-[20px] font-extrabold text-tm-deep">회의록을 아직 열 수 없습니다</p>
        <p className="text-[15.5px] leading-[1.7] text-tm-ink">
          서버에 회의록 표가 없습니다. 관리자가 <b className="font-bold">supabase/taskmanager.sql</b> 의 ‘회의록’ 블록을
          Supabase SQL Editor 에서 실행한 뒤 이 화면을 새로 고치면 바로 쓸 수 있습니다.
        </p>
        <button type="button" className={tmBtn} onClick={() => window.location.reload()}>새로 고침</button>
      </div>
    );
  }

  if (route.kind === 'edit') {
    return (
      <>
        <div className={scrollBox}>
          {/* 고칠 회의록이 바뀌면 칸을 새로 세운다 */}
          <Editor key={route.snap?.id ?? 'new'} me={me} snap={route.snap} store={store} refs={refs} members={members}
            nameOf={nameOf} confirm={confirm} onNotice={onNotice}
            onDone={(id) => {
              setRoute({ kind: 'view' });
              if (id) {
                setQuery('');
                setMineOnly(false);
                open(id);
              }
            }} />
        </div>
        {confirmNode}
      </>
    );
  }

  const today = localToday();
  const canRemove = (m: Meeting) => admin || m.author === me;

  return (
    <>
      <PageHead title="회의록" lead="팀이 함께 보는 회의 기록입니다. 회의한 날과 참석자를 적고 안건 · 결정 · 할 일을 남깁니다."
        phone={active && !listing ? {
          title: '회의록', back: { label: '회의록 목록으로', go: () => setListing(true) },
          tools: (
            <>
              <button type="button" onClick={() => setRoute({ kind: 'edit', snap: active })} className="tm-press h-11 rounded-full px-3.5 text-[14.5px] font-bold text-tm-blue">수정</button>
              <MoreMenu label="회의록 메뉴" items={[
                { label: '링크 복사', onSelect: () => void copyLink(active) },
                ...(canRemove(active) ? [{ label: '회의록 삭제', danger: true, sep: true, onSelect: () => void removeMeeting(active) }] : []),
              ]} />
            </>
          ),
        } : {
          search: sorted.length > 0 ? { value: query, onChange: setQuery, placeholder: '회의록 검색' } : undefined,
          tabs: sorted.length > 0 ? {
            label: '회의록 보기', value: mineOnly ? 'mine' : 'all', onPick: (v) => setMineOnly(v === 'mine'),
            items: [{ id: 'all', label: '전체 회의' }, { id: 'mine', label: '내가 참석한 회의' }],
          } : undefined,
          primary: { label: '새 회의록', onClick: () => setRoute({ kind: 'edit', snap: null }) },
        }}>
        <button type="button" onClick={() => setRoute({ kind: 'edit', snap: null })} className={`${tmBtnPrimary} max-[720px]:ml-auto`}>
          <IconPlus />
          새 회의록
        </button>
      </PageHead>

      {sorted.length === 0 ? (
        store.loadError ? (
          /* 처음 목록을 읽지 못했다 - '회의록이 없습니다'로 보이면 다 지워진 줄 안다 */
          <div role="alert" className={messageCard}>
            <p className="text-[20px] font-extrabold text-tm-deep">회의록을 불러오지 못했습니다</p>
            <p className="mb-3 max-w-[44ch] text-[15.5px] leading-[1.7] text-tm-ink">{store.loadError}</p>
            <button type="button" onClick={() => void retryLoad()} disabled={retrying} className={tmBtnPrimary}>
              {retrying ? '다시 읽는 중…' : '다시 시도'}
            </button>
          </div>
        ) : (
          <div className={messageCard}>
            <p className="text-[20px] font-extrabold text-tm-deep">아직 회의록이 없습니다</p>
            <p className="mb-3 max-w-[44ch] text-[15.5px] leading-[1.7] text-tm-ink">
              회의가 끝나면 안건 · 결정 · 할 일을 남겨 두세요.<br />
              팀원 모두가 함께 보고 고칩니다.
            </p>
            <button type="button" onClick={() => setRoute({ kind: 'edit', snap: null })} className={tmBtnPrimary}>
              <IconPlus />
              첫 회의록 쓰기
            </button>
          </div>
        )
      ) : (
        <div className="tm-fill tm-flow-1 flex min-h-0 flex-1 gap-5">

          {/* 회의록 목록 */}
          <aside className={`${listing ? 'flex' : 'hidden'} min-h-0 w-full flex-col overflow-hidden rounded-tm border border-tm-line bg-tm-card shadow-tm
                             md:flex md:w-[340px] md:shrink-0`}>
            <div className="flex flex-none flex-col gap-2.5 border-b border-tm-line p-3 max-[720px]:hidden">
              <div className="relative">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-tm-sub">
                  <IconSearch size={17} />
                </span>
                {/* 좁은 화면에서도 보이는 칸이라 16px - iOS 가 누를 때 화면을 확대하지 않게 */}
                <input value={query} onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur(); } }}
                  placeholder="회의록 검색" aria-label="회의록 검색"
                  className={`${tmFieldBase} h-11 w-full pl-10 pr-3 text-[16px]`} />
              </div>
              <div className="flex items-center justify-between gap-2 px-0.5">
                <button type="button" aria-pressed={mineOnly} onClick={() => setMineOnly((v) => !v)}
                  className={`inline-flex h-8 items-center rounded-full border px-3 text-[13px] font-bold transition-colors duration-150
                              [@media(pointer:coarse)]:h-11 ${
                    mineOnly ? 'border-tm-blue bg-tm-blue text-white' : 'border-tm-edge bg-tm-card text-tm-ink hover:border-tm-blue hover:bg-tm-tint'}`}>
                  내가 참석한 회의
                </button>
                <span className="text-[13px] tabular-nums text-tm-sub">
                  {shown.length === sorted.length ? `${sorted.length}건` : `${shown.length} / ${sorted.length}건`}
                </span>
              </div>
            </div>

            <nav aria-label="회의록 목록" className="tm-flow-body min-h-0 flex-1 overflow-y-auto p-2">
              {shown.length === 0 ? (
                <p className="px-2 py-8 text-center text-[14px] text-tm-sub">찾는 회의록이 없습니다.</p>
              ) : groups.map((g) => (
                <section key={g.month} aria-label={g.month}>
                  <h2 className="px-2 pb-1 pt-2.5 text-[12.5px] font-bold text-tm-sub">{g.month}</h2>
                  <ul className="space-y-0.5">
                    {g.items.map((m) => {
                      const on = !phone && m.id === active?.id;
                      const d = parseDay(m.date);
                      const who = m.attendees.length
                        ? `${nameOf(m.attendees[0])}${m.attendees.length > 1 ? ` 외 ${m.attendees.length - 1}명` : ''}`
                        : m.guests.trim() || '참석자 없음';
                      const mark = m.date === today ? '오늘' : m.date > today ? '예정' : '';
                      return (
                        <li key={m.id}>
                          <button type="button" onClick={() => open(m.id)} aria-current={on ? 'page' : undefined}
                            className={`flex w-full items-center gap-3 rounded-tm-sm px-2.5 py-2 text-left transition-colors duration-150 ${
                              on ? 'bg-tm-blue text-white focus-visible:outline-white' : 'text-tm-ink hover:bg-tm-tint'}`}>
                            <span aria-hidden className={`flex h-12 w-12 flex-none flex-col items-center justify-center gap-0.5 rounded-tm-sm ${
                              on ? 'bg-white/15 text-white' : 'bg-tm-tint text-tm-deep'}`}>
                              <b className="text-[17px] font-extrabold leading-none tabular-nums">{d ? d.getDate() : '-'}</b>
                              <small className="text-[12px] font-semibold leading-none">{d ? WEEKDAYS[d.getDay()] : ''}</small>
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex min-w-0 items-center gap-1.5">
                                <b className={`min-w-0 truncate text-[14.5px] font-bold ${on ? 'text-white' : 'text-tm-ink'}`}>{m.title}</b>
                                {mark && (
                                  <span className={`flex-none rounded-full px-1.5 py-px text-[12px] font-bold ${
                                    on ? 'bg-white/20 text-white' : 'bg-tm-tint text-tm-blue'}`}>{mark}</span>
                                )}
                              </span>
                              <span className={`mt-0.5 block truncate text-[13px] ${on ? 'text-white/80' : 'text-tm-sub'}`}>
                                <span className="sr-only">{dayLabel(m.date)} </span>
                                {m.time ? `${timeLabel(m.time)} · ` : ''}{who}
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </nav>
          </aside>

          {/* 고른 회의록 */}
          {active && (
            <article className={`${listing ? 'hidden' : 'flex'} tm-flow-clip min-w-0 flex-1 flex-col overflow-hidden rounded-tm border border-tm-line bg-tm-card shadow-tm md:flex`}>
              <div className="tm-flow-bar flex flex-none max-[720px]:hidden flex-wrap items-center gap-2 border-b border-tm-line px-7 py-3 max-[720px]:px-4 max-[360px]:gap-1.5 max-[360px]:px-3">
                <button type="button" onClick={() => setListing(true)} className={`${tmGhostBtn} md:hidden`}>
                  <IconArrow dir="left" />
                  목록
                </button>
                <div className="ml-auto flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => void copyLink(active)} aria-label="링크 복사" className={tmGhostBtn}><IconLink /><span className="max-[480px]:hidden">링크 복사</span></button>
                  <button type="button" onClick={() => setRoute({ kind: 'edit', snap: active })} className={tmGhostBtn}>수정</button>
                  {canRemove(active) && (
                    <button type="button" onClick={() => void removeMeeting(active)} className={tmGhostDanger}>삭제</button>
                  )}
                </div>
              </div>

              {/* 회의록을 바꾸면 칸을 새로 세운다 - 스크롤이 앞 회의록에서 넘어오지 않게 */}
              <div key={active.id} className="tm-flow-body min-h-0 flex-1 overflow-y-auto px-9 pb-10 pt-7 max-[900px]:px-6 max-[720px]:px-4 max-[720px]:pb-6 max-[720px]:pt-5">
                <div className="mx-auto max-w-[860px]">
                  <p className="text-[14.5px] font-bold tabular-nums text-tm-blue">
                    {dayLabel(active.date)}{active.time ? ` ${timeLabel(active.time)}` : ''}
                  </p>
                  <h1 className="mt-1.5 text-[28px] font-extrabold leading-[1.35] tracking-[-0.02em] text-tm-ink [overflow-wrap:anywhere] max-[720px]:text-[22px]">
                    {active.title}
                  </h1>

                  <dl className="mt-5 grid grid-cols-[72px_minmax(0,1fr)] gap-x-4 gap-y-3 border-y border-tm-line py-4 text-[15px] leading-[1.6]">
                    {active.place.trim() && (
                      <>
                        <dt className="font-bold text-tm-sub">장소</dt>
                        <dd className="text-tm-ink [overflow-wrap:anywhere]">{active.place}</dd>
                      </>
                    )}
                    <dt className="font-bold text-tm-sub">참석</dt>
                    <dd className="flex flex-wrap gap-x-3.5 gap-y-2 text-tm-ink">
                      {active.attendees.length === 0 && !active.guests.trim() && <span className="text-tm-sub">적지 않았습니다</span>}
                      {active.attendees.map((id) => (
                        <span key={id} className="inline-flex items-center gap-1.5">
                          <Avatar id={id} size={24} />
                          {nameOf(id)}
                        </span>
                      ))}
                      {active.guests.trim() && (
                        <span className="[overflow-wrap:anywhere]">
                          {active.attendees.length > 0 && <span className="text-tm-sub">외부 </span>}
                          {active.guests}
                        </span>
                      )}
                    </dd>
                    <dt className="font-bold text-tm-sub">작성</dt>
                    <dd className="tabular-nums text-tm-ink">
                      {nameOf(active.author)} <span className="text-tm-sub">{stampLabel(active.createdAt)}</span>
                      {new Date(active.updatedAt).getTime() - new Date(active.createdAt).getTime() > 60 * 1000 && (
                        <span className="text-tm-sub"> · {nameOf(active.updatedBy)} 수정 {stampLabel(active.updatedAt)}</span>
                      )}
                    </dd>
                  </dl>

                  {/* 읽기 화면 - 본문이 그림으로 끝나면 편집기가 그 그림을 고른 채로 열려 파란 테두리가 남는다. 읽기에서는 지운다 */}
                  <div className="mt-6 min-h-[80px] [&_.ProseMirror-selectednode]:!outline-none [&_.tm-image]:!outline-none">
                    {active.body.trim() ? (
                      <DocEditor key={active.id} body={active.body} editable={false} refs={refs} />
                    ) : (
                      <p className="py-4 text-[15px] text-tm-sub">본문이 없는 회의록입니다.</p>
                    )}
                  </div>
                </div>
              </div>
            </article>
          )}
        </div>
      )}

      {confirmNode}
    </>
  );
}

/* ── 쓰기 · 고치기 ─────────────────────────────────────── */

function Editor({ me, snap, store, refs, members, nameOf, confirm, onNotice, onDone }: {
  me: string;
  /** 고칠 회의록(고치기 시작할 때의 모습) - 없으면 새 회의록 */
  snap: Meeting | null;
  store: MeetingStore;
  refs: WikiRefs;
  members: Member[];
  nameOf(id: string | null): string;
  confirm: ReturnType<typeof useConfirm>[0];
  onNotice(text: string, tone?: 'ok' | 'err'): void;
  /** 저장한 회의록 id - 취소면 null */
  onDone(id: string | null): void;
}) {
  const key = draftKey(me, snap?.id ?? null);
  const base: MeetingText = snap
    ? { title: snap.title, date: snap.date, time: snap.time, place: snap.place, attendees: snap.attendees, guests: snap.guests, body: snap.body }
    : { title: '', date: localToday(), time: null, place: '', attendees: [me], guests: '', body: TEMPLATE };
  const [text, setText] = useState<MeetingText>(base);
  /** 편집기를 새로 세우는 열쇠 - 임시 저장을 불러오면 본문을 갈아 끼운다 */
  const [gen, setGen] = useState(0);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const dirty = useRef(false);
  const latest = useRef(text);
  latest.current = text;

  /* 처음 열 때 - 임시 저장이 있으면 이어 쓸지 묻는다 */
  useEffect(() => {
    const d = readDrafts()[key];
    const newer = d && (!snap || d.savedAt > snap.updatedAt);
    if (!d || !newer || (!String(d.title ?? '').trim() && !String(d.body ?? '').trim())) {
      titleRef.current?.focus();
      return;
    }
    void confirm({
      title: '임시 저장된 회의록이 있습니다',
      body: <>{stampLabel(d.savedAt)}에 저장한 ‘<b>{String(d.title ?? '').trim() || '제목 없음'}</b>’ 을(를) 이어서 쓸까요?</>,
      ok: '이어 쓰기', cancel: snap ? '저장된 회의록으로 고치기' : '새로 쓰기',
    }).then((ok) => {
      if (ok) {
        const { savedAt: at, ...rest } = d;
        setText({ ...base, ...rest, attendees: Array.isArray(rest.attendees) ? rest.attendees : base.attendees });
        setSavedAt(at);
        setGen((g) => g + 1);
        dirty.current = true;
      } else {
        writeDraft(key, null);
      }
      titleRef.current?.focus();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 고칠 때마다 0.6초 뒤 이 브라우저에 임시 저장 - 화면을 떠날 때도 남긴다 */
  const saveDraft = useCallback(() => {
    if (!dirty.current) return;
    const at = new Date().toISOString();
    if (writeDraft(key, { ...latest.current, savedAt: at })) setSavedAt(at);
  }, [key]);
  useEffect(() => {
    if (!dirty.current) return undefined;
    const t = setTimeout(saveDraft, 600);
    return () => clearTimeout(t);
  }, [text, saveDraft]);
  useEffect(() => () => saveDraft(), [saveDraft]);

  const change = (p: Partial<MeetingText>) => {
    dirty.current = true;
    setText((t) => ({ ...t, ...p }));
  };

  /** 참석자로 고를 사람 - 승인 대기 중인 계정은 빼고, 이미 참석자인 사람(떠난 팀원 포함)은 남긴다 */
  const people = useMemo(() => {
    const known = members.filter((m) => m.active !== false || text.attendees.includes(m.id)).map((m) => ({ id: m.id, name: m.name }));
    const gone = text.attendees.filter((id) => !members.some((m) => m.id === id)).map((id) => ({ id, name: '떠난 팀원' }));
    return [...known, ...gone];
  }, [members, text.attendees]);
  const toggle = (id: string) => change({
    attendees: text.attendees.includes(id) ? text.attendees.filter((x) => x !== id) : [...text.attendees, id],
  });
  const everyone = people.length > 0 && people.every((p) => text.attendees.includes(p.id));

  const save = async () => {
    const title = text.title.trim();
    if (!title) {
      onNotice('제목을 적어 주세요.', 'err');
      titleRef.current?.focus();
      return;
    }
    if (!parseDay(text.date)) {
      onNotice('회의한 날을 골라 주세요.', 'err');
      return;
    }
    const out: MeetingText = { ...text, title: title.slice(0, MEETING_TITLE_MAX), place: text.place.trim(), guests: text.guests.trim() };
    const now = snap ? store.meetings.find((m) => m.id === snap.id) ?? null : null;
    // 고치는 사이 다른 팀원이 저장했다 - 말없이 덮지 않는다(나중 저장이 남는다)
    if (snap && now && now.updatedAt !== snap.updatedAt && now.updatedBy !== me) {
      const ok = await confirm({
        title: '그사이 다른 팀원이 고쳤습니다',
        body: <><b>{nameOf(now.updatedBy)}</b> 님이 {stampLabel(now.updatedAt)}에 이 회의록을 고쳤습니다. 저장하면 그 내용 위에 내 내용이 남습니다.</>,
        ok: '내 내용으로 저장', cancel: '계속 쓰기', tone: 'danger',
      });
      if (!ok) return;
    }
    dirty.current = false;
    writeDraft(key, null);
    if (snap && now) {
      store.update(snap.id, out, me);
      onNotice('회의록을 고쳤습니다.', 'ok');
      onDone(snap.id);
    } else {
      const m = store.create(me, out);
      onNotice(snap ? '그사이 지워진 회의록이라 새 회의록으로 올렸습니다.' : '회의록을 올렸습니다.', 'ok');
      onDone(m.id);
    }
  };

  const cancel = async () => {
    const changed = dirty.current && (text.title.trim() || text.body.trim());
    if (changed) {
      saveDraft();
      const ok = await confirm({
        title: '쓰기를 그만둘까요?',
        body: '쓰던 내용은 이 브라우저에 임시 저장되어, 다음에 다시 열면 이어 쓸 수 있습니다.',
        ok: '나가기', cancel: '계속 쓰기',
      });
      if (!ok) return;
    }
    dirty.current = false;
    onDone(null);
  };

  const discard = async () => {
    const ok = await confirm({ title: '임시 저장을 지울까요?', body: '쓰던 내용이 모두 사라집니다.', ok: '지우기', tone: 'danger' });
    if (!ok) return;
    dirty.current = false;
    writeDraft(key, null);
    onDone(null);
  };

  return (
    <div className={`${tmCard} px-8 pb-8 pt-6 max-[900px]:px-5 max-[720px]:px-4 max-[720px]:pt-4`}>
      <div className="mx-auto flex max-w-[900px] flex-col gap-4">
        <PhoneHead title={snap ? '회의록 수정' : '새 회의록'} back={{ label: '쓰기 그만두기', go: () => void cancel() }}
          tools={
            <>
              <button type="button" onClick={() => void save()} className="tm-press h-9 flex-none rounded-full bg-tm-blue px-4 text-[14.5px] font-bold text-white disabled:opacity-50 [@media(pointer:coarse)]:h-11">저장</button>
              {savedAt && <MoreMenu label="회의록 쓰기 메뉴" items={[{ label: '임시 저장 지우기', danger: true, onSelect: () => void discard() }]} />}
            </>
          } />
        <div className="flex flex-wrap items-center gap-2.5 max-[720px]:hidden">
          <h1 className="mr-auto text-[22px] font-extrabold text-tm-deep">{snap ? '회의록 수정' : '새 회의록'}</h1>
          <span className="text-[13px] tabular-nums text-tm-sub max-[720px]:order-1 max-[720px]:flex-[1_1_55%]" aria-live="polite">
            {savedAt ? `임시 저장 ${stampLabel(savedAt).split(' ').pop()}` : '쓰는 대로 이 브라우저에 임시 저장됩니다'}
          </span>
          {savedAt && <button type="button" onClick={() => void discard()} className={`${tmGhostDanger} h-[38px] max-[720px]:order-1`}>임시 저장 지우기</button>}
          <button type="button" onClick={() => void cancel()} className={`${tmGhostBtn} h-[38px]`}>취소</button>
          <button type="button" onClick={() => void save()} className={`${tmBtnPrimary} h-[38px] px-5 text-[14px]`}>저장</button>
        </div>

        <div>
          <label className={tmLabel} htmlFor="meeting-title">제목</label>
          <input id="meeting-title" ref={titleRef} value={text.title} maxLength={MEETING_TITLE_MAX}
            onChange={(e) => change({ title: e.target.value })}
            placeholder="예: 11월 4주 주간 회의" className={`${tmInput} text-[18px] font-bold`} />
        </div>

        <div className="grid gap-3 min-[720px]:grid-cols-[190px_170px_minmax(0,1fr)]">
          <div>
            <label className={tmLabel} htmlFor="meeting-date">회의한 날</label>
            <input id="meeting-date" type="date" value={text.date} onChange={(e) => change({ date: e.target.value })} className={tmInput} />
          </div>
          <div>
            <label className={tmLabel} htmlFor="meeting-time">시작 시각 <span className="font-normal text-tm-sub">(선택)</span></label>
            <input id="meeting-time" type="time" value={text.time ?? ''} onChange={(e) => change({ time: e.target.value || null })} className={tmInput} />
          </div>
          <div>
            <label className={tmLabel} htmlFor="meeting-place">장소 <span className="font-normal text-tm-sub">(선택)</span></label>
            <input id="meeting-place" value={text.place} maxLength={MEETING_PLACE_MAX} onChange={(e) => change({ place: e.target.value })}
              placeholder="예: 회의실, 화상 회의 주소" className={tmInput} />
          </div>
        </div>

        <div role="group" aria-labelledby="meeting-people">
          <div className="mb-[7px] flex items-center justify-between gap-2">
            <p id="meeting-people" className="text-[14px] font-bold text-tm-ink">
              참석자 <span className="font-normal tabular-nums text-tm-sub">({text.attendees.length}명)</span>
            </p>
            <button type="button" onClick={() => change({ attendees: everyone ? [] : people.map((p) => p.id) })}
              className="rounded-md px-2 py-1 text-[13px] font-bold text-tm-blue transition-colors duration-150 hover:bg-tm-tint [@media(pointer:coarse)]:min-h-11">
              {everyone ? '모두 빼기' : '모두 고르기'}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {people.map((p) => {
              const on = text.attendees.includes(p.id);
              return (
                <button key={p.id} type="button" aria-pressed={on} onClick={() => toggle(p.id)}
                  className={`inline-flex h-10 items-center gap-2 rounded-full border pl-1.5 pr-3.5 text-[14.5px] font-semibold transition-colors duration-150
                              [@media(pointer:coarse)]:h-11 ${
                    on ? 'border-tm-blue bg-tm-tint text-tm-deep' : 'border-tm-edge bg-tm-card text-tm-sub hover:border-tm-blue hover:text-tm-ink'}`}>
                  <Avatar id={p.id} size={26} />
                  {p.name}
                  {/* 고른 사람은 색만이 아니라 표시로도 알린다 */}
                  {on && <span aria-hidden className="-mr-1 text-[13px] font-extrabold text-tm-blue">✓</span>}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className={tmLabel} htmlFor="meeting-guests">외부 참석자 <span className="font-normal text-tm-sub">(선택 · 이름을 쉼표로)</span></label>
          <input id="meeting-guests" value={text.guests} maxLength={MEETING_GUESTS_MAX} onChange={(e) => change({ guests: e.target.value })}
            placeholder="팀 밖에서 참석한 사람" className={tmInput} />
        </div>

        <div>
          <p className={tmLabel}>내용</p>
          <div className="min-h-[420px] rounded-tm-sm border border-tm-edge bg-tm-card px-6 py-5 focus-within:border-tm-blue max-[720px]:px-3.5 max-[720px]:py-3.5">
            <DocEditor key={gen} body={text.body} editable refs={refs}
              onChange={(md) => change({ body: md })}
              upload={store.upload} allowData={!isRemote}
              onNotice={onNotice} />
          </div>
          <p className="mt-2 text-[13px] leading-[1.6] text-tm-sub">
            / 를 누르면 표 · 체크 목록 · 그림 같은 것을 넣는 메뉴가 열립니다. [[ 를 치면 위키 문서나 작업을 겁니다.
          </p>
        </div>

        {/* 긴 회의록은 맨 위 단추까지 올라가지 않고 여기서 저장한다 */}
        <div className="flex flex-wrap justify-end gap-2.5 border-t border-tm-line pt-4">
          <button type="button" onClick={() => void cancel()} className={`${tmGhostBtn} h-[38px]`}>취소</button>
          <button type="button" onClick={() => void save()} className={`${tmBtnPrimary} h-[38px] px-5 text-[14px]`}>저장</button>
        </div>
      </div>
    </div>
  );
}
