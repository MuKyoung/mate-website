'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isRemote, sb } from './supabase';

/*
 * 블로그 소식(2026-12-10) - 내 글에 달린 댓글 · 공감, 남의 글에서 내 댓글에 달린 답글.
 *   · 블로그 화면: 왼쪽 '내 글 소식' · 모아 보기, 글을 열면 새 댓글에 N 을 달고 그 자리로 내려간다(Blog.tsx)
 *   · 왼쪽 메뉴 블로그 숫자 = 새 글 + 아직 안 본 소식(TaskManagerClient.tsx)
 *   · 윈도우 알림: Hub 창(탭)이 하나라도 열려 있으면 새 소식이 오는 대로 브라우저 알림(Windows 알림 센터)으로 띄운다.
 *     Hub 를 보고 있으면 윈도우 알림 대신 Hub 아래 알림으로.
 * 읽음은 reads.ts 의 'blogact'(이 브라우저에 적는다). 새 DB 표는 없다 - 있는 댓글 · 공감 표에서 고른다.
 */

export type ActivityKind = 'comment' | 'reply' | 'like';

export interface BlogActivity {
  /** 'c:<댓글 id>' · 'l:<공감 id>' */
  id: string;
  kind: ActivityKind;
  post: string;
  postTitle: string;
  /** 댓글을 단 사람 · 공감한 사람 */
  who: string | null;
  /** 댓글 내용(공감은 빈 글) */
  text: string;
  /** 댓글 · 답글이면 그 댓글 - 글을 열고 그 자리로 내려간다 */
  comment: string | null;
  at: string;
}

/** 블로그를 글 하나로(post 가 null 이면 안 읽은 글 목록으로) 여는 요청 - n 이 바뀌면 다시 연다 */
export interface BlogJump { post: string | null; comment: string | null; n: number }

interface ActPost { id: string; title: string; author: string | null }
interface ActComment { id: string; post: string; parentId: string | null; author: string | null; body: string; removed: boolean; createdAt: string }
interface ActLike { id: string; post: string; member: string; createdAt: string }

const KEEP = 30 * 24 * 3600 * 1000;

/**
 * 나에게 온 소식 - 최근 30일, 새것부터. 내가 한 것 · 지운 댓글은 뺀다.
 * mine 은 내 댓글 id(답글을 가리려고) - 없으면 comments 에서 고른다
 */
export function activityOf(me: string, posts: ActPost[], comments: ActComment[], likes: ActLike[], mine?: ReadonlySet<string>): BlogActivity[] {
  if (!me) return [];
  const byId = new Map(posts.map((p) => [p.id, p]));
  const myPosts = new Set(posts.filter((p) => p.author === me).map((p) => p.id));
  const myComments = mine ?? new Set(comments.filter((c) => c.author === me).map((c) => c.id));
  const floor = Date.now() - KEEP;
  const recent = (at: string) => {
    const t = Date.parse(at);
    return Number.isFinite(t) && t > floor;
  };
  const out: BlogActivity[] = [];
  comments.forEach((c) => {
    if (c.removed || c.author === me || !recent(c.createdAt)) return;
    const reply = !!c.parentId && myComments.has(c.parentId);
    if (!reply && !myPosts.has(c.post)) return;
    const p = byId.get(c.post);
    if (!p) return;
    out.push({ id: `c:${c.id}`, kind: reply ? 'reply' : 'comment', post: c.post, postTitle: p.title, who: c.author, text: c.body, comment: c.id, at: c.createdAt });
  });
  likes.forEach((l) => {
    if (l.member === me || !myPosts.has(l.post) || !recent(l.createdAt)) return;
    const p = byId.get(l.post);
    if (!p) return;
    out.push({ id: `l:${l.id}`, kind: 'like', post: l.post, postTitle: p.title, who: l.member, text: '', comment: null, at: l.createdAt });
  });
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

const clip = (s: string, n: number) => {
  const v = s.replace(/\s+/g, ' ').trim();
  return v.length > n ? `${v.slice(0, n - 1)}…` : v;
};

/** 목록 · Hub 알림 한 줄 */
export function activityLine(a: BlogActivity, name: string): string {
  const t = `‘${clip(a.postTitle, 40)}’`;
  if (a.kind === 'like') return `${name} 님이 ${t} 글에 공감했습니다`;
  if (a.kind === 'reply') return `${name} 님이 ${t} 글의 내 댓글에 답글을 남겼습니다`;
  return `${name} 님이 ${t} 글에 댓글을 남겼습니다`;
}

/* ── 소식 받기 ─────────────────────────────────────────── */

/** blogStore.ts 의 브라우저 저장 키 - 블로그 화면 코드를 Hub 첫 짐에 싣지 않으려고 따로 적는다(reads.ts 와 같은 값) */
const BLOG_LOCAL_KEY = 'mate.taskmanager.blog.v1';

function readLocal(me: string): BlogActivity[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(BLOG_LOCAL_KEY) ?? 'null') as
      { posts?: unknown; comments?: unknown; likes?: unknown } | null;
    const list = <T,>(x: unknown) => (Array.isArray(x) ? (x as T[]).filter((i) => !!i && typeof i === 'object') : []);
    return activityOf(me, list<ActPost>(v?.posts), list<ActComment>(v?.comments), list<ActLike>(v?.likes));
  } catch {
    return [];
  }
}

