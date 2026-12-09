'use client';

import { useEffect, useState } from 'react';

/*
 * AI 소식(2026-12-09) - 매일 아침 7시(서울) GitHub Actions 가 Claude API(웹 검색)로 SNS · 공식 발표를 찾아 모은 소식.
 * 수집은 scripts/ai-news/collect.mjs(prompt.md 지시) · merge.mjs(검사 · 합치기)가 하고, 결과는 저장소의 데이터 전용 가지
 * claude/ai-news 에 news.json · latest.json 으로 올라간다(그 가지는 Vercel 이 배포하지 않는다).
 * Hub 는 GitHub 원본 파일을 그대로 읽는다 - 팀 DB 를 쓰지 않는다. 원본 파일은 5분 캐시라 올라온 뒤 늦어도 몇 분이면 보인다.
 */

const BASE = 'https://raw.githubusercontent.com/MuKyoung/mate-website/refs/heads/claude/ai-news';

export type NewsKind = 'skill' | 'model' | 'tool';
export type NewsTopic = 'unity3d' | 'unity2d' | 'game' | 'video' | 'web';
export type NewsPlatform = 'x' | 'threads' | 'instagram' | 'facebook' | 'youtube' | 'github' | 'web';

export const KIND_LABEL: Record<NewsKind, string> = { skill: '클로드 스킬', model: '새 모델', tool: '도구 · 기능' };
export const TOPIC_LABEL: Record<NewsTopic, string> = {
  unity3d: '유니티 3D', unity2d: '유니티 2D', game: '게임 개발', video: '영상', web: '웹사이트',
};
export const PLATFORM_LABEL: Record<NewsPlatform, string> = {
  x: 'X', threads: '스레드', instagram: '인스타그램', facebook: '페이스북', youtube: '유튜브', github: '깃허브', web: '웹',
};
export const KINDS = Object.keys(KIND_LABEL) as NewsKind[];
export const TOPICS = Object.keys(TOPIC_LABEL) as NewsTopic[];
export const PLATFORMS = Object.keys(PLATFORM_LABEL) as NewsPlatform[];

export interface NewsItem {
  id: string;
  /** 모은 날(서울, YYYY-MM-DD) */
  date: string;
  collectedAt: string;
  /** 원문이 나온 날 - 모르면 null */
  publishedAt: string | null;
  kind: NewsKind;
  /** 클로드와 직접 관련 있는 소식 */
  claude: boolean;
  topics: NewsTopic[];
  platform: NewsPlatform;
  source: string;
  title: string;
  /** 카드뉴스 표지 한 줄 - 없으면(12/09 첫 소식들) 제목으로 */
  cover: string;
  summary: string;
  /** 카드뉴스 본문 카드 - 없으면 요약을 문장으로 나눠 쓴다 */
  cards: string[];
  /** 팀이 쓸 곳 한 줄 */
  use: string;
  url: string;
  /** 원문의 대표 그림(표지 바탕) - 없으면 종류 색 표지 */
  image: string | null;
  /** 3 주목 · 2 보통 · 1 참고 */
  importance: 1 | 2 | 3;
}

export interface NewsRun { date: string; at: string; added: number; searched: NewsPlatform[]; note: string }
export interface NewsFeed { updatedAt: string; items: NewsItem[]; runs: NewsRun[] }

export type NewsLoad =
  | { kind: 'ok'; feed: NewsFeed }
  /** 아직 한 번도 모으지 않았다(가지가 없다) */
  | { kind: 'empty' }
  | { kind: 'error'; message: string };

export interface NewsMark { id: string; at: string }

/* ── 받은 값 검사 - 모양이 틀린 항목은 버린다(화면이 깨지지 않게) ── */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => (list.includes(v as T) ? (v as T) : null);

