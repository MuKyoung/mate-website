'use client';

/**
 * 오늘 - 휴대폰에서 Hub 를 켜면 먼저 나오는 화면(2026-12-23 사용자 요청).
 * 내 작업 중 오늘 마감인 것, 오늘 팀 일정, 아직 안 읽은 블로그 글을 한 화면에 모은다. 여기서 고치지는 않고 누르면 그 자리로 간다.
 * PC 에는 없다(TaskManagerClient 의 PHONE_QUERY).
 */

import { useEffect, useMemo, useState } from 'react';
import { useMembers } from './members';
import type { FeedPost } from './reads';
import { kindOf, useScheduleStore, type TeamEvent } from './scheduleStore';
import { involves, localDay, PRIORITIES, priorityLabel, statusLabel, type Task } from './types';
import {
  Avatar, DomainChip, DueBadge, IconChevron, IconPlus, PageHead, PAINT, PRIORITY_STYLE, STATUS_STYLE, tmBtnPrimary, tmCard, tmGhostBtn,
} from './ui';

const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
/** 한 칸에 먼저 보이는 줄 수 - 나머지는 '모두 보기'로 그 화면에서 */
const LATE_MAX = 10;
const POST_MAX = 5;

const rank = (t: Task) => PRIORITIES.find((p) => p.id === t.priority)?.rank ?? 9;
const lastDay = (ev: TeamEvent) => (ev.end < ev.start ? ev.start : ev.end);
const shortDay = (k: string) => `${Number(k.slice(5, 7))}월 ${Number(k.slice(8, 10))}일`;

/** 3분 전 · 어제 · 4일 전 - 위키의 ago 는 편집기까지 딸려 와 첫 화면이 무거워지므로 따로 둔다 */
function ago(stamp: string): string {
  const s = (Date.now() - Date.parse(stamp)) / 1000;
  if (Number.isNaN(s)) return '';
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  if (s < 86400 * 2) return '어제';
  return s < 86400 * 7 ? `${Math.floor(s / 86400)}일 전` : localDay(stamp);
}

/** 지금 시각 HH:MM - 1분마다. 끝난 일정을 흐리게, 지난 마감 시각을 빨갛게 하는 데 쓴다 */
function useClock(): string {
  const read = () => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const [now, setNow] = useState(read);
  useEffect(() => {
    const t = setInterval(() => setNow(read()), 60_000);
    const onShow = () => { if (document.visibilityState === 'visible') setNow(read()); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow); };
  }, []);
  return now;
}

/** 칸 하나 - 이름 · 수, 오른쪽은 그 화면으로 가는 글자 단추 */
function Block({ title, count, go, children }: {
  title: string; count?: number; go: { text: string; label: string; onClick(): void }; children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className={`${tmCard} flex-none px-2 pb-2`}>
      <div className="flex min-h-[52px] items-center gap-2 pl-2.5 pt-1">
        <h2 className="text-[17px] font-extrabold text-tm-deep">{title}</h2>
        {!!count && <span className="text-[15px] font-bold tabular-nums text-tm-blue">{count}</span>}
        <button type="button" onClick={go.onClick} aria-label={go.label}
          className="ml-auto min-h-11 rounded-tm-sm px-2.5 text-[14px] font-semibold text-tm-sub active:bg-tm-bg">{go.text}</button>
      </div>
      {children}
    </section>
  );
}

const Quiet = ({ children }: { children: React.ReactNode }) => (
  <p className="px-2.5 pb-3 pt-1 text-[15px] leading-[1.6] text-tm-sub">{children}</p>
);
const rowBtn = 'flex min-h-[56px] w-full items-center gap-3 rounded-tm-sm px-2.5 py-2 text-left transition-colors duration-150 hover:bg-tm-tint active:bg-tm-bg';

export interface TodayProps {
  me: string;
  tasks: Task[];
  /** 오늘 YYYY-MM-DD(이 기기 날짜) */
  today: string;
  /** 안 읽은 블로그 글, 새것부터. null 은 아직 읽는 중 */
  posts: FeedPost[] | null;
  /** 작업 목록을 읽지 못했다 */
  taskError: string | null;
  saved: { tone: 'ok' | 'busy' | 'warn'; text: string };
  onRetry(): void;
  onTask(id: string): void;
  onMine(): void;
  onSchedule(): void;
  onPost(id: string): void;
  onPosts(): void;
  onNew(): void;
  onNotice(text: string, tone?: 'ok' | 'err'): void;
}