interface CommentRow { id: string; post: string; parent_id: string | null; author: string | null; body: string; removed: boolean; created_at: string }
interface LikeRow { id: string; post: string; member: string; created_at: string }

/** 내 글 · 내 댓글 · 최근 30일 댓글 · 공감만 - 글 본문은 받지 않는다. 표가 없거나 연결 문제면 null */
async function readRemote(me: string): Promise<BlogActivity[] | null> {
  const c = sb();
  const floor = new Date(Date.now() - KEEP).toISOString();
  const [mp, mc, cm, lk] = await Promise.all([
    c.from('tm_blog_posts').select('id, title').eq('author', me).limit(1000),
    c.from('tm_blog_comments').select('id').eq('author', me).limit(2000),
    c.from('tm_blog_comments').select('id, post, parent_id, author, body, removed, created_at')
      .gt('created_at', floor).order('created_at', { ascending: false }).limit(500),
    c.from('tm_blog_likes').select('id, post, member, created_at')
      .gt('created_at', floor).order('created_at', { ascending: false }).limit(500),
  ]);
  if (mp.error || mc.error || cm.error || lk.error || !mp.data || !mc.data || !cm.data || !lk.data) return null;
  const posts: ActPost[] = (mp.data as { id: string; title: string }[]).map((r) => ({ id: r.id, title: r.title, author: me }));
  const mine = new Set((mc.data as { id: string }[]).map((r) => r.id));
  const comments: ActComment[] = (cm.data as CommentRow[]).map((r) => ({
    id: r.id, post: r.post, parentId: r.parent_id ?? null, author: r.author ?? null, body: r.body ?? '', removed: !!r.removed, createdAt: r.created_at,
  }));
  const likes: ActLike[] = (lk.data as LikeRow[]).map((r) => ({ id: r.id, post: r.post, member: r.member, createdAt: r.created_at }));
  // 남의 글에서 내 댓글에 달린 답글 - 그 글 제목만 따로 읽는다
  const myPosts = new Set(posts.map((p) => p.id));
  const others = [...new Set(comments
    .filter((x) => !x.removed && x.author !== me && !!x.parentId && mine.has(x.parentId) && !myPosts.has(x.post))
    .map((x) => x.post))].slice(0, 100);
  if (others.length > 0) {
    const { data, error } = await c.from('tm_blog_posts').select('id, title, author').in('id', others);
    if (!error && data) (data as ActPost[]).forEach((r) => posts.push({ id: r.id, title: r.title, author: r.author ?? null }));
  }
  return activityOf(me, posts, comments, likes, mine);
}

export interface ActivityFeed {
  /** 누구의 소식인가 - 로그인이 바뀐 직후 옛 사람 것을 새 소식으로 알리지 않게 */
  me: string;
  items: BlogActivity[];
  /** 한 번이라도 읽었다 - 그 전에는 새 소식을 가리지 않는다 */
  loaded: boolean;
}

/**
 * 나에게 온 블로그 소식 - 블로그 화면을 열지 않아도 받는다(메뉴 숫자 · 윈도우 알림).
 * 댓글 · 공감이 생기거나 지워지면 실시간으로, 그 밖에는 탭으로 돌아올 때와 5분마다 다시 읽는다
 */