function toItem(v: unknown): NewsItem | null {
  if (!isObj(v)) return null;
  const kind = oneOf(KINDS, v.kind);
  const platform = oneOf(PLATFORMS, v.platform) ?? 'web';
  const topics = Array.isArray(v.topics) ? v.topics.map((t) => oneOf(TOPICS, t)).filter((t): t is NewsTopic => !!t) : [];
  const url = str(v.url);
  if (!kind || !str(v.id) || !str(v.title) || !/^https?:\/\//.test(url) || !/^\d{4}-\d{2}-\d{2}$/.test(str(v.date))) return null;
  const imp = v.importance === 1 || v.importance === 3 ? v.importance : 2;
  return {
    id: str(v.id), date: str(v.date), collectedAt: str(v.collectedAt) || `${str(v.date)}T00:00:00+09:00`,
    publishedAt: /^\d{4}-\d{2}-\d{2}$/.test(str(v.publishedAt)) ? str(v.publishedAt) : null,
    kind, claude: v.claude === true, topics, platform, source: str(v.source),
    title: str(v.title), cover: str(v.cover), summary: str(v.summary),
    cards: Array.isArray(v.cards) ? v.cards.map(str).filter(Boolean).slice(0, 4) : [],
    use: str(v.use), url, importance: imp,
    image: /^https:\/\//.test(str(v.image)) ? str(v.image) : null,
  };
}

function toRun(v: unknown): NewsRun | null {
  if (!isObj(v) || !str(v.date) || !str(v.at)) return null;
  return {
    date: str(v.date), at: str(v.at), added: typeof v.added === 'number' ? v.added : 0,
    searched: Array.isArray(v.searched) ? v.searched.map((s) => oneOf(PLATFORMS, s)).filter((s): s is NewsPlatform => !!s) : [],
    note: str(v.note),
  };
}

async function getJson(name: string): Promise<{ ok: true; value: unknown } | { ok: false; status: number; message: string }> {
  try {
    const res = await fetch(`${BASE}/${name}`, { cache: 'no-cache' });
    if (!res.ok) return { ok: false, status: res.status, message: `HTTP ${res.status}` };
    return { ok: true, value: (await res.json()) as unknown };
  } catch (e) {
    return { ok: false, status: 0, message: e instanceof Error ? e.message : String(e) };
  }
}

export async function loadNews(): Promise<NewsLoad> {
  const r = await getJson('news.json');
  if (!r.ok) return r.status === 404 ? { kind: 'empty' } : { kind: 'error', message: r.message };
  const v = r.value;
  if (!isObj(v) || !Array.isArray(v.items)) return { kind: 'error', message: '소식 파일의 모양이 틀립니다' };
  return {
    kind: 'ok',
    feed: {
      updatedAt: str(v.updatedAt),
      items: v.items.map(toItem).filter((i): i is NewsItem => !!i),
      runs: Array.isArray(v.runs) ? v.runs.map(toRun).filter((x): x is NewsRun => !!x) : [],
    },
  };
}

/** 최근 7일 소식의 id · 모은 시각 - 메뉴의 빨간 숫자용(작은 파일) */
async function loadMarks(): Promise<NewsMark[] | null> {
  const r = await getJson('latest.json');
  if (!r.ok || !isObj(r.value) || !Array.isArray(r.value.items)) return null;
  return r.value.items
    .map((m): NewsMark | null => (isObj(m) && str(m.id) && str(m.at) ? { id: str(m.id), at: str(m.at) } : null))
    .filter((m): m is NewsMark => !!m);
}

const MARKS_EVERY = 30 * 60_000;

/** 메뉴 숫자용 - 처음 한 번, 그 뒤 화면을 보고 있을 때 30분마다 다시 읽는다 */
export function useNewsMarks(): NewsMark[] {
  const [marks, setMarks] = useState<NewsMark[]>([]);
  useEffect(() => {
    let alive = true;
    let last = 0;
    const check = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < MARKS_EVERY) return;
      last = Date.now();
      void loadMarks().then((m) => { if (alive && m) setMarks(m); });
    };
    check();
    const id = window.setInterval(check, MARKS_EVERY);
    document.addEventListener('visibilitychange', check);
    return () => { alive = false; window.clearInterval(id); document.removeEventListener('visibilitychange', check); };
  }, []);
  return marks;
}
