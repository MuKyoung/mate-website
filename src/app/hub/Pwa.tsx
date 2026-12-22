'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import { IconClose, Modal, tmBtn, tmBtnPrimary } from './ui';

/*
 * Hub 를 휴대폰 앱으로 깔기(PWA, 2026-12-23).
 *
 * - 앱 정보는 public/hub.webmanifest, 끊겼을 때 화면은 public/hub-sw.js + hub-offline.html
 * - 갤럭시 크롬 · 삼성 인터넷은 브라우저가 설치 창을 내준다(beforeinstallprompt). 그 신호는 화면이 뜨기 전에 올 수도 있어
 *   layout.tsx 의 첫 스크립트가 window.__tmInstall 에 잡아 둔다
 * - 아이폰은 설치 창이 없어 '홈 화면에 추가' 순서를 보여 준다
 */
interface InstallEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
declare global {
  interface Window { __tmInstall?: InstallEvent | null }
}

/** installed = 이미 앱으로 열었거나 방금 깔았다, prompt = 바로 깔 수 있다, ios · android = 순서를 보여 준다, none = PC */
export type InstallMode = 'installed' | 'prompt' | 'ios' | 'android' | 'none';

const HIDE_KEY = 'tm-install-hide';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((on) => on());
let done = false;

function readMode(): InstallMode {
  const nav = navigator as Navigator & { standalone?: boolean };
  if (done || nav.standalone || window.matchMedia('(display-mode: standalone)').matches) return 'installed';
  if (window.__tmInstall) return 'prompt';
  // 아이패드는 사파리가 자기를 맥이라고 알린다
  if (/iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1)) return 'ios';
  return /Android/.test(nav.userAgent) ? 'android' : 'none';
}

function subscribe(on: () => void) {
  const mq = window.matchMedia('(display-mode: standalone)');
  const installed = () => { done = true; window.__tmInstall = null; emit(); };
  listeners.add(on);
  window.addEventListener('tm-install', on);
  window.addEventListener('appinstalled', installed);
  mq.addEventListener('change', on);
  return () => {
    listeners.delete(on);
    window.removeEventListener('tm-install', on);
    window.removeEventListener('appinstalled', installed);
    mq.removeEventListener('change', on);
  };
}

export function useInstallMode(): InstallMode {
  return useSyncExternalStore(subscribe, readMode, () => 'none');
}

/** 설치 창을 띄운다. 띄우지 못하면(이미 한 번 썼다) false */
async function askInstall(): Promise<boolean> {
  const ev = window.__tmInstall;
  if (!ev) return false;
  // 한 신호로는 한 번만 물을 수 있다
  window.__tmInstall = null;
  try {
    await ev.prompt();
    await ev.userChoice;
  } catch { return false; } finally { emit(); }
  return true;
}

/** 서비스 워커 등록 - 개발 서버에서는 하지 않는다 */
export function useHubWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/hub-sw.js', { scope: '/hub/', updateViaCache: 'none' })
      .catch(() => { /* 막힌 브라우저(비공개 창 등) - 앱 없이도 Hub 는 그대로 된다 */ });
  }, []);
}

/** 앱으로 설치 - 바로 깔 수 있으면 브라우저 설치 창, 아니면 순서를 적은 창 */
export function useInstall(): { mode: InstallMode; install(): void; dialog: React.ReactNode } {
  const mode = useInstallMode();
  const [open, setOpen] = useState(false);
  return {
    mode,
    install: () => { void askInstall().then((ok) => { if (!ok) setOpen(true); }); },
    dialog: open ? <InstallDialog ios={mode === 'ios'} onClose={() => setOpen(false)} /> : null,
  };
}

const steps = 'flex flex-col gap-4 text-[15.5px] leading-[1.6] text-tm-ink';
function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span aria-hidden className="mt-0.5 grid h-6 w-6 flex-none place-items-center rounded-full bg-tm-tint text-[13px] font-bold text-tm-blue">{n}</span>
      <span className="min-w-0">{children}</span>
    </li>
  );
}

function InstallDialog({ ios, onClose }: { ios: boolean; onClose(): void }) {
  return (
    <Modal title="홈 화면에 Hub 앱 놓기" size="sm" onClose={onClose}
      foot={<button type="button" onClick={onClose} className={`${tmBtn} flex-1`}>확인</button>}>
      {ios ? (
        <ol className={steps}>
          <Step n={1}><b>사파리</b>에서 이 화면을 엽니다. 카카오톡 안에서 열린 화면에서는 되지 않습니다.</Step>
          <Step n={2}>
            <b>공유</b> 단추{' '}
            <svg viewBox="0 0 20 20" width={18} height={18} aria-hidden className="inline align-[-3px] text-tm-blue" fill="none" stroke="currentColor"
              strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 12.5V2.8M6.8 5.8L10 2.6l3.2 3.2M6.5 8.5H4.8v8.7h10.4V8.5h-1.7" />
            </svg>
            를 누릅니다.
          </Step>
          <Step n={3}>목록을 내려 <b>홈 화면에 추가</b>를 누르고 <b>추가</b>를 누릅니다.</Step>
          <Step n={4}>홈 화면의 MATE Hub 를 열어 한 번 더 로그인합니다.</Step>
        </ol>
      ) : (
        <ol className={steps}>
          <Step n={1}><b>크롬</b>이나 <b>삼성 인터넷</b>에서 이 화면을 엽니다. 카카오톡 안에서 열린 화면에서는 되지 않습니다.</Step>
          <Step n={2}>브라우저 메뉴(점 세 개나 줄 세 개)를 엽니다.</Step>
          <Step n={3}><b>홈 화면에 추가</b>나 <b>앱 설치</b>를 누릅니다.</Step>
        </ol>
      )}
    </Modal>
  );
}

/** 휴대폰 첫 화면 위의 한 번짜리 권유 - 닫으면 이 브라우저에서 다시 나오지 않는다(사람 메뉴에는 남는다) */
export function InstallBanner({ mode, onInstall }: { mode: InstallMode; onInstall(): void }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    try { setShow(!localStorage.getItem(HIDE_KEY)); } catch { /* 저장이 막힌 브라우저 - 닫아도 다시 나오므로 아예 띄우지 않는다 */ }
  }, []);
  if (!show || mode === 'installed' || mode === 'none') return null;
  const hide = () => {
    setShow(false);
    try { localStorage.setItem(HIDE_KEY, '1'); } catch { /* 이번 화면에서만 닫힌다 */ }
  };
  return (
    <div className="mb-5 flex flex-none items-center gap-3 rounded-tm bg-tm-card py-3 pl-4 pr-1.5 min-[901px]:hidden">
      <Image src="/images/hub-app/icon-192.png" alt="" width={40} height={40} className="h-10 w-10 flex-none rounded-[11px]" />
      <p className="min-w-0 flex-1 text-[14.5px] font-bold leading-[1.4] text-tm-ink">
        Hub 를 앱으로 쓰기
        <span className="block text-[13px] font-medium text-tm-sub">홈 화면에서 바로 엽니다</span>
      </p>
      <button type="button" onClick={onInstall} className={`${tmBtnPrimary} !h-10 flex-none !px-3.5 !text-[14px]`}>설치</button>
      <button type="button" onClick={hide} aria-label="설치 권유 닫기" className="-ml-2 grid h-11 w-9 flex-none place-items-center text-tm-sub">
        <IconClose size={16} />
      </button>
    </div>
  );
}
