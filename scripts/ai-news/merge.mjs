#!/usr/bin/env node
/*
 * Hub 'AI 소식' 데이터 정리 도구 - 매일 도는 GitHub Actions(.github/workflows/ai-news.yml)가 collect.mjs 다음에 쓴다.
 *
 * 데이터는 저장소의 데이터 전용 가지 claude/ai-news 에만 있다(사이트 코드와 섞지 않는다).
 *   news.json   - 모은 소식 전부(최근 60일). Hub 의 AI 소식 화면이 읽는다
 *   latest.json - 최근 7일 소식의 id · 모은 시각만. Hub 왼쪽 메뉴의 빨간 숫자용(작게)
 *   vercel.json - 이 가지에 올려도 Vercel 이 배포하지 않게
 *
 * 쓰는 법
 *   node scripts/ai-news/merge.mjs known <데이터 폴더>
 *       이미 알린 소식(최근 21일)의 제목 · 주소를 보여 준다 - 같은 소식을 또 고르지 않게
 *   node scripts/ai-news/merge.mjs add <오늘 고른 소식.json> <데이터 폴더> [--searched x,threads,...] [--note "한 줄"]
 *       고른 소식을 검사해 합치고 위 파일들을 쓴다. 틀린 항목은 이유와 함께 빼고 알린다
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const KEEP_DAYS = 60;
const LATEST_DAYS = 7;
const KNOWN_DAYS = 21;
const MAX_PER_RUN = 15;

const KINDS = ['skill', 'model', 'tool'];
const TOPICS = ['unity3d', 'unity2d', 'game', 'video', 'web'];
const PLATFORMS = ['x', 'threads', 'instagram', 'facebook', 'youtube', 'github', 'web'];

const DAY = 86_400_000;

/** 서울 날짜(YYYY-MM-DD) */
function seoulDate(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

function fail(msg) {
  console.error(`오류: ${msg}`);
  process.exit(1);
}

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    fail(`${path} 를 읽지 못했습니다 - ${e.message}`);
  }
}

/** 같은 글을 가리키는 주소를 하나로 - 추적 꼬리표 · 끝 / 를 떼고 x.com · youtube 짧은 주소를 맞춘다 */
function normUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  u.protocol = 'https:';
  u.hash = '';
  let host = u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
  if (host === 'twitter.com') host = 'x.com';
  if (host === 'threads.net') host = 'threads.com';
  if (host === 'youtu.be') {
    const id = u.pathname.slice(1);
    u = new URL(`https://youtube.com/watch?v=${id}`);
    host = 'youtube.com';
  }
  u.hostname = host;
  for (const k of [...u.searchParams.keys()]) {
    if (/^utm_|^(fbclid|gclid|igsh|igshid|ref_src|ref_url|mibextid|xmt)$/i.test(k)) u.searchParams.delete(k);
    // x.com 의 s · t 는 공유 꼬리표(다른 곳에서는 뜻이 있을 수 있어 그대로 둔다)
    else if (host === 'x.com' && /^(s|t)$/.test(k)) u.searchParams.delete(k);
  }
  if (host === 'youtube.com' && u.pathname === '/watch') {
    const v = u.searchParams.get('v');
    u.search = v ? `?v=${v}` : '';
  }
  u.pathname = u.pathname.replace(/\/+$/, '') || '/';
  return u.toString();
}

function platformOf(url) {
  const host = new URL(url).hostname;
  if (host === 'x.com') return 'x';
  if (host === 'threads.com') return 'threads';
  if (host.endsWith('instagram.com')) return 'instagram';
  if (host.endsWith('facebook.com') || host === 'fb.watch') return 'facebook';
  if (host.endsWith('youtube.com')) return 'youtube';
  if (host === 'github.com') return 'github';
  return 'web';
}

