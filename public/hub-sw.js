/*
 * Hub 앱(PWA)의 서비스 워커 - 범위는 /hub/ 뿐이다(등록은 src/app/hub/Pwa.tsx).
 *
 * 화면과 자료는 저장해 두지 않는다. 배포 뒤에 옛 화면이 남거나, 로그아웃한 기기에 팀 자료가 남는 일을 막으려는 것이다.
 * 하는 일은 하나 - 인터넷이 끊겨 쪽을 못 받으면 브라우저 오류 화면 대신 hub-offline.html 을 보인다.
 * hub-offline.html 을 고치면 CACHE 의 숫자를 올린다.
 */
const CACHE = 'mate-hub-offline-1';
const OFFLINE = '/hub-offline.html';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.add(new Request(OFFLINE, { cache: 'reload' }))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('mate-hub-') && k !== CACHE) await caches.delete(k);
    // 워커가 깨는 동안 쪽 요청을 먼저 보내 여는 속도를 늦추지 않는다
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith((async () => {
    try {
      return (await e.preloadResponse) || (await fetch(e.request));
    } catch {
      return (await caches.match(OFFLINE)) || Response.error();
    }
  })());
});
