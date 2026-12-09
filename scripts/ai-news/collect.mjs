#!/usr/bin/env node
/*
 * Hub 'AI 소식' 매일 수집 - Claude API(웹 검색 · 웹 열기 도구)로 새 소식을 찾아 JSON 으로 낸다.
 *
 * GitHub Actions(.github/workflows/ai-news.yml)가 매일 07:00(서울)에 돌린다. 비용은 저장소 비밀값 ANTHROPIC_API_KEY 의
 * Console 조직에서 빠진다 - Claude 요금제에 딸린 월 API 크레딧을 받도록 연결한 조직의 열쇠를 넣는다.
 * Claude 구독 사용량 · Claude Code 와는 따로이고, 크레딧이 떨어지면 요청이 거절될 뿐 구독으로 넘어가지 않는다.
 *
 *   node scripts/ai-news/collect.mjs <데이터 폴더> <결과.json>
 *
 * 지시는 prompt.md, 결과는 { items, searched, note } - merge.mjs add 가 검사해 합친다.
 * 쓴 토큰 · 검색 수 · 어림 비용은 로그와 GitHub 작업 요약에 남긴다.
 * 모델을 바꾸려면 저장소 변수 AI_NEWS_MODEL(예: claude-sonnet-5-5)을 둔다.
 */

import Anthropic from '@anthropic-ai/sdk';
import { ogImage } from './og.mjs';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const MODEL = process.env.AI_NEWS_MODEL || 'claude-opus-5-5';
/** 100만 토큰당 달러 - 어림 비용 계산용(2026-11 요금표) */
const PRICE = {
  'claude-opus-5-5': { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};
const SEARCH_PRICE = 10 / 1000;
/** 서버 도구가 길어 중간에 멈춘(pause_turn) 것을 이어 가는 횟수까지 합친 요청 수 상한 */
const MAX_ROUNDS = 8;
const KNOWN_DAYS = 21;
const DAY = 86_400_000;

const KINDS = ['skill', 'model', 'tool'];
const TOPICS = ['unity3d', 'unity2d', 'game', 'video', 'web'];
const PLATFORMS = ['x', 'threads', 'instagram', 'facebook', 'youtube', 'github', 'web'];

// strict: 서버가 스키마대로만 내게 한다. 입력이 몇 KB 라 eager_input_streaming 은 켜지 않는다(켜면 서버 검사가 꺼짐). 한 번 더 merge.mjs 가 검사한다.
const SUBMIT = {
  name: 'submit_news',
  description: '오늘 고른 AI 소식을 낸다. 찾기를 모두 마친 뒤 마지막에 한 번만 부른다. 새 소식이 없으면 items 를 빈 배열로.',
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['items', 'searched', 'note'],
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'cover', 'summary', 'cards', 'use', 'kind', 'claude', 'topics', 'source', 'url', 'publishedAt', 'importance'],
          properties: {
            title: { type: 'string', description: '한국어 제목 한 줄' },
            cover: { type: 'string', description: '카드뉴스 표지 문구, 24자 안팎 한 줄' },
            cards: { type: 'array', items: { type: 'string' }, description: '카드뉴스 본문 카드 2~4장, 장마다 한두 문장(60자 안팎, 길어도 80자)' },
            summary: { type: 'string', description: '한국어 요약 2~3문장' },
            use: { type: 'string', description: 'MATE 팀이 쓸 곳 한 줄' },
            kind: { type: 'string', enum: KINDS },
            claude: { type: 'boolean' },
            topics: { type: 'array', items: { type: 'string', enum: TOPICS } },
            source: { type: 'string' },
            url: { type: 'string', description: '검색 결과 · 연 페이지에서 본 원문 주소 그대로' },
            publishedAt: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'YYYY-MM-DD, 모르면 null' },
            importance: { type: 'integer', enum: [1, 2, 3] },
          },
        },
      },
      searched: { type: 'array', items: { type: 'string', enum: PLATFORMS } },
      note: { type: 'string', description: '오늘 찾은 것 한 줄 요약' },
    },
  },
};

const tools = [
  { type: 'web_search_20260318', name: 'web_search', max_uses: 30 },
  { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 12, max_content_tokens: 8000 },
  SUBMIT,
];