/** 검색 결과 쪽 · 첫 화면처럼 글 하나를 가리키지 않는 주소 */
function isListingUrl(url) {
  const u = new URL(url);
  const h = u.hostname;
  const p = u.pathname;
  if (/(^|\.)google\.[a-z.]+$/.test(h) || h.endsWith('bing.com') || h.endsWith('duckduckgo.com')) return true;
  if (h === 'x.com' && (p === '/' || p.startsWith('/search') || p.startsWith('/hashtag') || p.startsWith('/explore'))) return true;
  if (h.endsWith('youtube.com') && (p === '/' || p.startsWith('/results') || p.startsWith('/hashtag'))) return true;
  if (h.endsWith('instagram.com') && (p === '/' || p.startsWith('/explore'))) return true;
  if (h.endsWith('facebook.com') && (p === '/' || p.startsWith('/search') || p.startsWith('/hashtag'))) return true;
  if (h === 'threads.com' && (p === '/' || p.startsWith('/search'))) return true;
  return false;
}

// 줄표(— –)는 Hub 문구에 쓰지 않는다 - 쉼표로
const text = (v, max) => (typeof v === 'string' ? v.replace(/\s*[—–]\s*/g, ', ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** 카드뉴스 표지 바탕 그림 - https 주소만 */
function imageUrl(v) {
  if (typeof v !== 'string' || v.length > 1000) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** 고른 소식 하나 검사 - 맞으면 저장할 모양, 틀리면 이유 */
function check(raw, today, now) {
  if (!raw || typeof raw !== 'object') return { error: '항목이 객체가 아님' };
  const url = normUrl(raw.url);
  if (!url) return { error: `주소가 틀림: ${raw.url}` };
  if (isListingUrl(url)) return { error: `글 하나가 아닌 검색 · 목록 주소: ${url}` };
  const title = text(raw.title, 120);
  const summary = text(raw.summary, 600);
  if (title.length < 4) return { error: `제목이 너무 짧음: ${url}` };
  if (summary.length < 20) return { error: `요약이 너무 짧음: ${url}` };
  const kind = KINDS.includes(raw.kind) ? raw.kind : null;
  if (!kind) return { error: `kind 는 ${KINDS.join(' · ')} 가운데 하나: ${url}` };
  const topics = Array.isArray(raw.topics) ? [...new Set(raw.topics.filter((t) => TOPICS.includes(t)))] : [];
  if (topics.length === 0) return { error: `topics 는 ${TOPICS.join(' · ')} 가운데 하나 이상: ${url}` };
  let publishedAt = null;
  if (typeof raw.publishedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.publishedAt)) {
    const t = Date.parse(`${raw.publishedAt}T00:00:00+09:00`);
    // 내일 이후 날짜는 잘못 읽은 것 - 버린다. 너무 오래된 것은 새 소식이 아니다
    if (Number.isFinite(t) && t <= now + DAY) publishedAt = raw.publishedAt;
    if (publishedAt && now - t > 14 * DAY) return { error: `${raw.publishedAt} 에 나온 지난 소식: ${url}` };
  }
  const imp = Number(raw.importance);
  return {
    item: {
      id: `n${createHash('sha1').update(url).digest('hex').slice(0, 12)}`,
      date: today,
      collectedAt: new Date(now).toISOString(),
      publishedAt,
      kind,
      claude: raw.claude === true,
      topics,
      platform: platformOf(url),
      source: text(raw.source, 80),
      title,
      // 카드뉴스: 표지 한 줄 · 본문 카드 2~4장(없으면 Hub 가 제목 · 요약으로 대신 만든다)
      cover: text(raw.cover, 40),
      summary,
      cards: Array.isArray(raw.cards) ? raw.cards.map((c) => text(c, 140)).filter((c) => c.length >= 4).slice(0, 4) : [],
      use: text(raw.use, 240),
      url,
      image: imageUrl(raw.image),
      importance: imp === 1 || imp === 3 ? imp : 2,
    },
  };
}

function load(dir) {
  const feed = readJson(join(dir, 'news.json'), null);
  if (feed === null) return { version: 1, updatedAt: null, items: [], runs: [] };
  if (!feed || !Array.isArray(feed.items) || !Array.isArray(feed.runs)) fail(`${dir}/news.json 모양이 틀립니다`);
  return feed;
}

function known(dir) {
  const feed = load(dir);
  const floor = seoulDate(Date.now() - KNOWN_DAYS * DAY);
  const rows = feed.items.filter((i) => i.date >= floor);
  console.log(`이미 알린 소식 ${rows.length}건(최근 ${KNOWN_DAYS}일) - 같은 것은 고르지 않는다`);
  for (const i of rows) console.log(`- [${i.date}] ${i.title} | ${i.url}`);
}

function add(file, dir, opts) {
  const now = Date.now();
  const today = seoulDate(now);
  const raw = readJson(file, null);
  // 소식 배열, 또는 collect.mjs 가 쓰는 { items, searched, note } - 찾아본 곳 · 한 줄은 옵션이 없을 때 이 값으로
  const picked = Array.isArray(raw) ? raw : raw && Array.isArray(raw.items) ? raw.items : null;
  if (!picked) fail(`${file} 는 소식 배열 또는 { items: [...] } JSON 이어야 합니다`);
  if (!Array.isArray(raw)) {
    if (opts.searched === undefined && Array.isArray(raw.searched)) opts.searched = raw.searched.join(',');
    if (opts.note === undefined && typeof raw.note === 'string') opts.note = raw.note;
  }

  const feed = load(dir);
  const seen = new Set(feed.items.map((i) => i.url));
  const added = [];
  const rejected = [];
  for (const raw of picked) {
    const r = check(raw, today, now);
    if (r.error) { rejected.push(r.error); continue; }
    if (seen.has(r.item.url)) { rejected.push(`이미 알린 소식: ${r.item.url}`); continue; }
    seen.add(r.item.url);
    added.push(r.item);
  }
  // 한 번에 너무 많으면 중요한 것부터
  added.sort((a, b) => b.importance - a.importance);
  const over = added.splice(MAX_PER_RUN);
  for (const o of over) rejected.push(`하루 ${MAX_PER_RUN}건을 넘어 뺌: ${o.url}`);

  const floor = seoulDate(now - KEEP_DAYS * DAY);
  const items = [...added, ...feed.items]
    .filter((i) => i.date >= floor)
    .sort((a, b) => (a.date === b.date ? b.importance - a.importance || b.collectedAt.localeCompare(a.collectedAt) : b.date.localeCompare(a.date)));
  const searched = (opts.searched ?? '').split(',').map((s) => s.trim()).filter((s) => PLATFORMS.includes(s));
  const runs = [{ date: today, at: new Date(now).toISOString(), added: added.length, searched, note: text(opts.note, 300) }, ...feed.runs].slice(0, KEEP_DAYS);
  const out = { version: 1, updatedAt: new Date(now).toISOString(), items, runs };

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'news.json'), `${JSON.stringify(out, null, 1)}\n`);
  const lfloor = seoulDate(now - LATEST_DAYS * DAY);
  const latest = { updatedAt: out.updatedAt, items: items.filter((i) => i.date >= lfloor).map((i) => ({ id: i.id, at: i.collectedAt })) };
  writeFileSync(join(dir, 'latest.json'), `${JSON.stringify(latest)}\n`);
  writeFileSync(join(dir, 'vercel.json'), `${JSON.stringify({ $schema: 'https://openapi.vercel.sh/vercel.json', git: { deploymentEnabled: false } }, null, 2)}\n`);
  writeFileSync(join(dir, 'README.md'),
    '# MATE Hub AI 소식 데이터\n\n매일 07:00(서울) GitHub Actions 가 Claude API 로 채우는 데이터 전용 가지입니다. 사이트 코드는 없습니다.\n'
    + '만드는 법은 main 가지의 `.github/workflows/ai-news.yml` · `scripts/ai-news/`, 보는 곳은 Hub > 커뮤니티 > AI 소식.\n');

  console.log(`합침: 새 소식 ${added.length}건, 뺀 것 ${rejected.length}건, 남은 소식 ${items.length}건(최근 ${KEEP_DAYS}일)`);
  for (const r of rejected) console.log(`  뺌 - ${r}`);
  console.log(`ADDED=${added.length}`);
}

const [cmd, a, b, ...rest] = process.argv.slice(2);
const opts = {};
for (let i = 0; i < rest.length; i += 2) {
  if (rest[i] === '--searched') opts.searched = rest[i + 1];
  else if (rest[i] === '--note') opts.note = rest[i + 1];
}
if (cmd === 'known' && a) known(a);
else if (cmd === 'add' && a && b) add(a, b, opts);
else fail('쓰는 법: merge.mjs known <데이터 폴더> | merge.mjs add <소식.json> <데이터 폴더> [--searched x,threads] [--note "..."]');
