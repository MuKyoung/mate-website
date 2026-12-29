'use client';

/*
 * 서버에서 받은 줄을 이 브라우저(IndexedDB)에 둔다 - Hub 를 다시 열 때 바뀐 줄만 받으려고(전송량 줄이기, 2026-12-29).
 *
 *   · 화면은 이것을 곧바로 그리지 않는다. 서버의 고친 시각과 맞춰 본 줄만 쓴다(remote.ts 의 readFresh).
 *   · 사람마다 · 표마다 따로 두고, 로그아웃하거나 승인이 풀리면 통째로 지운다(clearRowCache).
 *   · 쓸 수 없는 브라우저(사생활 보호 창 · 저장 공간 부족)에서는 조용히 없는 것으로 본다 - 서버에서 모두 받는다.
 */

type Row = { id: string };
type Meta = { v: number; fullAt: number };

const DB_NAME = 'mate.hub.rows';
const ROWS = 'rows';
const META = 'meta';
/** 둔 것을 모두 버리고 새로 받게 하려면 올린다 */
const VERSION = 1;
/** 이보다 오래된 것은 한 번 통째로 다시 받는다 - 고친 시각이 바뀌지 않는 손질(SQL 로 직접 고치기 등)이 남아도 여기서 풀린다 */
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
/** 저장소가 답하지 않을 때(다른 탭이 붙들고 있는 등) 기다리는 시간 */
const OPEN_WAIT = 3000;

let opening: Promise<IDBDatabase | null> | null = null;
/** 지운 뒤에 늦게 끝난 읽기가 다시 써 넣지 않게 - 다음에 읽을 때(다시 로그인) 풀린다 */
let closed = false;

function open(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  const p = new Promise<IDBDatabase | null>((resolve) => {
    const giveUp = () => {
      if (opening === p) opening = null;
      resolve(null);
    };
    const timer = setTimeout(giveUp, OPEN_WAIT);
    try {
      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(ROWS);
        req.result.createObjectStore(META);
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        const db = req.result;
        const drop = () => { if (opening === p) opening = null; };
        db.onversionchange = () => { db.close(); drop(); };
        db.onclose = drop;
        resolve(db);
      };
      req.onerror = () => { clearTimeout(timer); giveUp(); };
    } catch {
      clearTimeout(timer);
      // opening 이 정해진 뒤에 비운다
      setTimeout(giveUp, 0);
    }
  });
  opening = p;
  return p;
}

/** 한 묶음을 끝까지 돌린다. 못 하면 null - 던지지 않는다 */
async function run<T>(mode: IDBTransactionMode, job: (tx: IDBTransaction) => (() => T) | void): Promise<T | null> {
  const db = await open();
  if (!db) return null;
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction([ROWS, META], mode);
      const value = job(tx);
      tx.oncomplete = () => resolve(value ? value() : null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** scope 의 줄 모두. 'scope|' 로 시작하는 열쇠의 범위다('}' 는 '|' 바로 다음 글자) */
const rangeOf = (scope: string) => IDBKeyRange.bound(`${scope}|`, `${scope}}`, false, true);

export async function readRowCache<R extends Row>(scope: string): Promise<R[]> {
  closed = false;
  const got = await run('readonly', (tx) => {
    const meta = tx.objectStore(META).get(scope) as IDBRequest<Meta | undefined>;
    const rows = tx.objectStore(ROWS).getAll(rangeOf(scope)) as IDBRequest<R[]>;
    return () => {
      const m = meta.result;
      const age = m ? Date.now() - m.fullAt : -1;
      return m && m.v === VERSION && age >= 0 && age < MAX_AGE ? rows.result : [];
    };
  });
  return got ?? [];
}

/** put 을 넣고 drop 을 뺀다. full 이면 그 표에 두었던 것을 모두 버리고 put 만 남긴다 */
export async function writeRowCache(scope: string, put: Row[], drop: string[], full = false): Promise<void> {
  if (closed || (!full && !put.length && !drop.length)) return;
  await run('readwrite', (tx) => {
    // 여는 사이에 로그아웃했으면 쓰지 않는다
    if (closed) return;
    const rows = tx.objectStore(ROWS);
    if (full) {
      rows.delete(rangeOf(scope));
      tx.objectStore(META).put({ v: VERSION, fullAt: Date.now() } satisfies Meta, scope);
    }
    drop.forEach((id) => rows.delete(`${scope}|${id}`));
    put.forEach((r) => rows.put(r, `${scope}|${r.id}`));
  });
}

/** 이 브라우저에 둔 팀 자료를 모두 지운다 - 로그아웃 · 승인 해제 */
export async function clearRowCache(): Promise<void> {
  closed = true;
  await run('readwrite', (tx) => {
    tx.objectStore(ROWS).clear();
    tx.objectStore(META).clear();
  });
}
