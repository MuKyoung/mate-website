'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  KINDS, KIND_LABEL, PLATFORMS, PLATFORM_LABEL, TOPICS, TOPIC_LABEL, loadNews,
  type NewsFeed, type NewsItem, type NewsKind, type NewsLoad, type NewsPlatform, type NewsTopic,
} from './newsFeed';
import { markRead, useUnread } from './reads';
import { IconSearch, NewMark, PageHead, tmFieldBase, tmGhostBtn } from './ui';

/*
 * 커뮤니티 > AI 소식 - 매일 아침 7시(서울) 클라우드 예약 작업의 Claude 가 모은 새 클로드 스킬 · AI 모델 소식(newsFeed.ts).
 * 날짜별로 묶어 중요한 것부터 보여 주고, 주제 · 종류 · 출처로 거른다. 제목을 누르면 원문이 새 창에 열린다.
 * 이 화면에서 본 소식은 읽은 것으로 적어(reads.ts) 메뉴의 빨간 숫자가 줄고, 이번에 처음 본 소식에는 N 표시를 남긴다.
 */

const DAY = 86_400_000;
/** 마지막 수집이 이보다 오래되면 '멈춘 것 같다'고 알린다 */
const STALE = 30 * 3600_000;

const chip =
  'inline-flex h-[34px] flex-none items-center whitespace-nowrap rounded-full border border-tm-edge bg-tm-card px-3 text-[13.5px] font-bold text-tm-ink ' +
  'transition-colors duration-150 hover:border-tm-blue hover:bg-tm-tint aria-pressed:border-tm-blue aria-pressed:bg-tm-blue aria-pressed:text-white ' +
  '[@media(pointer:coarse)]:h-11';
const messageCard =
  'tm-fill flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-tm border border-tm-line bg-tm-card px-6 py-16 text-center shadow-tm';
/** 좁은 화면에서는 단추 줄을 한 줄로 두고 옆으로 밀어 본다 - 거르기 칸이 화면 절반을 차지하지 않게 */
const swipeRow = 'max-[720px]:-mx-3 max-[720px]:flex-nowrap max-[720px]:overflow-x-auto max-[720px]:px-3 max-[720px]:[scrollbar-width:none]';
const badge = 'inline-flex h-[22px] flex-none items-center rounded-md px-2 text-[12.5px] font-bold leading-none';

const KIND_TONE: Record<NewsKind, string> = {
  skill: 'bg-tm-violet-tint text-tm-violet',
  model: 'bg-tm-teal-tint text-tm-teal',
  tool: 'bg-tm-tint text-tm-blue',
};

const norm = (s: string) => s.normalize('NFC').toLowerCase();
const seoulDay = (ms: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

function dayTitle(date: string, now: number): string {
  if (date === seoulDay(now)) return '오늘';
  if (date === seoulDay(now - DAY)) return '어제';
  const d = new Date(`${date}T12:00:00+09:00`);
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short' }).format(d);
}

function whenText(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(t);
}

function shortDate(date: string): string {
  const [, m, d] = date.split('-');
  return `${Number(m)}월 ${Number(d)}일`;
}

export default function AiNews({ me }: { me: string }) {
  const [load, setLoad] = useState<NewsLoad | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    setBusy(true);
    const r = await loadNews();
    setLoad(r);
    setBusy(false);
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const feed = load?.kind === 'ok' ? load.feed : null;

  /* 이번에 처음 본 소식 - N 표시는 이 화면에 있는 동안 남기고, 메뉴 숫자는 바로 줄인다 */
  const unread = useUnread(me, 'news');
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!feed || !me) return;
    const hit = feed.items.filter((i) => unread(i.id, i.collectedAt));
    if (hit.length === 0) return;
    setFresh((prev) => new Set([...prev, ...hit.map((i) => i.id)]));
    markRead(me, 'news', hit.map((i) => ({ id: i.id, at: i.collectedAt })));
  }, [feed, me, unread]);

  const age = feed ? Date.now() - Date.parse(feed.updatedAt) : 0;
  const saved = feed && Number.isFinite(age)
    ? age > STALE
      ? { tone: 'warn' as const, text: `마지막 수집 ${whenText(feed.updatedAt)} · 오늘 수집이 아직 없습니다` }
      : { tone: 'ok' as const, text: `${whenText(feed.updatedAt)} 수집` }
    : undefined;

  return (
    <>
      <PageHead
        title="AI 소식"
        lead="매일 아침 7시에 Claude 가 X · 스레드 · 인스타그램 · 페이스북 · 유튜브와 공식 발표를 찾아, 유니티 3D · 2D 리소스, 게임 개발, 영상, 웹사이트 제작에 쓸 새 클로드 스킬과 AI 모델 소식을 모읍니다. 제목을 누르면 원문이 열립니다."
        saved={saved}
      >
        <button type="button" onClick={() => void reload()} disabled={busy} className={tmGhostBtn}>
          {busy ? '읽는 중…' : '새로 읽기'}
        </button>
      </PageHead>
      {load === null ? (
        <div className={messageCard}><p className="text-[15px] font-semibold text-tm-sub">소식을 읽는 중…</p></div>
      ) : load.kind === 'empty' ? (
        <div className={messageCard}>
          <p className="text-[17px] font-bold text-tm-ink">아직 모은 소식이 없습니다</p>
          <p className="max-w-[56ch] text-[14.5px] leading-[1.7] text-tm-sub">매일 아침 7시에 Claude 가 찾아 모으면 여기에 나옵니다.</p>
        </div>
      ) : load.kind === 'error' ? (
        <div className={messageCard} role="alert">
          <p className="text-[17px] font-bold text-tm-ink">소식을 읽지 못했습니다</p>
          <p className="max-w-[60ch] break-words text-[14px] leading-[1.7] text-tm-sub">{load.message}</p>
          <button type="button" onClick={() => void reload()} className={tmGhostBtn}>다시 읽기</button>
        </div>
      ) : (
        <NewsBoard feed={load.feed} fresh={fresh} />
      )}
    </>
  );
}