function seoulDate(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/** 이미 알린 소식(최근 21일) - 같은 것을 또 고르지 않게 */
function knownList(dir) {
  const path = join(dir, 'news.json');
  if (!existsSync(path)) return [];
  const feed = JSON.parse(readFileSync(path, 'utf8'));
  const floor = seoulDate(Date.now() - KNOWN_DAYS * DAY);
  return (Array.isArray(feed.items) ? feed.items : []).filter((i) => i.date >= floor).map((i) => `- [${i.date}] ${i.title} | ${i.url}`);
}

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, searches: 0, fetches: 0, rounds: 0 };
function addUsage(u) {
  if (!u) return;
  usage.input += u.input_tokens ?? 0;
  usage.output += u.output_tokens ?? 0;
  usage.cacheRead += u.cache_read_input_tokens ?? 0;
  usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
  usage.searches += u.server_tool_use?.web_search_requests ?? 0;
  usage.fetches += u.server_tool_use?.web_fetch_requests ?? 0;
}
function costUsd() {
  const p = PRICE[MODEL] ?? PRICE['claude-opus-5-5'];
  return (usage.input * p.in + usage.output * p.out + usage.cacheRead * p.cacheRead + usage.cacheWrite * p.cacheWrite) / 1e6
    + usage.searches * SEARCH_PRICE;
}

async function collect(dir) {
  const client = new Anthropic({ timeout: 15 * 60_000 });
  const system = readFileSync(join(here, 'prompt.md'), 'utf8');
  const known = knownList(dir);
  const messages = [{
    role: 'user',
    content: `오늘은 ${seoulDate(Date.now())}(서울)입니다.\n\n이미 알린 소식(다시 넣지 말 것, ${known.length}건):\n`
      + `${known.length ? known.join('\n') : '- 없음'}\n\n지금 찾아서 submit_news 로 내 주세요.`,
  }];
  let container;
  let nudged = false;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    usage.rounds = round;
    const params = {
      model: MODEL,
      max_tokens: 32000,
      // 안전 분류기가 거절하면 서버가 다른 모델로 이어 가게(기본 경로)
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      tools,
      messages,
    };
    if (container) params.container = container;
    const msg = await client.beta.messages.stream(params).finalMessage();
    addUsage(msg.usage);
    if (msg.container?.id) container = msg.container.id;
    console.log(`요청 ${round}: ${msg.stop_reason}, 검색 누적 ${usage.searches}번`);

    const submit = msg.content.find((b) => b.type === 'tool_use' && b.name === 'submit_news');
    if (submit) return submit.input;
    if (msg.stop_reason === 'refusal') throw new Error(`요청이 거절됐습니다: ${msg.stop_details?.category ?? '이유 모름'}`);
    if (msg.stop_reason === 'max_tokens') throw new Error('답이 max_tokens 에서 잘렸습니다');
    messages.push({ role: 'assistant', content: msg.content });
    // 서버 도구가 길어 멈췄다 - 그대로 다시 보내면 이어 간다(사용자 말을 덧붙이지 않는다)
    if (msg.stop_reason === 'pause_turn') continue;
    if (nudged) throw new Error('submit_news 를 부르지 않고 끝났습니다');
    nudged = true;
    messages.push({ role: 'user', content: '찾은 결과를 submit_news 도구로 내 주세요. 새 소식이 없으면 items 를 빈 배열로 냅니다.' });
  }
  throw new Error(`요청 ${MAX_ROUNDS}번 안에 끝나지 않았습니다`);
}

const [dir, out] = process.argv.slice(2);
if (!dir || !out) {
  console.error('쓰는 법: node scripts/ai-news/collect.mjs <데이터 폴더> <결과.json>');
  process.exit(1);
}
try {
  const result = await collect(dir);
  const items = Array.isArray(result?.items) ? result.items : [];
  // 카드뉴스 표지 바탕 - 원문의 대표 그림(토큰을 쓰지 않는 보통 요청)
  await Promise.all(items.map(async (i) => { if (i && typeof i === 'object') i.image = await ogImage(i.url); }));
  writeFileSync(out, `${JSON.stringify({ ...result, items, model: MODEL, usage, costUsd: Number(costUsd().toFixed(4)) }, null, 1)}\n`);
  const line = `모델 ${MODEL} · 소식 ${items.length}건 · 검색 ${usage.searches}번 · 열기 ${usage.fetches}번 · 요청 ${usage.rounds}번 · `
    + `입력 ${usage.input + usage.cacheRead + usage.cacheWrite} 토큰(캐시 읽기 ${usage.cacheRead}) · 출력 ${usage.output} 토큰 · 어림 비용 $${costUsd().toFixed(2)}`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### AI 소식 수집\n\n${line}\n\n${result?.note ?? ''}\n`);
} catch (e) {
  const why = e instanceof Anthropic.APIError ? `API ${e.status}: ${e.message}` : e instanceof Error ? e.message : String(e);
  console.error(`수집 실패 - ${why}`);
  console.error(`그때까지 쓴 것: 검색 ${usage.searches}번 · 어림 비용 $${costUsd().toFixed(2)}`);
  process.exit(1);
}
