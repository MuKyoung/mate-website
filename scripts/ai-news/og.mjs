/*
 * 원문 페이지의 대표 그림(og:image) 주소 찾기 - Hub 카드뉴스 표지 바탕에 쓴다(collect.mjs).
 * 링크 미리보기와 같은 방식이고 그림은 원문 주소 그대로 걸어 둔다(내려받아 다시 올리지 않는다).
 * X · 스레드 · 인스타그램 · 페이스북은 로그인 벽이라 미리보기 그림이 없거나 곧 만료돼 찾지 않는다.
 * 유튜브는 영상 번호로 썸네일 주소를 바로 만든다. 못 찾으면 null - Hub 는 종류 색 표지로 대신한다.
 */

const SKIP_HOSTS = /(^|\.)(x\.com|twitter\.com|threads\.com|threads\.net|instagram\.com|facebook\.com|fb\.watch)$/i;
/** 저장소 · 문서 이름을 글자로 찍어 만든 미리보기(GitHub · Hugging Face · 문서 사이트의 /api/og)는 표지 글과 겹쳐 지저분하다 - 쓰지 않는다 */
const TEXT_CARD = /^https:\/\/(opengraph\.githubassets\.com|cdn-thumbnails\.huggingface\.co\/social-thumbnails)\/|\/api\/og\b/i;
const KEYS = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'];
const MAX_HTML = 400_000;

function decode(s) {
  return s
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

/** <meta property|name="..." content="..."> 를 키 순서대로 찾는다(속성 순서는 아무래도) */
function metaImage(html) {
  const found = new Map();
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]?.trim();
    if (key && content && KEYS.includes(key) && !found.has(key)) found.set(key, content);
  }
  for (const k of KEYS) if (found.has(k)) return decode(found.get(k));
  return null;
}

function youtubeId(u) {
  if (u.hostname === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null;
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
  if (u.pathname === '/watch') return u.searchParams.get('v');
  return /^\/(?:shorts|embed|live)\/([\w-]{6,})/.exec(u.pathname)?.[1] ?? null;
}

/** 대표 그림의 https 주소, 없으면 null. 실패는 조용히 null(수집을 멈추지 않는다) */
export async function ogImage(pageUrl, timeoutMs = 8000) {
  let u;
  try {
    u = new URL(pageUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || SKIP_HOSTS.test(u.hostname)) return null;
  const yt = youtubeId(u);
  if (yt) return /^[\w-]{6,20}$/.test(yt) ? `https://i.ytimg.com/vi/${yt}/hqdefault.jpg` : null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(u, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; link-preview)', accept: 'text/html,application/xhtml+xml' },
    });
    if (!res.ok || !res.body || !/html/i.test(res.headers.get('content-type') ?? '')) return null;
    // 대표 그림은 <head> 에 있다 - 앞부분만 읽고 끊는다
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let html = '';
    while (html.length < MAX_HTML) {
      const { done, value } = await reader.read();
      if (done) break;
      html += dec.decode(value, { stream: true });
      if (/<\/head>/i.test(html)) break;
    }
    reader.cancel().catch(() => {});
    const src = metaImage(html);
    if (!src) return null;
    const img = new URL(src, res.url);
    return img.protocol === 'https:' && img.href.length < 1000 && !TEXT_CARD.test(img.href) ? img.href : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