function NewsBoard({ feed, fresh }: { feed: NewsFeed; fresh: ReadonlySet<string> }) {
  const [topic, setTopic] = useState<NewsTopic | null>(null);
  const [kind, setKind] = useState<NewsKind | null>(null);
  const [claudeOnly, setClaudeOnly] = useState(false);
  const [platform, setPlatform] = useState<NewsPlatform | ''>('');
  const [query, setQuery] = useState('');

  const topicCount = useMemo(() => {
    const m = new Map<NewsTopic, number>();
    feed.items.forEach((i) => i.topics.forEach((t) => m.set(t, (m.get(t) ?? 0) + 1)));
    return m;
  }, [feed.items]);
  const platforms = useMemo(() => PLATFORMS.filter((p) => feed.items.some((i) => i.platform === p)), [feed.items]);

  const q = norm(query.trim());
  /* 거른 뒤 모은 날별로 - 목록은 이미 날짜 · 중요도 순이다 */
  const days = useMemo(() => {
    const shown = feed.items.filter((i) => (!topic || i.topics.includes(topic)) && (!kind || i.kind === kind)
      && (!claudeOnly || i.claude) && (!platform || i.platform === platform)
      && (!q || norm(`${i.title} ${i.summary} ${i.use} ${i.source}`).includes(q)));
    const out: { date: string; items: NewsItem[] }[] = [];
    shown.forEach((i) => {
      const last = out[out.length - 1];
      if (last && last.date === i.date) last.items.push(i);
      else out.push({ date: i.date, items: [i] });
    });
    return out;
  }, [feed.items, topic, kind, claudeOnly, platform, q]);

  const now = Date.now();
  const run = feed.runs[0];

  return (
    <div className="tm-fill flex min-h-0 flex-1 flex-col overflow-hidden rounded-tm border border-tm-line bg-tm-card shadow-tm">
      <div className="flex flex-none flex-col gap-2.5 border-b border-tm-line px-4 py-3 max-[720px]:px-3">
        <div className={`flex flex-wrap items-center gap-1.5 ${swipeRow}`} role="group" aria-label="주제">
          <button type="button" aria-pressed={!topic} onClick={() => setTopic(null)} className={chip}>
            전체 <span className="ml-1 tabular-nums opacity-80">{feed.items.length}</span>
          </button>
          {TOPICS.map((t) => (
            <button key={t} type="button" aria-pressed={topic === t} onClick={() => setTopic(topic === t ? null : t)} className={chip}>
              {TOPIC_LABEL[t]} <span className="ml-1 tabular-nums opacity-80">{topicCount.get(t) ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-0 max-w-[300px] flex-[1_1_200px] max-[720px]:max-w-none max-[720px]:flex-[1_1_0]">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tm-sub"><IconSearch size={16} /></span>
            <input type="text" inputMode="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="소식 찾기"
              aria-label="AI 소식 찾기"
              className={`${tmFieldBase} h-[34px] w-full pl-9 pr-3 text-[14.5px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:text-[16px]`} />
          </div>
          <div className={`flex flex-wrap items-center gap-1.5 max-[720px]:order-last max-[720px]:basis-full ${swipeRow}`} role="group" aria-label="종류">
            <button type="button" aria-pressed={!kind} onClick={() => setKind(null)} className={chip}>모든 종류</button>
            {KINDS.map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(kind === k ? null : k)} className={chip}>
                {KIND_LABEL[k]}
              </button>
            ))}
            <button type="button" aria-pressed={claudeOnly} onClick={() => setClaudeOnly(!claudeOnly)} className={chip}
              title="클로드와 직접 관련 있는 소식만(스킬 · 플러그인 · MCP · 클로드 모델 · Claude Code)">
              클로드 관련만
            </button>
          </div>
          {platforms.length > 1 && (
            <select value={platform} onChange={(e) => setPlatform(e.target.value as NewsPlatform | '')} aria-label="출처"
              className={`${tmFieldBase} h-[34px] cursor-pointer pl-3 pr-2 text-[14px] font-bold [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:text-[16px]`}>
              <option value="">모든 출처</option>
              {platforms.map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}
            </select>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5 max-[720px]:px-3" aria-label="AI 소식 목록">
        {days.length === 0 && (
          <p className="px-3 py-12 text-center text-[14.5px] text-tm-sub">
            {feed.items.length === 0 ? '아직 모은 소식이 없습니다. 내일 아침 7시에 다시 찾아봅니다.' : '맞는 소식이 없습니다'}
          </p>
        )}
        {days.map((d) => (
          <section key={d.date} aria-label={`${dayTitle(d.date, now)} 소식`}>
            <h2 className="sticky top-0 z-[1] -mx-4 flex items-baseline gap-2 border-b border-tm-line bg-tm-card px-4 pb-2.5 pt-4 max-[720px]:-mx-3 max-[720px]:px-3">
              <span className="text-[16px] font-extrabold text-tm-deep">{dayTitle(d.date, now)}</span>
              <span className="text-[13px] font-semibold text-tm-sub">{shortDate(d.date)} · {d.items.length}건</span>
            </h2>
            <div className="grid grid-cols-1 gap-3 pt-3 min-[1180px]:grid-cols-2 min-[1800px]:grid-cols-3">
              {d.items.map((i) => <NewsCard key={i.id} item={i} fresh={fresh.has(i.id)} />)}
            </div>
          </section>
        ))}
        {run && (
          <p className="mt-6 border-t border-tm-line pt-4 text-[13px] leading-[1.7] text-tm-sub">
            마지막 수집 {whenText(run.at)} · 새 소식 {run.added}건
            {run.searched.length > 0 && <> · 찾아본 곳 {run.searched.map((p) => PLATFORM_LABEL[p]).join(', ')}</>}
            {run.note && <> · {run.note}</>}
            <br />
            60일이 지난 소식은 목록에서 빠집니다. 요약은 Claude 가 검색 결과를 읽고 쓴 것이라, 쓰기 전에 원문을 한 번 확인해 주세요.
          </p>
        )}
      </div>
    </div>
  );
}

function NewsCard({ item, fresh }: { item: NewsItem; fresh: boolean }) {
  return (
    <article className="flex min-w-0 flex-col gap-2.5 rounded-tm-sm border border-tm-line bg-tm-card p-4 max-[720px]:p-3.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {fresh && <NewMark label="새 소식" title="이번에 처음 보는 소식" />}
        <span className={`${badge} ${KIND_TONE[item.kind]}`}>{KIND_LABEL[item.kind]}</span>
        {item.importance === 3 && <span className={`${badge} bg-tm-warn-tint text-tm-warn`}>주목</span>}
        <span className={`${badge} border border-tm-line text-tm-sub`}>{PLATFORM_LABEL[item.platform]}</span>
        {item.source && <span className="min-w-0 truncate text-[13px] font-semibold text-tm-sub">{item.source}</span>}
      </div>
      <h3 className="text-[16.5px] font-extrabold leading-[1.45] text-tm-ink">
        <a href={item.url} target="_blank" rel="noopener noreferrer" className="hover:text-tm-blue hover:underline">{item.title}</a>
      </h3>
      {item.summary && <p className="text-[14.5px] leading-[1.7] text-tm-ink">{item.summary}</p>}
      {item.use && (
        <p className="rounded-tm-sm bg-tm-tint px-3 py-2 text-[14px] leading-[1.6] text-tm-ink">
          <b className="mr-1.5 font-extrabold text-tm-blue">쓸 곳</b>{item.use}
        </p>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-[13px] text-tm-sub">
        {item.topics.map((t) => <span key={t} className="font-semibold">#{TOPIC_LABEL[t]}</span>)}
        {item.publishedAt && <span>· {shortDate(item.publishedAt)} 게시</span>}
        <a href={item.url} target="_blank" rel="noopener noreferrer"
          className="ml-auto inline-flex min-h-[28px] items-center font-bold text-tm-blue hover:underline [@media(pointer:coarse)]:min-h-11">
          원문 보기 ↗
        </a>
      </div>
    </article>
  );
}
