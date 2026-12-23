'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KINDS, KIND_LABEL, PLATFORMS, PLATFORM_LABEL, TOPICS, TOPIC_LABEL, loadNews,
  type NewsFeed, type NewsItem, type NewsKind, type NewsLoad, type NewsPlatform, type NewsTopic,
} from './newsFeed';
import { markRead, useUnread } from './reads';
import { BarButton, IconNav, IconSearch, Modal, MoreMenu, NewMark, PageHead, PhoneHead, tmBtn, tmBtnPrimary, tmFieldBase, tmGhostBtn, tmLabel, tmSelect, usePhone } from './ui';

/*
 * 커뮤니티 > AI 소식 - 매일 아침 7시(서울) Claude API 가 웹 검색으로 모은 새 클로드 스킬 · AI 모델 소식(newsFeed.ts).
 * 날짜별로 묶어 중요한 것부터 보여 주고, 주제 · 종류 · 출처로 거른다. 소식마다 인스타그램 카드뉴스처럼
 * 정사각 카드(표지 · 본문 · 쓸 곳 · 원문)를 옆으로 넘겨 본다(12/09 사용자 요청). 제목 · 마지막 카드에서 원문이 새 창에 열린다.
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
        lead="매일 아침 7시에 Claude 가 X · 스레드 · 인스타그램 · 페이스북 · 유튜브와 공식 발표를 찾아, 유니티 3D · 2D 리소스, 게임 개발, 영상, 웹사이트 제작에 쓸 새 클로드 스킬과 AI 모델 소식을 모읍니다. 카드를 옆으로 넘겨 보고, 마지막 카드에서 원문을 엽니다."
        saved={saved}
        phone={{ tools: <MoreMenu label="AI 소식 메뉴" items={[{ label: '새로 읽기', onSelect: () => void reload(), disabled: busy }]} /> }}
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
  const phone = usePhone();
  const [filterOpen, setFilterOpen] = useState(false);
  const filters = Number(!!kind) + Number(claudeOnly) + Number(!!platform);
  const clear = () => { setKind(null); setClaudeOnly(false); setPlatform(''); };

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
      && (!q || norm(`${i.title} ${i.cover} ${i.summary} ${i.cards.join(' ')} ${i.use} ${i.source}`).includes(q)));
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
    <div className="tm-fill tm-flow tm-flow-clip flex min-h-0 flex-1 flex-col overflow-hidden rounded-tm border border-tm-line bg-tm-card shadow-tm">
      {/* 휴대폰 - 주제는 위 탭, 찾기 · 종류 · 출처는 위 띠의 아이콘 */}
      <PhoneHead search={{ value: query, onChange: setQuery, placeholder: '소식 찾기' }}
        tools={<BarButton label="걸러 보기" badge={filters} onClick={() => setFilterOpen(true)}><IconNav name="filter" size={22} /></BarButton>}
        tabs={{ label: '주제', value: topic ?? '', items: [{ id: '', label: '전체' }, ...TOPICS.map((t) => ({ id: t, label: TOPIC_LABEL[t] }))], onPick: (id) => setTopic((id || null) as NewsTopic | null) }} />
      {phone && filterOpen && (
        <Modal title="걸러 보기" size="sm" onClose={() => setFilterOpen(false)}
          foot={
            <>
              {filters > 0 && <button type="button" onClick={clear} className={tmBtn}>초기화</button>}
              <button type="button" onClick={() => setFilterOpen(false)} className={tmBtnPrimary}>{days.reduce((n, d) => n + d.items.length, 0)}건 보기</button>
            </>
          }>
          <div className="grid gap-4">
            <div>
              <label className={tmLabel} htmlFor="news-kind">종류</label>
              <select id="news-kind" value={kind ?? ''} onChange={(e) => setKind((e.target.value || null) as NewsKind | null)} className={`${tmSelect} w-full`}>
                <option value="">모든 종류</option>
                {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            </div>
            {platforms.length > 1 && (
              <div>
                <label className={tmLabel} htmlFor="news-from">출처</label>
                <select id="news-from" value={platform} onChange={(e) => setPlatform(e.target.value as NewsPlatform | '')} className={`${tmSelect} w-full`}>
                  <option value="">모든 출처</option>
                  {platforms.map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}
                </select>
              </div>
            )}
            <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[15.5px] font-semibold text-tm-ink">
              <input type="checkbox" checked={claudeOnly} onChange={(e) => setClaudeOnly(e.target.checked)} className="h-5 w-5 accent-[rgb(var(--tm-blue))]" />
              클로드 관련 소식만
            </label>
          </div>
        </Modal>
      )}
      <div className="flex flex-none flex-col gap-2.5 border-b border-tm-line px-4 py-3 max-[720px]:hidden">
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
          <div className={`flex flex-wrap items-center gap-1.5 max-[720px]:order-last max-[720px]:basis-[calc(100%+24px)] ${swipeRow}`} role="group" aria-label="종류">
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

      <div className="tm-flow-body min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5 max-[720px]:px-3" aria-label="AI 소식 목록">
        {days.length === 0 && (
          <p className="px-3 py-12 text-center text-[14.5px] text-tm-sub">
            {feed.items.length === 0 ? '아직 모은 소식이 없습니다. 내일 아침 7시에 다시 찾아봅니다.' : '맞는 소식이 없습니다'}
          </p>
        )}
        {days.map((d) => (
          <section key={d.date} aria-label={`${dayTitle(d.date, now)} 소식`}>
            <h2 className="tm-flow-bar sticky top-0 z-[5] -mx-4 flex items-baseline gap-2 border-b border-tm-line bg-tm-card px-4 pb-2.5 pt-4 max-[720px]:-mx-3 max-[720px]:px-3">
              <span className="text-[16px] font-extrabold text-tm-deep">{dayTitle(d.date, now)}</span>
              <span className="text-[13px] font-semibold text-tm-sub">{shortDate(d.date)} · {d.items.length}건</span>
            </h2>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4 pt-3 max-[720px]:grid-cols-1">
              {d.items.map((i) => <CardPost key={i.id} item={i} fresh={fresh.has(i.id)} />)}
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

/* ── 카드뉴스 - 소식 하나 = 정사각 카드 여러 장(표지 → 본문 → 쓸 곳 → 원문), 옆으로 밀어 넘긴다 ──
 * 카드 면은 사진처럼 테마(밝게 · 어둡게)와 상관없이 같은 색이다: 깊은 검정 + 순백 + 종류마다 쨍한 한 색.
 * 글자 크기는 카드 폭(cqw)을 따라 커지고 작아진다. */

const KIND_FILL: Record<NewsKind, string> = { skill: 'bg-violet-600', model: 'bg-teal-600', tool: 'bg-blue-700' };
const KIND_INK: Record<NewsKind, string> = { skill: 'text-violet-300', model: 'text-teal-300', tool: 'text-sky-300' };

type Slide = { type: 'cover' } | { type: 'body'; text: string } | { type: 'use'; text: string } | { type: 'end' };

/** 카드 문구가 없는 소식(12/09 첫 소식들)은 요약을 문장마다 한 장으로 */
function sentences(s: string): string[] {
  return s.replace(/([.!?])\s+/g, '$1\n').split('\n').map((p) => p.trim()).filter(Boolean).slice(0, 4);
}

function slidesOf(i: NewsItem): Slide[] {
  const body = i.cards.length > 0 ? i.cards : sentences(i.summary);
  return [
    { type: 'cover' },
    ...body.map((text): Slide => ({ type: 'body', text })),
    ...(i.use ? [{ type: 'use', text: i.use } as Slide] : []),
    { type: 'end' },
  ];
}

const hashtag = (t: NewsTopic) => `#${TOPIC_LABEL[t].replace(/\s+/g, '')}`;

/** 그래도 칸을 넘치면(가장 좁은 휴대폰 · 지난 소식의 긴 요약 문장) 1px 씩 줄인다. 카드 크기가 바뀌면 다시 잰다 */
function FitText({ className, children }: { className: string; children: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const p = ref.current;
    const box = p?.closest<HTMLElement>('[data-fit-box]');
    if (!p || !box) return;
    const fit = () => {
      p.style.fontSize = '';
      let size = parseFloat(getComputedStyle(p).fontSize);
      while (box.scrollHeight > box.clientHeight + 1 && size > 11) {
        size -= 1;
        p.style.fontSize = `${size}px`;
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    return () => ro.disconnect();
  }, [children]);
  return <p ref={ref} className={className}>{children}</p>;
}

/** 긴 카드 글은 처음부터 한 단계씩 작게 - 본문 카드는 140자, 쓸 곳은 240자까지 온다 */
function fitText(text: string, big: string): string {
  if (text.length > 130) return 'text-[clamp(13px,4cqw,20px)]';
  if (text.length > 95) return 'text-[clamp(14px,4.6cqw,23px)]';
  if (text.length > 65) return 'text-[clamp(15px,5.2cqw,26px)]';
  return big;
}

function CardPost({ item, fresh }: { item: NewsItem; fresh: boolean }) {
  const slides = useMemo(() => slidesOf(item), [item]);
  const total = slides.length;
  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const [broken, setBroken] = useState(false);
  const go = (n: number) => {
    const el = track.current;
    if (el) el.scrollTo({ left: Math.max(0, Math.min(total - 1, n)) * el.clientWidth, behavior: 'smooth' });
  };
  const onScroll = () => {
    const el = track.current;
    if (el && el.clientWidth > 0) setAt(Math.round(el.scrollLeft / el.clientWidth));
  };
  const who = item.source || PLATFORM_LABEL[item.platform];
  const arrow =
    'absolute top-1/2 z-[2] grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-zinc-900 shadow-md ' +
    'opacity-0 transition-opacity duration-150 hover:bg-white group-hover:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:hidden';

  return (
    <article className="flex w-full min-w-0 max-w-[560px] flex-col justify-self-center overflow-hidden rounded-tm-sm border border-tm-line bg-tm-card">
      <header className="flex min-w-0 items-center gap-2.5 px-3 py-2.5">
        <span aria-hidden className={`grid h-9 w-9 flex-none place-items-center rounded-full text-[14px] font-extrabold text-white ${KIND_FILL[item.kind]}`}>
          {who.replace(/^@/, '').slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-bold text-tm-ink">{who}</p>
          <p className="truncate text-[12.5px] text-tm-sub">
            {PLATFORM_LABEL[item.platform]}{item.publishedAt && ` · ${shortDate(item.publishedAt)} 게시`}
          </p>
        </div>
        {fresh && <NewMark label="새 소식" title="이번에 처음 보는 소식" />}
        {item.importance === 3 && <span className={`${badge} bg-tm-warn-tint text-tm-warn`}>주목</span>}
      </header>

      <div className="group relative">
        <div
          ref={track}
          onScroll={onScroll}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault();
              go(at + (e.key === 'ArrowRight' ? 1 : -1));
            }
          }}
          tabIndex={0}
          role="group"
          aria-roledescription="카드뉴스"
          aria-label={`${item.title}, 카드 ${total}장`}
          className="flex aspect-square snap-x snap-mandatory overflow-x-auto overscroll-x-contain [container-type:inline-size] [scrollbar-width:none] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-tm-blue [&::-webkit-scrollbar]:hidden"
        >
          {slides.map((s, n) => (
            <div key={n} data-fit-box role="group" aria-roledescription="카드" aria-label={`${n + 1} / ${total}`}
              className="relative h-full w-full flex-none snap-start snap-always overflow-hidden [word-break:keep-all]">
              <SlideFace slide={s} item={item} n={n} total={total} image={broken ? null : item.image} onBroken={() => setBroken(true)} />
            </div>
          ))}
        </div>
        {at > 0 && (
          <button type="button" onClick={() => go(at - 1)} aria-label="이전 카드" className={`${arrow} left-2`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m15 18-6-6 6-6" /></svg>
          </button>
        )}
        {at < total - 1 && (
          <button type="button" onClick={() => go(at + 1)} aria-label="다음 카드" className={`${arrow} right-2`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m9 18 6-6-6-6" /></svg>
          </button>
        )}
      </div>

      <div className="flex justify-center gap-1.5 pt-2.5" aria-hidden>
        {slides.map((_, n) => (
          <span key={n} className={`h-1.5 w-1.5 rounded-full transition-colors duration-150 ${n === at ? KIND_FILL[item.kind] : 'bg-tm-line'}`} />
        ))}
      </div>

      <div className="flex flex-1 flex-col gap-1.5 px-3.5 pb-3.5 pt-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`${badge} ${KIND_TONE[item.kind]}`}>{KIND_LABEL[item.kind]}</span>
        </div>
        <h3 className="text-[15px] font-extrabold leading-[1.5] text-tm-ink">
          <a href={item.url} target="_blank" rel="noopener noreferrer" className="hover:text-tm-blue hover:underline">{item.title}</a>
        </h3>
        <div className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-[13px]">
          {item.topics.map((t) => <span key={t} className="font-semibold text-tm-blue">{hashtag(t)}</span>)}
          <a href={item.url} target="_blank" rel="noopener noreferrer"
            className="ml-auto inline-flex min-h-[28px] items-center font-bold text-tm-blue hover:underline [@media(pointer:coarse)]:min-h-11">
            원문 보기 ↗
          </a>
        </div>
      </div>
    </article>
  );
}

function SlideFace({ slide, item, n, total, image, onBroken }: {
  slide: Slide; item: NewsItem; n: number; total: number; image: string | null; onBroken: () => void;
}) {
  const small = 'text-[clamp(11px,3.3cqw,15px)] font-bold';
  const counter = (
    <span className={`absolute right-[5cqw] top-[5cqw] z-[1] rounded-full bg-black/60 px-[2.6cqw] py-[1cqw] tabular-nums text-white ${small}`}>
      {n + 1}/{total}
    </span>
  );
  const brand = <span className={`text-white/75 ${small}`}>MATE AI 소식</span>;
  const tag = (tone: string) => (
    <span className={`inline-flex w-fit rounded-full px-[2.8cqw] py-[1.1cqw] ${small} ${tone}`}>{KIND_LABEL[item.kind]}</span>
  );

  if (slide.type === 'cover') {
    const words = item.cover || item.title;
    return (
      <div className={`relative flex h-full flex-col justify-between p-[7cqw] text-white ${image ? 'bg-zinc-950' : KIND_FILL[item.kind]}`}>
        {image && (
          <>
            {/* 원문의 대표 그림(링크 미리보기와 같은 것) - 못 읽으면 종류 색 표지로 */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={onBroken}
              className="absolute inset-0 h-full w-full object-cover" />
            <span aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/50 to-black/10" />
          </>
        )}
        {counter}
        <div className="relative">{tag(image ? `${KIND_FILL[item.kind]} text-white` : 'bg-white text-zinc-950')}</div>
        <div className="relative">
          <FitText className={`font-extrabold leading-[1.3] ${item.cover ? 'text-[clamp(22px,8.4cqw,42px)]' : 'text-[clamp(19px,6.4cqw,32px)]'}`}>{words}</FitText>
          <p className="mt-[3.5cqw] flex flex-wrap items-center gap-x-[2cqw]">
            {brand}<span className={`text-white/75 ${small}`}>{shortDate(item.date)}</span>
          </p>
        </div>
      </div>
    );
  }

  if (slide.type === 'body') {
    return (
      <div className="relative flex h-full flex-col bg-zinc-950 p-[7cqw] text-white">
        {counter}
        {tag(`${KIND_FILL[item.kind]} text-white`)}
        <FitText className={`my-auto py-[4cqw] font-bold leading-[1.6] ${fitText(slide.text, 'text-[clamp(17px,6cqw,30px)]')}`}>{slide.text}</FitText>
        {brand}
      </div>
    );
  }

  if (slide.type === 'use') {
    return (
      <div className={`relative flex h-full flex-col p-[7cqw] text-white ${KIND_FILL[item.kind]}`}>
        {counter}
        <span className={`inline-flex w-fit rounded-full bg-white px-[2.8cqw] py-[1.1cqw] text-zinc-950 ${small}`}>쓸 곳</span>
        <FitText className={`my-auto py-[4cqw] font-extrabold leading-[1.5] ${fitText(slide.text, 'text-[clamp(18px,6.6cqw,32px)]')}`}>{slide.text}</FitText>
        {brand}
      </div>
    );
  }

  return (
    <div className="relative flex h-full flex-col bg-zinc-950 p-[7cqw] text-white">
      {counter}
      <span className={`${KIND_INK[item.kind]} ${small}`}>원문</span>
      <div className="my-auto flex min-w-0 flex-col gap-[2.6cqw] py-[3cqw]">
        <p className="break-all text-[clamp(20px,7.4cqw,36px)] font-extrabold leading-[1.3]">{item.source || PLATFORM_LABEL[item.platform]}</p>
        <p className={`text-white/75 ${small}`}>
          {PLATFORM_LABEL[item.platform]}{item.publishedAt && ` · ${shortDate(item.publishedAt)} 게시`}
        </p>
        <p className={`flex flex-wrap gap-x-[2.4cqw] ${KIND_INK[item.kind]} ${small}`}>
          {item.topics.map((t) => <span key={t}>{hashtag(t)}</span>)}
        </p>
        <a href={item.url} target="_blank" rel="noopener noreferrer"
          className="mt-[2cqw] inline-flex w-fit items-center rounded-full bg-white px-[5cqw] py-[2.6cqw] text-[clamp(14px,4.4cqw,20px)] font-extrabold text-zinc-950 hover:bg-zinc-200">
          원문 보기 ↗
        </a>
      </div>
      {brand}
    </div>
  );
}