export default function Today({ me, tasks, today, posts, taskError, saved, onRetry, onTask, onMine, onSchedule, onPost, onPosts, onNew, onNotice }: TodayProps) {
  const members = useMembers();
  const schedule = useScheduleStore({ onError: (text) => onNotice(text, 'err') });
  const now = useClock();
  const [lateOpen, setLateOpen] = useState(false);

  const { due, late } = useMemo(() => {
    const mine = tasks.filter((t) => t.status !== 'done' && !!t.due && t.due <= today && involves(t, me));
    return {
      // 시각이 정해진 것부터, 그다음 우선순위
      due: mine.filter((t) => t.due === today).sort((a, b) =>
        (a.dueTime || '99:99').localeCompare(b.dueTime || '99:99') || rank(a) - rank(b) || a.title.localeCompare(b.title, 'ko')),
      late: mine.filter((t) => t.due !== today).sort((a, b) => (b.due ?? '').localeCompare(a.due ?? '') || rank(a) - rank(b)),
    };
  }, [tasks, today, me]);

  const events = useMemo(() => schedule.events
    .filter((ev) => ev.start <= today && lastDay(ev) >= today)
    // 하루 종일인 것(휴가 · 행사)을 먼저, 그다음 시각 순
    .sort((a, b) => (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.title.localeCompare(b.title, 'ko')),
  [schedule.events, today]);

  const d = new Date(`${today}T00:00:00`);
  const dateText = `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAY[d.getDay()]}요일`;

  const taskRow = (t: Task) => (
    <li key={t.id}>
      <button type="button" onClick={() => onTask(t.id)} className={rowBtn}>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-[16px] font-semibold leading-[1.4] text-tm-ink">{t.title}</span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-semibold text-tm-sub">
            <span className="inline-flex items-center gap-1.5">
              <i className={`h-2 w-2 flex-none rounded-full ${STATUS_STYLE[t.status].dot}`} aria-hidden />{statusLabel(t.status)}
            </span>
            <DomainChip id={t.domain} short />
            {(t.priority === 'urgent' || t.priority === 'high') && (
              <span className={PRIORITY_STYLE[t.priority].text}>{priorityLabel(t.priority)}</span>
            )}
          </span>
        </span>
        {(t.due !== today || t.dueTime) && (
          <span className="flex-none"><DueBadge due={t.due} time={t.dueTime} done={false} /></span>
        )}
      </button>
    </li>
  );

  const eventRow = (ev: TeamEvent) => {
    const k = kindOf(ev.kind);
    const many = lastDay(ev) !== ev.start;
    const over = !many && !!ev.startTime && (ev.endTime ?? ev.startTime) < now;
    const people = ev.people ?? [];
    return (
      <li key={ev.id}>
        <button type="button" onClick={onSchedule} className={`${rowBtn} ${over ? 'opacity-55' : ''}`}>
          <span className="flex w-[52px] flex-none flex-col text-[14px] font-bold leading-[1.4] tabular-nums text-tm-ink">
            {many || !ev.startTime ? '종일' : ev.startTime}
            {!many && ev.startTime && ev.endTime && <span className="font-semibold text-tm-sub">{ev.endTime}</span>}
          </span>
          <i className="h-9 w-1 flex-none rounded-full" style={{ backgroundColor: PAINT[k.color].solid }} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-[16px] font-semibold leading-[1.4] text-tm-ink">{ev.title}</span>
            <span className="block truncate text-[13px] text-tm-sub">
              {[k.label, many ? `${shortDay(ev.start)} ~ ${shortDay(lastDay(ev))}` : '', ev.place].filter(Boolean).join(' · ')}
            </span>
            {over && <span className="sr-only">끝난 일정</span>}
          </span>
          <span className="flex flex-none items-center">
            {people.length === 0 ? <span className="text-[13px] font-semibold text-tm-sub">팀 전체</span> : (
              <>
                {people.slice(0, 2).map((id) => <span key={id} className="-ml-1 first:ml-0"><Avatar id={id} size={26} /></span>)}
                {people.length > 2 && <span className="ml-1 text-[13px] font-bold text-tm-sub">+{people.length - 2}</span>}
              </>
            )}
          </span>
        </button>
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <PageHead title="오늘" lead={dateText} saved={saved}
        phone={{
          heading: (
            <h1 className="flex min-w-0 items-baseline gap-2">
              <span className="flex-none text-[22px] font-extrabold tracking-[-0.02em] text-tm-deep">오늘</span>
              <span className="truncate text-[15px] font-semibold text-tm-sub">{dateText}</span>
            </h1>
          ),
          primary: { label: '새 작업', onClick: onNew },
        }}>
        <button type="button" onClick={onNew} className={tmBtnPrimary}><IconPlus />새 작업</button>
      </PageHead>

      <Block title="오늘 마감" count={due.length} go={{ text: '내 작업', label: '내 작업 모두 보기', onClick: onMine }}>
        {taskError ? (
          <div className="px-2.5 pb-3">
            <p role="alert" className="mb-2.5 text-[15px] leading-[1.6] text-tm-sub">{taskError}</p>
            <button type="button" onClick={onRetry} className={tmGhostBtn}>다시 불러오기</button>
          </div>
        ) : due.length > 0 ? <ul>{due.map(taskRow)}</ul> : <Quiet>오늘 마감인 내 작업이 없습니다</Quiet>}
        {!taskError && late.length > 0 && (
          <div className="mt-1 border-t border-tm-line pt-1">
            <button type="button" onClick={() => setLateOpen((v) => !v)} aria-expanded={lateOpen}
              className="flex min-h-11 w-full items-center gap-2 rounded-tm-sm px-2.5 text-left text-[14.5px] font-semibold text-tm-ink active:bg-tm-bg">
              기한 지난 작업 <b className="font-bold tabular-nums text-tm-red-deep">{late.length}</b>
              <span className={`ml-auto text-tm-sub transition-transform duration-150 ${lateOpen ? 'rotate-180' : ''}`}><IconChevron /></span>
            </button>
            {lateOpen && (
              <>
                <ul>{late.slice(0, LATE_MAX).map(taskRow)}</ul>
                {late.length > LATE_MAX && (
                  <button type="button" onClick={onMine} className="min-h-11 w-full rounded-tm-sm text-[14.5px] font-bold text-tm-blue active:bg-tm-bg">
                    내 작업에서 {late.length - LATE_MAX}건 더 보기
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </Block>

      <Block title="오늘 일정" count={events.length} go={{ text: '팀 일정', label: '팀 일정 열기', onClick: onSchedule }}>
        {!schedule.ready ? <Quiet>일정을 불러오는 중…</Quiet>
          : schedule.missing ? <Quiet>팀 일정을 아직 쓸 수 없습니다. 관리자가 서버에 일정 표를 만들면 여기에 나옵니다.</Quiet>
            : schedule.loadError ? (
              <div className="px-2.5 pb-3">
                <p role="alert" className="mb-2.5 text-[15px] leading-[1.6] text-tm-sub">{schedule.loadError}</p>
                <button type="button" onClick={() => void schedule.reload()} className={tmGhostBtn}>다시 불러오기</button>
              </div>
            ) : events.length > 0 ? <ul>{events.map(eventRow)}</ul> : <Quiet>오늘 일정이 없습니다</Quiet>}
      </Block>

      <Block title="안 읽은 글" count={posts?.length} go={{ text: '블로그', label: '블로그 안 읽은 글 모두 보기', onClick: onPosts }}>
        {posts === null ? <Quiet>글을 불러오는 중…</Quiet> : posts.length === 0 ? <Quiet>새 글을 모두 읽었습니다</Quiet> : (
          <>
            <ul>
              {posts.slice(0, POST_MAX).map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => onPost(p.id)} className={rowBtn}>
                    <Avatar id={p.author} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-[16px] font-semibold leading-[1.4] text-tm-ink">{p.title || '제목 없는 글'}</span>
                      <span className="block truncate text-[13px] text-tm-sub">
                        {members.find((m) => m.id === p.author)?.name ?? '떠난 팀원'} · {ago(p.createdAt)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {posts.length > POST_MAX && (
              <button type="button" onClick={onPosts} className="min-h-11 w-full rounded-tm-sm text-[14.5px] font-bold text-tm-blue active:bg-tm-bg">
                {posts.length - POST_MAX}개 더 보기
              </button>
            )}
          </>
        )}
      </Block>
    </div>
  );
}
