'use client';

import { useId, useSyncExternalStore } from 'react';
import { useDomains } from './domainStore';
import { titleTag } from './types';
import { DOMAIN_FILL, Modal, tmBtn, tmCallout, tmGhostBtn } from './ui';

/*
 * 설정 - 사람마다 좋아하는 쪽이 갈리는 기능을 켜고 끈다. 이 브라우저에만 남는다(화면 모드 · 걸러 보기와 같다).
 */

/** 업무 제목 앞에 영역 키워드(JM) …)를 저절로 붙일까 - 처음에는 꺼 둔다 */
const AUTO_TAG_KEY = 'mate.hub.autoTag.v1';

const listeners = new Set<() => void>();
/** 저장이 막힌 브라우저에서는 이번 화면에만 남는다 */
let fallback = false;

function readAutoTag(): boolean {
  try {
    return window.localStorage.getItem(AUTO_TAG_KEY) === 'on';
  } catch {
    return fallback;
  }
}

function setAutoTag(on: boolean) {
  fallback = on;
  try {
    if (on) window.localStorage.setItem(AUTO_TAG_KEY, 'on');
    else window.localStorage.removeItem(AUTO_TAG_KEY);
  } catch { /* 저장이 막힌 환경 */ }
  listeners.forEach((f) => f());
}

const subscribe = (on: () => void) => {
  // 다른 탭에서 바꾼 것도 따라간다
  const other = (e: StorageEvent) => { if (e.key === AUTO_TAG_KEY || e.key === null) on(); };
  listeners.add(on);
  window.addEventListener('storage', other);
  return () => { listeners.delete(on); window.removeEventListener('storage', other); };
};

export const useAutoTag = (): boolean => useSyncExternalStore(subscribe, readAutoTag, () => false);

export function SettingsDialog({ onDomains, onClose }: {
  /** 영역 관리 창을 연다 - 영역을 고칠 수 있는 사람에게만 준다 */
  onDomains?(): void;
  onClose(): void;
}) {
  const uid = useId();
  const domains = useDomains();
  const on = useAutoTag();
  const sample = domains.map(titleTag).find(Boolean) ?? 'JM)';

  return (
    <Modal title="설정" sub="이 브라우저에만 저장됩니다. 다른 기기에서는 따로 켭니다" size="md" onClose={onClose}
      foot={<><span className="flex-1" /><button type="button" onClick={onClose} className={tmBtn}>닫기</button></>}>
      <button type="button" role="switch" aria-checked={on} aria-labelledby={`${uid}-t`} aria-describedby={`${uid}-d`} onClick={() => setAutoTag(!on)}
        className="flex w-full items-center gap-4 rounded-tm-sm bg-tm-bg px-4 py-3.5 text-left">
        <span className="min-w-0 flex-1">
          <b id={`${uid}-t`} className="block text-[15.5px] font-bold text-tm-ink">업무 제목 앞에 키워드 자동으로 붙이기</b>
          <span id={`${uid}-d`} className="mt-0.5 block text-[14px] leading-[1.6] text-tm-sub">
            새 업무를 만들면 영역에 맞는 키워드가 제목 맨 앞에 붙습니다. 예: {sample} 로그인 화면
          </span>
        </span>
        <span aria-hidden className={`inline-block h-7 w-12 flex-none rounded-full p-1 transition-colors duration-150 ${on ? 'bg-tm-blue' : 'bg-tm-edge'}`}>
          <span className={`block h-5 w-5 rounded-full bg-tm-card transition-transform duration-150 ${on ? 'translate-x-5' : ''}`} />
        </span>
      </button>

      <div className="mt-5 flex min-h-9 items-center justify-between gap-3">
        <h3 className="text-[14px] font-bold text-tm-ink">영역별 키워드</h3>
        {onDomains && <button type="button" onClick={onDomains} className={tmGhostBtn}>영역 관리</button>}
      </div>
      <ul className="mt-2 rounded-tm-sm border border-tm-line">
        {domains.map((d) => {
          const tag = titleTag(d);
          return (
            <li key={d.id} className="flex min-h-11 items-center gap-2.5 border-b border-tm-line px-3.5 py-2 last:border-0">
              <span aria-hidden className={`h-2.5 w-2.5 flex-none rounded-[3px] ${DOMAIN_FILL[d.color]}`} />
              <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-tm-ink">{d.label}</span>
              {tag
                ? <b className="flex-none rounded-[6px] bg-tm-tint px-2 py-0.5 text-[14px] font-bold text-tm-deep">{tag}</b>
                : <span className="flex-none text-[13.5px] text-tm-sub">키워드 없음</span>}
            </li>
          );
        })}
      </ul>

      <div className={`${tmCallout} mt-5`}>
        <p className="min-w-0">
          제목 앞에 이미 {sample} 처럼 적었으면 또 붙이지 않습니다. 업무의 영역을 바꾸면 앞의 키워드도 같이 바뀝니다.
          전에 만든 업무의 제목은 그대로 두고, 키워드가 없는 영역에는 붙이지 않습니다.
          붙은 제목은 팀 모두에게 그대로 보입니다.
        </p>
      </div>
    </Modal>
  );
}