export function useBlogActivity(me: string): ActivityFeed {
  const [feed, setFeed] = useState<ActivityFeed>({ me, items: [], loaded: false });
  useEffect(() => {
    setFeed({ me, items: [], loaded: false });
    if (!me) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const items = isRemote ? await readRemote(me).catch(() => null) : readLocal(me);
      if (alive && items) setFeed({ me, items, loaded: true });
    };
    const soon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void read(), 600);
    };
    void read();
    const every = setInterval(() => void read(), 5 * 60_000);
    const onShow = () => { if (document.visibilityState === 'visible') soon(); };
    document.addEventListener('visibilitychange', onShow);
    // 브라우저 저장 모드 - 다른 탭에서 쓴 댓글 · 공감
    const onStorage = (e: StorageEvent) => { if (e.key === BLOG_LOCAL_KEY || e.key === null) soon(); };
    if (!isRemote) window.addEventListener('storage', onStorage);
    const client = isRemote ? sb() : null;
    const channel = client
      ?.channel(`tm-blog-activity-${Math.random().toString(36).slice(2, 10)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tm_blog_comments' }, soon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tm_blog_likes' }, soon)
      .subscribe();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      clearInterval(every);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('storage', onStorage);
      if (client && channel) void client.removeChannel(channel);
    };
  }, [me]);
  return feed;
}

/* ── 윈도우 알림(브라우저 알림) 켜고 끄기 ───────────────── */

export type NotifyState = 'unsupported' | 'off' | 'on' | 'blocked';

const PREF_KEY = 'mate.hub.blogNotify.v1';
const prefSubs = new Set<() => void>();
const bumpPref = () => prefSubs.forEach((f) => f());

/** 휴대폰 브라우저는 창에서 바로 띄우는 알림을 받지 않는다(안드로이드 Chrome 은 오류) - PC 만 */
function supported(): boolean {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  return !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

function notifyState(): NotifyState {
  if (!supported()) return 'unsupported';
  const perm = Notification.permission;
  if (perm === 'denied') return 'blocked';
  if (perm !== 'granted') return 'off';
  let pref: string | null = null;
  try { pref = window.localStorage.getItem(PREF_KEY); } catch { /* 저장이 막힌 환경 */ }
  return pref === 'off' ? 'off' : 'on';
}

function subscribePref(fn: () => void) {
  prefSubs.add(fn);
  const onStorage = (e: StorageEvent) => { if (e.key === PREF_KEY || e.key === null) fn(); };
  // 주소창 사이트 설정에서 알림을 바꾼 것 - 창으로 돌아올 때 다시 본다
  const onFocus = () => fn();
  window.addEventListener('storage', onStorage);
  window.addEventListener('focus', onFocus);
  return () => {
    prefSubs.delete(fn);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('focus', onFocus);
  };
}

export function useNotifyState(): NotifyState {
  return useSyncExternalStore(subscribePref, notifyState, () => 'unsupported');
}

const ICON = '/icon.png';

function show(title: string, body: string, tag: string, onClick?: () => void): boolean {
  try {
    const n = new Notification(title, { body, tag, icon: ICON, lang: 'ko' });
    n.onclick = () => {
      window.focus();
      n.close();
      onClick?.();
    };
    return true;
  } catch {
    return false;
  }
}

/** 켜기 - 브라우저가 처음 한 번 허락을 묻는다. 켜지면 시험 알림을 하나 띄운다 */
export async function enableNotify(): Promise<NotifyState> {
  if (!supported()) return 'unsupported';
  let perm = Notification.permission;
  if (perm === 'default') {
    try { perm = await Notification.requestPermission(); } catch { /* 옛 브라우저 */ }
  }
  if (perm === 'granted') {
    try { window.localStorage.setItem(PREF_KEY, 'on'); } catch { /* 저장이 막힌 환경 */ }
    testNotify();
  }
  bumpPref();
  return notifyState();
}

export function disableNotify() {
  try { window.localStorage.setItem(PREF_KEY, 'off'); } catch { /* 저장이 막힌 환경 */ }
  bumpPref();
}

export function testNotify(): boolean {
  return show('MATE 블로그 알림이 켜졌습니다', '내 글에 댓글 · 공감이 달리거나 내 댓글에 답글이 달리면 이렇게 알려 드립니다.', 'mate-blog-test');
}

/* ── 새 소식이 오면 알리기 ─────────────────────────────── */

/** 이미 알린 소식 - 탭 여러 개가 같은 소식을 두 번 알리지 않게 함께 본다 */
const SENT_KEY = 'mate.hub.blogNotified.v1';

function readSent(): string[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(SENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function addSent(ids: string[]) {
  try { window.localStorage.setItem(SENT_KEY, JSON.stringify([...readSent(), ...ids].slice(-300))); } catch { /* 저장이 막힌 환경 */ }
}

const looking = () => document.visibilityState === 'visible' && document.hasFocus();
const MAX_POPUPS = 3;

export interface NotifierOptions {
  me: string;
  feed: ActivityFeed;
  /** 아직 안 본 소식인가(reads.ts 'blogact') */
  unread(a: BlogActivity): boolean;
  nameOf(id: string | null): string;
  /** 알림을 누르면 - 블로그에서 그 글을 연다 */
  open(a: BlogActivity): void;
  /** Hub 를 보고 있을 때 - Hub 아래 알림으로 */
  inApp(text: string, a: BlogActivity): void;
}

/**
 * 처음 읽은 소식은 알리지 않고(메뉴 숫자로 보인다), 그 뒤에 새로 온 것만 알린다.
 * Hub 를 보고 있으면 Hub 알림 하나, 다른 창을 보고 있으면 윈도우 알림(셋까지, 넘으면 한 장으로 묶음).
 * 보고 있지 않은 탭은 잠깐 기다렸다가 다른 탭이 이미 알렸는지 보고 띄운다
 */
export function useBlogNotifier(o: NotifierOptions) {
  const opt = useRef(o);
  opt.current = o;
  const known = useRef<{ me: string; ids: Set<string> } | null>(null);
  /** 띄우기를 기다리는 것 - 그사이 소식이 또 와도 지우지 않고, 화면을 떠날 때만 */
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const all = timers.current;
    return () => { all.forEach(clearTimeout); all.clear(); };
  }, []);

  useEffect(() => {
    const { feed } = o;
    if (!feed.loaded || !feed.me || feed.me !== o.me) return;
    if (known.current?.me !== feed.me) {
      known.current = { me: feed.me, ids: new Set(feed.items.map((a) => a.id)) };
      return;
    }
    const seen = known.current.ids;
    const fresh = feed.items.filter((a) => !seen.has(a.id));
    fresh.forEach((a) => seen.add(a.id));
    const todo = fresh.filter((a) => opt.current.unread(a));
    if (todo.length === 0) return;

    if (looking()) {
      const a = todo[0];
      // 지금 그 글을 보고 있으면 댓글이 눈앞에 뜬다 - 따로 알리지 않는다
      if (new URLSearchParams(window.location.search).get('post') === a.post) {
        addSent(todo.map((x) => x.id));
        return;
      }
      addSent(todo.map((x) => x.id));
      const line = activityLine(a, opt.current.nameOf(a.who));
      opt.current.inApp(todo.length > 1 ? `${line} 외 ${todo.length - 1}건` : line, a);
      return;
    }
    if (notifyState() !== 'on') return;
    const t = setTimeout(() => {
      timers.current.delete(t);
      const sent = new Set(readSent());
      const left = todo.filter((a) => !sent.has(a.id));
      if (left.length === 0) return;
      addSent(left.map((a) => a.id));
      const { nameOf, open } = opt.current;
      if (left.length > MAX_POPUPS) {
        const a = left[0];
        show(`블로그 새 소식 ${left.length}건`, `${activityLine(a, nameOf(a.who))} 외 ${left.length - 1}건`, 'mate-blog-many', () => open(a));
        return;
      }
      left.slice(0, MAX_POPUPS).forEach((a) => {
        const name = nameOf(a.who);
        const title = a.kind === 'like' ? `${name} 님이 내 글에 공감했습니다`
          : a.kind === 'reply' ? `${name} 님이 내 댓글에 답글을 남겼습니다`
            : `${name} 님이 내 글에 댓글을 남겼습니다`;
        const body = `‘${clip(a.postTitle, 60)}’${a.text ? `\n${clip(a.text, 140)}` : ''}`;
        show(title, body, `mate-blog-${a.id}`, () => open(a));
      });
    }, 1200 + Math.floor(Math.random() * 600));
    timers.current.add(t);
  }, [o.feed]); // eslint-disable-line react-hooks/exhaustive-deps
}
