'use client';

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  COLOR_BYS, DEPTH_LABEL, KEY_FALLBACK, STATUSES, peopleOf, statusLabel,
  type ColorBy, type DomainColor, type DomainKey, type Priority, type Status, type Task, type TaskColor, type TaskLevel,
} from './types';
import { useMember } from './members';
import { useDomain } from './domainStore';
import { usePainter } from './colorStore';
import { setTmTheme, useTmTheme, type TmTheme } from './ShellScope';

/*
 * 작업 관리 도구의 화면 부품.
 *
 * 모양은 세종호이스트크레인 리뉴얼 관리자(SejongHoistHomepage 의 admin/(renewal)/_ui)를 옮겼다(2026-10-22).
 * 회색 바탕 위 흰 카드, 14px 모서리, 굵은 제목, 46px 버튼, 가운데 창과 확인 창, 화면 아래 알림.
 * 세종 네이비 자리에는 로고 파랑(tm-blue), 제목 글자에는 짙은 파랑(tm-deep)을 쓴다.
 * 색 · 모서리 · 그림자 값은 tailwind.config.ts 의 tm 한곳에 있다.
 */

/**
 * 옆 패널 안에 초점을 가둔다.
 *
 * 가두지 않으면 Tab 이 뒤쪽 화면으로 빠져나가 키보드만 쓰는 사람이
 * 열려 있는 패널을 잃어버린다. 닫을 때는 열기 전 요소로 되돌린다.
 * (가운데 창은 Modal 이 따로 가둔다)
 */
export function useFocusTrap<T extends HTMLElement>(active = true) {
  const ref = useRef<T>(null);

  useEffect(() => {
    if (!active) return;
    const root = ref.current;
    if (!root) return;

    const prev = document.activeElement as HTMLElement | null;
    const SELECTOR =
      'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

    const focusables = () =>
      Array.from(root.querySelectorAll<HTMLElement>(SELECTOR)).filter((el) => el.offsetParent !== null);

    // 이미 안쪽에 초점이 있으면 건드리지 않는다 (자동 포커스한 입력란을 빼앗지 않기 위해)
    if (!root.contains(document.activeElement)) focusables()[0]?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const list = focusables();
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    root.addEventListener('keydown', onKey);
    return () => {
      root.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [active]);

  return ref;
}

/* ── 색 매핑 - 상태 · 우선순위 · 영역 ───────────────────
   세종 관리자에는 없는 갈래라 같은 결(옅은 바탕 + 짙은 글자 알약)로 늘렸다.
   빨강 · 호박색 · 초록은 급함 · 임박 · 끝남의 뜻으로만 쓰고, 영역은 파랑 · 보라 · 청록 · 회색으로 가른다.
   타임라인 막대처럼 흰 글자를 올리는 채움 색은 모두 4.5:1 을 넘긴다. */

export const PRIORITY_STYLE: Record<Priority, { dot: string; text: string }> = {
  urgent: { dot: 'bg-tm-red', text: 'font-bold text-tm-red-deep' },
  high: { dot: 'bg-tm-warn', text: 'font-bold text-tm-warn' },
  normal: { dot: 'bg-tm-edge', text: 'font-semibold text-tm-sub' },
  // 낮음은 속이 빈 점
  low: { dot: 'border-[1.5px] border-tm-edge bg-tm-card', text: 'font-semibold text-tm-sub' },
};

/** 영역 알약 - 영역의 색으로 */
export const DOMAIN_STYLE: Record<DomainColor, string> = {
  blue: 'bg-tm-tint text-tm-blue',
  violet: 'bg-tm-violet-tint text-tm-violet-deep',
  teal: 'bg-tm-teal-tint text-tm-teal-deep',
  gray: 'bg-tm-bg text-tm-sub ring-1 ring-inset ring-tm-line',
};

/** 영역 채움 - 타임라인 막대 · 캘린더 점 · 메뉴 표식. 흰 글자 대비 5.4:1 이상 */
export const DOMAIN_FILL: Record<DomainColor, string> = {
  blue: 'bg-tm-blue',
  violet: 'bg-tm-violet',
  teal: 'bg-tm-teal',
  gray: 'bg-tm-sub',
};

/** 상태 - 점과 알약(세종 문의 내역의 상태 알약과 같은 꼴) */
export const STATUS_STYLE: Record<Status, { dot: string; pill: string }> = {
  backlog: { dot: 'bg-tm-edge', pill: 'bg-tm-bg text-tm-sub ring-1 ring-inset ring-tm-line' },
  todo: { dot: 'bg-tm-blue', pill: 'bg-tm-tint text-tm-deep' },
  doing: { dot: 'bg-tm-warn', pill: 'bg-tm-warn-tint text-tm-warn-deep' },
  review: { dot: 'bg-tm-violet', pill: 'bg-tm-violet-tint text-tm-violet-deep' },
  done: { dot: 'bg-tm-ok', pill: 'bg-tm-ok-tint text-tm-ok-deep' },
};

/**
 * 사람 · 라벨 색의 값 - 고른 색은 런타임에 정해져 class 대신 style 로 칠한다.
 * solid: 타임라인 막대(흰 글자 5.4:1 이상) · 캘린더 항목의 왼쪽 띠 · 아바타 글자,
 * tint: 캘린더 항목 · 아바타의 바탕(본문 글자 12:1, 빨간 지연 글자 5.6:1, solid 글자 4.5:1 이상)
 * bg · fg: 화면에 칠할 때 쓰는 tint · solid - 다크 모드에서 어두운 바탕 · 밝은 글자로 바뀐다(globals.css --tm-pt-* · --tm-pf-*)
 */
export const PAINT: Record<TaskColor, { solid: string; tint: string; bg: string; fg: string }> = {
  blue: { solid: '#2644cb', tint: '#dfe6ff', bg: 'var(--tm-pt-blue)', fg: 'var(--tm-pf-blue)' },
  violet: { solid: '#6a4c93', tint: '#e8dff5', bg: 'var(--tm-pt-violet)', fg: 'var(--tm-pf-violet)' },
  teal: { solid: '#0f766e', tint: '#d8f0ec', bg: 'var(--tm-pt-teal)', fg: 'var(--tm-pf-teal)' },
  pink: { solid: '#b8255f', tint: '#fadde9', bg: 'var(--tm-pt-pink)', fg: 'var(--tm-pf-pink)' },
  sky: { solid: '#0369a1', tint: '#d5edfa', bg: 'var(--tm-pt-sky)', fg: 'var(--tm-pf-sky)' },
  plum: { solid: '#9d1f9a', tint: '#f5dcf2', bg: 'var(--tm-pt-plum)', fg: 'var(--tm-pf-plum)' },
  brown: { solid: '#8a4a26', tint: '#f1e2d7', bg: 'var(--tm-pt-brown)', fg: 'var(--tm-pf-brown)' },
  gray: { solid: '#5b6676', tint: '#e3e8ee', bg: 'var(--tm-pt-gray)', fg: 'var(--tm-pf-gray)' },
};

/* ── 버튼 · 입력 칸 ───────────────────────────────────
   세종 관리자 값 그대로 - 큰 버튼 46px · 12px 모서리, 작은 버튼 38px · 10px.
   테두리는 tm-edge(흰 바탕 3.4:1), 마우스를 올리면 파란 테두리에 옅은 파랑 바탕.
   손가락으로 쓰는 기기에서는 누르는 칸을 44px 로 키운다. */

export const tmBtn =
  'tm-soft inline-flex h-[46px] items-center justify-center gap-2 whitespace-nowrap rounded-tm-btn border border-tm-edge bg-tm-card px-5 ' +
  'text-[15px] font-bold text-tm-ink transition-colors duration-150 ' +
  'enabled:hover:border-tm-blue enabled:hover:bg-tm-tint disabled:cursor-default disabled:opacity-50';

export const tmBtnPrimary =
  'tm-press inline-flex h-[46px] items-center justify-center gap-2 whitespace-nowrap rounded-tm-btn border border-tm-blue bg-tm-blue px-5 ' +
  'text-[15px] font-bold text-white transition-colors duration-150 ' +
  'enabled:hover:border-tm-blue-hover enabled:hover:bg-tm-blue-hover disabled:cursor-default disabled:opacity-50';

export const tmBtnDanger =
  'tm-press inline-flex h-[46px] items-center justify-center gap-2 whitespace-nowrap rounded-tm-btn border border-tm-red bg-tm-red px-5 ' +
  'text-[15px] font-bold text-white transition-colors duration-150 ' +
  'enabled:hover:border-tm-red-deep enabled:hover:bg-tm-red-deep disabled:cursor-default disabled:opacity-50';

/** 작은 버튼 - 창 안의 보조 동작, 예시 지우기 같은 것 */
export const tmGhostBtn =
  'tm-soft inline-flex h-[38px] items-center justify-center gap-1.5 whitespace-nowrap rounded-tm-sm border border-tm-edge bg-tm-card px-3.5 ' +
  'text-[13.5px] font-semibold text-tm-ink transition-colors duration-150 ' +
  'enabled:hover:border-tm-blue enabled:hover:bg-tm-tint disabled:cursor-default disabled:opacity-50 [@media(pointer:coarse)]:h-11';

export const tmGhostDanger =
  'inline-flex h-[38px] items-center justify-center gap-1.5 whitespace-nowrap rounded-tm-sm border border-tm-red-line bg-tm-card px-3.5 ' +
  'text-[13.5px] font-semibold text-tm-red-deep transition-colors duration-150 ' +
  'enabled:hover:border-tm-red-deep enabled:hover:bg-tm-red-tint disabled:cursor-default disabled:opacity-50 [@media(pointer:coarse)]:h-11 ' +
  'max-[900px]:border-transparent max-[900px]:bg-tm-red-tint';

/** 옅은 파랑 버튼 - 마우스를 올리면 파랗게 채운다. data-on 이 붙으면 처음부터 채운다(편집 중) */
export const tmEditBtn =
  'inline-flex h-[38px] flex-none items-center justify-center gap-1.5 whitespace-nowrap rounded-tm-sm bg-tm-tint px-[18px] ' +
  'text-[14px] font-bold text-tm-deep transition-colors duration-150 hover:bg-tm-blue hover:text-white ' +
  'data-[on]:bg-tm-blue data-[on]:text-white data-[on]:hover:bg-tm-blue-hover [@media(pointer:coarse)]:h-11';

export const tmIconBtn =
  'tm-soft grid h-[38px] w-[38px] flex-none place-items-center rounded-tm-sm border border-tm-edge bg-tm-card p-0 text-tm-ink ' +
  'transition-colors duration-150 enabled:hover:border-tm-blue enabled:hover:bg-tm-tint disabled:cursor-default disabled:opacity-30 ' +
  '[@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11';

/** 칸 머리에 붙는 작은 아이콘 버튼(테두리 없음) */
export const tmIconBtnSm =
  'grid h-8 w-8 flex-none place-items-center rounded-lg text-tm-sub transition-colors duration-150 ' +
  'hover:bg-tm-tint hover:text-tm-blue [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11';

/** 둘 이상 중 하나를 고르는 알약 - aria-pressed 인 것을 파랗게 채운다 */
export const tmTab =
  'tm-soft inline-flex h-[42px] flex-none items-center gap-1.5 whitespace-nowrap rounded-full border border-tm-edge bg-tm-card px-4 ' +
  'text-[14.5px] font-bold text-tm-ink transition-colors duration-150 hover:border-tm-blue hover:bg-tm-tint ' +
  'aria-pressed:border-tm-blue aria-pressed:bg-tm-blue aria-pressed:text-white [@media(pointer:coarse)]:h-11';

/** 조용한 글자 버튼 - 필터 초기화 같은 것 */
export const tmTextBtn =
  'inline-flex min-h-[38px] items-center px-1 text-[14px] font-bold text-tm-blue underline underline-offset-[3px] ' +
  'transition-colors duration-150 hover:text-tm-deep';

/** 도구 줄 - 휴대폰에서 줄이 여러 겹 쌓이면 본문이 밀려난다. 한 줄로 두고 옆으로 민다(좌우 여백까지 흘려 잘린 것이 보이게) */
export const tmSwipe =
  'max-[720px]:no-scrollbar max-[720px]:relative max-[720px]:-mx-4 max-[720px]:flex-nowrap max-[720px]:overflow-x-auto max-[720px]:overscroll-x-contain max-[720px]:px-4 ' +
  'max-[720px]:-my-1 max-[720px]:py-1 max-[720px]:[&>*]:flex-none';

/** 카드 안의 도구 줄 - 넓은 화면에서는 없는 것처럼(contents), 휴대폰에서는 옆으로 미는 한 줄. 카드 안쪽 여백이 12px 인 곳에 쓴다 */
export const tmSwipeRow =
  'contents max-[720px]:no-scrollbar max-[720px]:relative max-[720px]:flex max-[720px]:-mx-3 max-[720px]:-my-1 max-[720px]:basis-[calc(100%+24px)] max-[720px]:items-center ' +
  'max-[720px]:gap-2 max-[720px]:overflow-x-auto max-[720px]:overscroll-x-contain max-[720px]:px-3 max-[720px]:py-1 max-[720px]:[&>*]:flex-none';

/** 숫자 알약 - 칸 머리의 개수 */
export const tmCount =
  'inline-grid h-[22px] min-w-[26px] place-items-center rounded-full bg-tm-tint px-2 text-[12.5px] font-bold tabular-nums text-tm-deep';

/** 입력 칸 바탕 - 너비 · 높이 · 글자 크기는 쓰는 곳에서 정한다 */
export const tmFieldBase =
  'tm-field rounded-tm-sm border border-tm-edge bg-tm-card text-tm-ink transition-[border-color,box-shadow] duration-150 ' +
  'placeholder:text-tm-sub placeholder:opacity-100 focus:border-tm-blue focus:shadow-[0_0_0_3px_rgba(38,68,203,0.2)] ' +
  'aria-[invalid=true]:border-tm-red';
export const tmInput = `${tmFieldBase} h-12 w-full px-3.5 text-[16px]`;
export const tmTextarea = `${tmFieldBase} block min-h-[46px] w-full resize-y px-3.5 py-[11px] text-[16px] leading-[1.6]`;
/** 고르기 칸 - 너비는 쓰는 곳에서(걸러 보기는 내용만큼, 수정 칸은 w-full) */
export const tmSelect = `${tmFieldBase} h-12 cursor-pointer pl-3.5 pr-2 text-[16px]`;

/** 입력 칸 이름 */
export const tmLabel = 'mb-[7px] block text-[14px] font-bold text-tm-ink';

/** 흰 카드 */
export const tmCard = 'rounded-tm border border-tm-line bg-tm-card shadow-tm';

/** 안내 띠 - 왼쪽에 파란 굵은 선. 좁은 화면에서는 글과 버튼을 한 줄에 두도록 줄인다 */
export const tmCallout =
  'flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-tm-sm border border-l-4 border-tm-line border-l-tm-blue bg-tm-card ' +
  'px-[18px] py-3.5 text-[15px] leading-[1.7] text-tm-ink max-[720px]:px-4 max-[720px]:py-3 max-[720px]:text-[14px] max-[720px]:leading-[1.6]';

/* ── 아이콘(선 굵기 1.8 통일 - 세종 관리자와 같은 그림) ───── */
const svg = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export function IconPlus({ size = 18 }: { size?: number }) {
  return <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden {...svg}><path d="M10 4v12M4 10h12" /></svg>;
}
export function IconClose({ size = 18 }: { size?: number }) {
  return <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden {...svg}><path d="M5 5l10 10M15 5L5 15" /></svg>;
}
export function IconArrow({ dir, size = 16 }: { dir: 'left' | 'right' | 'up' | 'down'; size?: number }) {
  const rot = { left: 0, up: 90, right: 180, down: 270 }[dir];
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden style={{ transform: `rotate(${rot}deg)` }} {...svg}>
      <path d="M12.5 4.5L7 10l5.5 5.5" />
    </svg>
  );
}
export function IconSearch({ size = 18 }: { size?: number }) {
  return <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden {...svg}><circle cx="9" cy="9" r="5.5" /><path d="M13.2 13.2L17 17" /></svg>;
}
export function IconChevron({ size = 16 }: { size?: number }) {
  return <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden {...svg}><path d="M5.5 8l4.5 4.5L14.5 8" /></svg>;
}
/** 하위 업무 - 줄기에서 두 갈래 */
export function IconSubtasks({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden className="flex-none" {...svg}>
      <path d="M5 3.5v11h4M5 8.5h4" />
      <rect x="10.5" y="6.5" width="6" height="4" rx="1.2" />
      <rect x="10.5" y="12.5" width="6" height="4" rx="1.2" />
    </svg>
  );
}
/* 업무 층 아이콘 - 에픽(보라 · 번개) · 태스크(파랑 · 체크) · 서브태스크(청록 · 이어진 두 칸) */
const LEVEL_STYLE = ['bg-tm-violet', 'bg-tm-blue', 'bg-tm-teal'] as const;
export function LevelIcon({ level, size = 16, className = '' }: { level: TaskLevel; size?: number; className?: string }) {
  const inner = Math.round(size * 0.78);
  return (
    <span role="img" aria-label={DEPTH_LABEL[level]} title={DEPTH_LABEL[level]}
      className={`inline-grid flex-none place-items-center rounded-[4px] text-white ${LEVEL_STYLE[level]} ${className}`}
      style={{ width: size, height: size }}>
      <svg viewBox="0 0 16 16" width={inner} height={inner} aria-hidden fill="none" stroke="currentColor"
        strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        {level === 0 && <path d="M9.3 1.8L4 9h3.6l-1 5.2L12 7H8.4z" fill="currentColor" strokeWidth={1} />}
        {level === 1 && <path d="M3.8 8.4l2.7 2.7L12.3 5" />}
        {level === 2 && (
          <>
            <rect x="2.6" y="2.6" width="5.6" height="5.6" rx="1.2" strokeWidth={1.7} />
            <rect x="7.8" y="7.8" width="5.6" height="5.6" rx="1.2" strokeWidth={1.7} fill="currentColor" />
          </>
        )}
      </svg>
    </span>
  );
}

/** 아직 안 본 변경 - 빨간 점(읽음 표시, reads.ts). 줄이 좁은 위키 트리에 쓴다 */
export function NewDot({ title = '아직 안 본 변경', className = '' }: { title?: string; className?: string }) {
  return <span role="img" aria-label="새 소식" title={title} className={`inline-block h-2 w-2 flex-none rounded-full bg-tm-red-deep ${className}`} />;
}

/**
 * 아직 안 본 새것 - 네이버 블로그처럼 빨간 N(읽음 표시, reads.ts). 작업 카드 · 목록 줄 · 블로그 글 제목 곁에 쓴다.
 * 작업 카드의 우선순위 점(긴급 = 빨강)과 헷갈리지 않게 점이 아니라 글자로
 */
export function NewMark({ label = '새 소식', title = '아직 안 본 변경', className = '' }: { label?: string; title?: string; className?: string }) {
  return (
    <span role="img" aria-label={label} title={title}
      className={`inline-grid h-[18px] min-w-[18px] flex-none place-items-center rounded-full bg-tm-red-deep px-1 text-[12px] font-extrabold leading-none text-white ${className}`}>
      N
    </span>
  );
}

/** 번호 곁 표시 - 나만 보기 자물쇠 · 참고자료 수. 없으면 그리지 않는다 */
export function TaskMarks({ task }: { task: Task }) {
  const n = task.refs?.length ?? 0;
  if (!task.private && !n) return null;
  return (
    <span className="inline-flex flex-none items-center gap-1.5 text-tm-sub">
      {task.private && (
        <span title="나만 보기 - 나에게만 보입니다" className="inline-flex">
          <IconLock size={13} /><span className="sr-only">나만 보기</span>
        </span>
      )}
      {n > 0 && (
        <span title={`참고자료 ${n}개`} className="inline-flex items-center gap-0.5 text-[12.5px] font-bold tabular-nums">
          <svg viewBox="0 0 20 20" width={13} height={13} aria-hidden className="flex-none" {...svg}>
            <path d="M14.5 9.5l-5.3 5.3a3.2 3.2 0 0 1-4.5-4.5l6-6a2.1 2.1 0 0 1 3 3l-6 6a1 1 0 0 1-1.5-1.5l5.3-5.3" />
          </svg>
          <span className="sr-only">참고자료</span>{n}
        </span>
      )}
    </span>
  );
}

/** 나만 보기 - 자물쇠 */
export function IconLock({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden className="flex-none" {...svg}>
      <rect x="4.5" y="9" width="11" height="8" rx="1.8" /><path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </svg>
  );
}
export function IconCheck({ size = 16 }: { size?: number }) {
  return <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden {...svg}><path d="M4.5 10.5l3.5 3.5 7.5-8" /></svg>;
}
function IconCalendar() {
  return (
    <svg viewBox="0 0 20 20" width="13" height="13" aria-hidden {...svg} strokeWidth={1.9}>
      <rect x="3" y="4.5" width="14" height="12.5" rx="2" /><path d="M3 8.5h14M7 2.5v3.5M13 2.5v3.5" />
    </svg>
  );
}

/**
 * 화면 크기 조건(@media)이 맞는지 - 창 크기를 바꾸거나 기기를 돌리면 다시 그린다.
 * 서버에서 그릴 때와 첫 그림은 false(넓은 화면 기준)다.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((on: () => void) => {
    const mq = window.matchMedia(query);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

/** 메뉴 아이콘 */
export type NavIcon = 'today' | 'star' | 'board' | 'mine' | 'drive' | 'build' | 'wiki' | 'meeting' | 'schedule' | 'memo' | 'home' | 'menu' | 'phone' | 'monitor' | 'sidebar' | 'filter' | 'mindmap' | 'daily' | 'weekly' | 'org' | 'key' | 'settings' | 'blog' | 'news' | 'sun' | 'moon';
export function IconNav({ name, size = 20 }: { name: NavIcon; size?: number }) {
  const paths: Record<NavIcon, React.ReactNode> = {
    /* 오늘 - 달력에 오늘 한 칸 */
    today: (
      <>
        <rect x="3" y="4.5" width="14" height="12.5" rx="2" />
        <path d="M3 8.5h14M7 2.5v3.5M13 2.5v3.5" />
        <circle cx="10" cy="12.7" r="1.7" fill="currentColor" stroke="none" />
      </>
    ),
    /* 모든 작업 - 보드의 칸 */
    board: (
      <>
        <rect x="3" y="3.5" width="6" height="13" rx="1.2" />
        <rect x="11" y="3.5" width="6" height="8.5" rx="1.2" />
      </>
    ),
    /* 내 작업 - 사람 */
    mine: (
      <>
        <circle cx="10" cy="7" r="3.2" />
        <path d="M4 16.5c.8-3 3.2-4.6 6-4.6s5.2 1.6 6 4.6" />
      </>
    ),
    /* 구글 드라이브 - 폴더 하나에서 두 갈래로 뻗는 트리 */
    drive: (
      <>
        <rect x="2.5" y="3" width="7" height="4.6" rx="1.2" />
        <rect x="11" y="8.4" width="6.5" height="3.8" rx="1" />
        <rect x="11" y="13.8" width="6.5" height="3.8" rx="1" />
        <path d="M5.5 7.6v8.1H11M5.5 10.3H11" />
      </>
    ),
    /* 빌드 파일 - 상자에 담긴 꾸러미 */
    build: (
      <>
        <path d="M10 2.5 17 6v8l-7 3.5L3 14V6Z" />
        <path d="M3 6l7 3.5L17 6M10 9.5v8" />
      </>
    ),
    /* 팀 위키 - 문서 */
    wiki: (
      <>
        <path d="M5.5 3h6l3.5 3.5V17h-9.5z" />
        <path d="M11.5 3v3.5H15M7.8 10h4.4M7.8 13h4.4" />
      </>
    ),
    /* 회의록 - 말풍선에 적은 줄 */
    meeting: (
      <>
        <path d="M3.5 4h13a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9.5L6 17v-3H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
        <path d="M6.5 7.8h7M6.5 10.4h4.5" />
      </>
    ),
    /* 내 메모 - 귀퉁이를 접은 쪽지 */
    memo: (
      <>
        <path d="M4 4.5h12V12l-4.5 4.5H4z" />
        <path d="M16 12h-4.5v4.5M7 8h6M7 11h3" />
      </>
    ),
    /* 일간보고 - 달력 한 칸에 체크 */
    daily: (
      <>
        <rect x="3" y="4.5" width="14" height="12.5" rx="2" />
        <path d="M3 8.5h14M7 2.5v3.5M13 2.5v3.5M7.4 12.6l1.9 1.9 3.5-3.7" />
      </>
    ),
    /* 주간보고 - 달력에 줄 글 */
    weekly: (
      <>
        <rect x="3" y="4.5" width="14" height="12.5" rx="2" />
        <path d="M3 8.5h14M7 2.5v3.5M13 2.5v3.5M6.5 11.8h7M6.5 14.4h4.5" />
      </>
    ),
    /* 즐겨찾기 - 별 */
    star: <path d="M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7z" />,
    /* 조직도 - 위 칸 하나에서 아래 두 칸으로 갈라지는 표 */
    org: (
      <>
        <rect x="7" y="2.5" width="6" height="4.5" rx="1.2" />
        <rect x="2.5" y="13" width="6" height="4.5" rx="1.2" />
        <rect x="11.5" y="13" width="6" height="4.5" rx="1.2" />
        <path d="M10 7v3M5.5 13v-3h9v3" />
      </>
    ),
    /* 팀 일정 - 달력 */
    schedule: (
      <>
        <rect x="3" y="4.5" width="14" height="12" rx="1.8" />
        <path d="M3 8.5h14M7 3v3M13 3v3M7 12h2M11.5 12h2" />
      </>
    ),
    /* 공용계정 - 열쇠 */
    key: (
      <>
        <circle cx="6.5" cy="13.5" r="3.5" />
        <path d="M9 11l7.5-7.5M13.5 6.5l2 2M11.5 8.5l1.5 1.5" />
      </>
    ),
    /* 설정 - 가로줄 셋에 손잡이 */
    settings: (
      <>
        <path d="M3 5.5h7.5M14.5 5.5H17M3 10h2.5M9.5 10H17M3 14.5h7.5M14.5 14.5H17" />
        <circle cx="12.5" cy="5.5" r="1.9" />
        <circle cx="7.5" cy="10" r="1.9" />
        <circle cx="12.5" cy="14.5" r="1.9" />
      </>
    ),
    /* 블로그 - 펜과 줄 */
    blog: (
      <>
        <path d="M3.5 16.5h6" />
        <path d="M12.8 3.7a1.6 1.6 0 0 1 2.3 0l1.2 1.2a1.6 1.6 0 0 1 0 2.3L9 14.5l-3.6.9.9-3.6z" />
      </>
    ),
    /* AI 소식 - 신문(왼쪽 사진 칸과 기사 줄) */
    news: (
      <>
        <rect x="2.5" y="3.5" width="15" height="13" rx="1.8" />
        <rect x="5.5" y="6.5" width="4" height="4" rx=".6" />
        <path d="M12 7h3M12 10h3M5.5 13.5h9.5" />
      </>
    ),
    home: <path d="M3.5 9.5L10 4l6.5 5.5V16a.5.5 0 01-.5.5h-3.5v-4.5h-5v4.5H4a.5.5 0 01-.5-.5z" />,
    menu: <path d="M4 6h12M4 10h12M4 14h12" />,
    /* 갤럭시 위젯 앱 - 휴대폰 */
    phone: (
      <>
        <rect x="5.5" y="2.5" width="9" height="15" rx="1.8" />
        <path d="M8.5 14.5h3" />
      </>
    ),
    /* Windows 위젯 - 모니터 */
    monitor: (
      <>
        <rect x="2.5" y="3.5" width="15" height="10.5" rx="1.8" />
        <path d="M7.5 17h5M10 14v3" />
      </>
    ),
    /* 메뉴 접기 · 펼치기 - 왼쪽 칸이 있는 창 */
    sidebar: (
      <>
        <rect x="3" y="4" width="14" height="12" rx="2" />
        <path d="M8 4v12" />
      </>
    ),
    /* 걸러 보기 - 깔때기 */
    filter: <path d="M3.5 5h13l-5 6v4.5l-3 1.5v-6z" />,
    /* 마인드맵 - 가운데 노드에서 세 가지 */
    mindmap: (
      <>
        <circle cx="10" cy="10" r="2.6" />
        <circle cx="4" cy="4.8" r="1.8" />
        <circle cx="16" cy="4.8" r="1.8" />
        <circle cx="16" cy="15.2" r="1.8" />
        <path d="M8 8.3L5.4 6M12 8.3l2.6-2.3M12 11.7l2.6 2.3" />
      </>
    ),
    /* 화면 모드 - 해 · 달 · 모니터(시스템은 monitor) */
    sun: (
      <>
        <circle cx="10" cy="10" r="3.4" />
        <path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7l1.3 1.3M14 14l1.3 1.3M4.7 15.3L6 14M14 6l1.3-1.3" />
      </>
    ),
    moon: <path d="M15.8 12.6A6.5 6.5 0 0 1 7.4 4.2a6.5 6.5 0 1 0 8.4 8.4z" />,
  };
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden className="flex-none" {...svg}>
      {paths[name]}
    </svg>
  );
}

/* ── 화면 모드(밝게 · 어둡게 · 시스템) ───────────────── */

const THEMES: { id: TmTheme; label: string; icon: NavIcon }[] = [
  { id: 'light', label: '밝게', icon: 'sun' },
  { id: 'dark', label: '어둡게', icon: 'moon' },
  { id: 'system', label: '시스템', icon: 'monitor' },
];

/** 세 칸 고르기 - 메뉴 아래쪽 · 휴대폰 사람 메뉴 */
export function ThemeSwitch() {
  const pref = useTmTheme();
  return (
    <div role="radiogroup" aria-label="화면 모드" className="grid grid-cols-3 gap-0.5 rounded-tm-sm bg-tm-bg p-[3px]">
      {THEMES.map((t) => (
        <button key={t.id} type="button" role="radio" aria-checked={pref === t.id} onClick={() => setTmTheme(t.id)}
          className="flex h-9 items-center justify-center gap-1.5 rounded-[8px] text-[13px] font-semibold text-tm-sub transition-colors duration-150
                     hover:text-tm-ink aria-checked:bg-tm-card aria-checked:text-tm-ink aria-checked:shadow-tm [@media(pointer:coarse)]:h-10">
          <IconNav name={t.icon} size={16} />
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** 접은 메뉴의 단추 하나 - 누를 때마다 밝게 → 어둡게 → 시스템 */
export function ThemeCycle({ className }: { className: string }) {
  const pref = useTmTheme();
  const i = THEMES.findIndex((t) => t.id === pref);
  const cur = THEMES[i];
  const next = THEMES[(i + 1) % THEMES.length];
  return (
    <button type="button" onClick={() => setTmTheme(next.id)} className={className}
      title={`화면 모드: ${cur.label} (누르면 ${next.label})`} aria-label={`화면 모드 ${cur.label}, 누르면 ${next.label}`}>
      <IconNav name={cur.icon} />
      <span aria-hidden>{cur.label}</span>
    </button>
  );
}

/* ── 작은 조각 ─────────────────────────────────────── */

export function Avatar({ id, size = 24 }: { id: string | null; size?: number }) {
  const m = useMember(id);
  if (!m) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-tm-edge text-tm-sub"
        style={{ width: size, height: size, fontSize: size * 0.42 }}
        title="미배정"
      >
        ·
      </span>
    );
  }
  return <MemberAvatar id={m.id} initial={m.initial} photo={m.avatar} title={`${m.name} · ${m.role}`} size={size} />;
}

/** 책임자 · 담당자 아바타 줄 - 책임자가 맨 앞, 넘치면 +n. 아무도 없으면 빈 동그라미 */
export function People({ task, size = 24, max = 3 }: { task: Pick<Task, 'assignee' | 'assignees'>; size?: number; max?: number }) {
  const ids = peopleOf(task);
  if (!ids.length) return <Avatar id={null} size={size} />;
  const more = ids.length - max;
  return (
    <span className="inline-flex flex-none items-center">
      {ids.slice(0, max).map((id, i) => (
        <span key={id} className={`inline-flex rounded-full ring-2 ring-tm-card ${i ? '-ml-1.5' : ''}`}>
          <Avatar id={id} size={size} />
        </span>
      ))}
      {more > 0 && (
        <span title={`그 밖의 담당자 ${more}명`}
          className="-ml-1.5 inline-grid flex-none place-items-center rounded-full bg-tm-bg text-[11px] font-bold tabular-nums text-tm-sub ring-2 ring-tm-card"
          style={{ width: size, height: size }}>
          +{more}
        </span>
      )}
    </span>
  );
}

/**
 * 아바타는 그 사람의 색(colorStore - 고른 색, 없으면 자동 색)으로 칠한다.
 * 사진이 있으면 이니셜 위에 덮는다 - 받는 동안 · 못 받으면 이니셜이 보인다.
 * 사진은 Supabase 공개 주소를 그대로 쓴다(next/image 를 거치지 않아 Vercel 이미지 최적화 요금이 없다)
 */
export function MemberAvatar({ id, initial, photo, title, size }: {
  id: string; initial: string; photo?: string; title?: string; size: number;
}) {
  const p = PAINT[usePainter().member(id)];
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-bold tracking-[-0.02em]"
      style={{ width: size, height: size, fontSize: Math.max(size >= 22 ? 11 : 9, size * 0.4), backgroundColor: p.bg, color: p.fg }}
      title={title}
    >
      {initial}
      {photo && broken !== photo && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} alt="" width={size} height={size} decoding="async" draggable={false}
          className="absolute inset-0 h-full w-full object-cover" onError={() => setBroken(photo)} />
      )}
    </span>
  );
}

/** 알약 - 영역 표시 등. 색은 className 으로 */
export function Chip({ className = '', children }: { className?: string; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-[3px] text-[12.5px] font-bold leading-[1.35] ${className}`}>
      {children}
    </span>
  );
}

/** 영역 알약 - short 면 보드 카드에 쓰는 짧은 이름 */
export function DomainChip({ id, short = false }: { id: DomainKey; short?: boolean }) {
  const d = useDomain(id);
  return <Chip className={DOMAIN_STYLE[d.color]}>{short ? d.short || d.label : d.label}</Chip>;
}

/** 캘린더 · 타임라인의 색 기준 - 작업 바탕을 사람 · 라벨 · 영역 중 무엇의 색으로 칠할지. onEdit 이 있으면 '색 바꾸기' */
export function ColorByPicker({ id, value, onChange, onEdit }: {
  id: string;
  value: ColorBy;
  onChange(v: ColorBy): void;
  onEdit?(): void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <label className="sr-only" htmlFor={id}>색 기준</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as ColorBy)} className={tmSelect}>
        {COLOR_BYS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
      </select>
      {onEdit && value !== 'domain' && (
        <button type="button" onClick={onEdit} className={tmGhostBtn}>색 바꾸기</button>
      )}
    </div>
  );
}

/** 색 견본 - 범례 · 색 고르기 창 */
export function Swatch({ color, size = 10 }: { color: TaskColor; size?: number }) {
  return <span aria-hidden className="shrink-0 rounded-[3px]" style={{ width: size, height: size, backgroundColor: PAINT[color].solid }} />;
}

export function PriorityDot({ p }: { p: Priority }) {
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${PRIORITY_STYLE[p].dot}`} />;
}

/** 상태 알약 */
export function StatusPill({ s }: { s: Status }) {
  return (
    <span className={`inline-flex h-[30px] min-w-[72px] items-center justify-center whitespace-nowrap rounded-full px-3 text-[13px] font-bold ${STATUS_STYLE[s].pill}`}>
      {statusLabel(s)}
    </span>
  );
}

/** 마감일 - 지났으면 빨강, 사흘 안이면 호박색. 마감 시각이 있으면 '오늘 14:00' 처럼 붙이고, 오늘 그 시각이 지나면 빨강 */
export function DueBadge({ due, time, done }: { due: string | null; time?: string | null; done: boolean }) {
  if (!due) return null;
  const now = new Date();
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const d = new Date(`${due}T00:00:00`);
  const days = Math.round((d.getTime() - today.getTime()) / 86400000);
  const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const late = days < 0 || (days === 0 && !!time && time < hm);

  const text =
    (days === 0 ? '오늘' : days === 1 ? '내일' : days < 0 ? `${-days}일 지남` : `${days}일 남음`) + (time && days >= 0 ? ` ${time}` : '');
  const tone = done
    ? 'font-semibold text-tm-sub'
    : late
      ? 'font-bold text-tm-red-deep'
      : days <= 3
        ? 'font-bold text-tm-warn'
        : 'font-semibold text-tm-sub';

  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap text-[13px] tabular-nums ${tone}`}>
      <IconCalendar />
      {text}
    </span>
  );
}

/* ── 휴대폰 짜임(720px 이하) ─────────────────────────────
   제목 줄 · 알약 줄 · 찾기 줄이 겹겹이 쌓여 내용이 밀려나던 것을, 앱처럼 자리를 나눴다(2026-12-23 사용자 요청).
   - 위 띠: 화면 제목(또는 뒤로 가기) + 아이콘 동작 + 사람 메뉴. 찾기를 누르면 띠가 찾기 칸으로 바뀐다
   - 띠 바로 아래: 보기 탭 한 줄(밑줄)
   - 아래 메뉴 위: 그 화면의 주 동작 하나(떠 있는 단추)
   화면(PageHead · PhoneHead)이 껍데기(TaskManagerClient)의 빈자리에 끼워 넣는다 */
export const usePhone = () => useMediaQuery('(max-width: 720px)');

type PhoneSlots = Record<'title' | 'search' | 'tools' | 'tabs' | 'fab', HTMLElement | null>;
export const PhoneSlotsContext = createContext<PhoneSlots | null>(null);

type PhoneTabItem = { id: string; label: string; badge?: number };
export type PhoneHeadProps = {
  title?: string;
  /** 뒤로 가기 - 있으면 제목 왼쪽에 화살표를 두고 사람 메뉴 자리를 비운다 */
  back?: { label: string; go(): void };
  /** 제목 자리에 글자 대신 그릴 것(위키의 문서 고르기) */
  heading?: React.ReactNode;
  search?: { value: string; onChange(v: string): void; placeholder: string; /** 주면 글자마다가 아니라 확인을 눌렀을 때 찾는다 */ onSubmit?(v: string): void };
  tools?: React.ReactNode;
  tabs?: { label: string; value: string | null; items: readonly PhoneTabItem[]; onPick(id: string): void };
  primary?: { label: string; onClick(): void };
};

/** 위 띠의 아이콘 단추 */
export function BarButton({ label, onClick, badge = 0, pressed, disabled, children }: {
  label: string; onClick(): void; badge?: number; pressed?: boolean; disabled?: boolean; children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={pressed} aria-label={badge > 0 ? `${label} ${badge}` : label}
      className="tm-press relative grid h-11 w-11 flex-none place-items-center rounded-full text-tm-ink active:bg-[var(--tm-fill)] aria-pressed:text-tm-blue disabled:opacity-40">
      {children}
      {badge > 0 && (
        <span aria-hidden className="absolute right-0.5 top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-tm-blue px-1 text-[11px] font-bold tabular-nums text-white">
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </button>
  );
}

export type SheetItem = { label: string; onSelect(): void; danger?: boolean; disabled?: boolean; checked?: boolean; note?: string; sep?: boolean };

/** ⋯ - 누르면 아래에서 올라오는 할 일 목록. 자주 쓰지 않는 동작을 화면에서 치운다 */
export function MoreMenu({ label, items, className }: { label: string; items: SheetItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label={label} aria-haspopup="dialog" onClick={() => setOpen(true)}
        className={className ?? 'tm-press order-last grid h-11 w-11 flex-none place-items-center rounded-full text-tm-ink active:bg-[var(--tm-fill)]'}>
        <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden fill="currentColor">
          <circle cx="4.5" cy="10" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle cx="15.5" cy="10" r="1.6" />
        </svg>
      </button>
      {open && createPortal(
        <Modal title={label} size="sm" onClose={() => setOpen(false)}>
          <ul className="-mx-2 flex flex-col">
            {items.map((it) => (
              <li key={it.label} className={it.sep ? 'mt-1.5 border-t border-tm-line pt-1.5' : ''}>
                <button type="button" disabled={it.disabled} aria-pressed={it.checked}
                  onClick={() => { setOpen(false); it.onSelect(); }}
                  className={`tm-press flex min-h-[52px] w-full items-center gap-3 rounded-tm-sm px-2 text-left text-[16px] font-semibold active:bg-tm-bg disabled:opacity-40 ${
                    it.danger ? 'text-tm-red-deep' : 'text-tm-ink'}`}>
                  <span className="min-w-0 flex-1">{it.label}</span>
                  {it.note && <span className="flex-none text-[13px] text-tm-sub">{it.note}</span>}
                  {it.checked && <span className="flex-none text-tm-blue"><IconCheck size={18} /></span>}
                </button>
              </li>
            ))}
          </ul>
        </Modal>, document.body)}
    </>
  );
}

function PhoneTabs({ label, value, items, onPick }: NonNullable<PhoneHeadProps['tabs']>) {
  const row = useRef<HTMLDivElement>(null);
  /* 고른 탭이 화면 밖에 있으면 줄을 밀어 보이게 */
  useEffect(() => {
    const el = row.current;
    const on = el?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (el && on) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
  }, [value]);
  return (
    <div ref={row} role="group" aria-label={label}
      className="no-scrollbar relative flex h-[46px] overflow-x-auto overscroll-x-contain border-b border-tm-line px-1.5">
      {items.map((t) => (
        <button key={t.id} type="button" aria-pressed={value === t.id} onClick={() => onPick(t.id)}
          className="relative flex h-full flex-none items-center gap-1 whitespace-nowrap px-2.5 text-[15px] font-semibold text-tm-sub focus-visible:-outline-offset-2
                     after:absolute after:inset-x-2.5 after:bottom-0 after:h-[2.5px] after:rounded-full aria-pressed:font-bold aria-pressed:text-tm-deep aria-pressed:after:bg-tm-deep">
          {t.label}
          {(t.badge ?? 0) > 0 && <span className="text-[13px] font-bold tabular-nums text-tm-red">{t.badge}</span>}
        </button>
      ))}
    </div>
  );
}

function BarSearch({ value, onChange, onSubmit, placeholder, onClose }: NonNullable<PhoneHeadProps['search']> & { onClose(): void }) {
  const [text, setText] = useState(value);
  const shown = onSubmit ? text : value;
  return (
    <form role="search" className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(e) => {
      e.preventDefault();
      onSubmit?.(text.trim());
      (document.activeElement as HTMLElement | null)?.blur();
    }}>
      <div className="relative min-w-0 flex-1">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-tm-sub"><IconSearch /></span>
        <input data-bar-search type="text" inputMode="search" enterKeyHint="search" autoComplete="off" autoFocus={!value}
          value={shown} placeholder={placeholder} aria-label={placeholder}
          onChange={(e) => (onSubmit ? setText : onChange)(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
          className={`${tmFieldBase} h-11 w-full !bg-tm-card pl-11 pr-3 text-[16px]`} />
      </div>
      <button type="button" onClick={onClose} className="tm-press h-11 flex-none rounded-tm-sm px-2.5 text-[15px] font-bold text-tm-ink">취소</button>
    </form>
  );
}

/** 휴대폰의 위 띠 · 보기 탭 · 떠 있는 단추. 한 화면에서 여럿 써도 된다(바깥이 제목, 안쪽이 탭 · 찾기) */
export function PhoneHead({ title, heading, back, search, tools, tabs, primary }: PhoneHeadProps) {
  const isPhone = usePhone();
  const slots = useContext(PhoneSlotsContext);
  const [finding, setFinding] = useState(false);
  if (!isPhone || !slots) return null;
  const searching = !!search && (finding || search.value !== '');
  return (
    <>
      {slots.title && (title !== undefined || heading) && createPortal(
        <>
          {back && (
            <button type="button" data-bar-back onClick={back.go} aria-label={back.label}
              className="tm-press -ml-2.5 grid h-11 w-11 flex-none place-items-center rounded-full text-tm-ink active:bg-[var(--tm-fill)]">
              <IconArrow dir="left" size={22} />
            </button>
          )}
          {heading ?? <h1 className={`min-w-0 truncate font-extrabold tracking-[-0.02em] text-tm-deep ${back ? 'text-[17px]' : 'text-[22px]'}`}>{title}</h1>}
        </>, slots.title)}
      {slots.search && search && searching && createPortal(
        <BarSearch {...search} onClose={() => { setFinding(false); search.onChange(''); }} />, slots.search)}
      {slots.tools && (search || tools) && createPortal(
        <>
          {/* 어느 화면이든 찾기는 맨 앞, ⋯ 는 맨 뒤 */}
          {search && <span className="order-first flex"><BarButton label={search.placeholder} onClick={() => setFinding(true)}><IconSearch size={22} /></BarButton></span>}
          {tools}
        </>, slots.tools)}
      {slots.tabs && tabs && createPortal(<PhoneTabs {...tabs} />, slots.tabs)}
      {slots.fab && primary && createPortal(
        <button type="button" onClick={primary.onClick}
          className="tm-press pointer-events-auto grid h-14 w-14 place-items-center rounded-full bg-tm-blue text-white shadow-[0_6px_20px_rgba(16,32,80,0.28)]">
          <IconPlus size={24} /><span className="sr-only">{primary.label}</span>
        </button>, slots.fab)}
    </>
  );
}

/* ── 쪽 머리 ─────────────────────────────────────────
   큰 제목 + 설명 한 줄 + 저장 상태 알약, 오른쪽에 버튼들. 좁은 화면에서는 설명을 접는다. */
export function PageHead({
  title,
  lead,
  saved,
  phone,
  children,
}: {
  title: string;
  lead?: React.ReactNode;
  /** 휴대폰 짜임 - 위 띠 · 보기 탭 · 떠 있는 단추(PhoneHead). children 은 휴대폰에서 그리지 않으므로 같은 일을 여기에 다시 적는다 */
  phone?: PhoneHeadProps;
  /** 저장 상태 - ok 는 초록 점, busy 는 회색 점(보내는 중), warn 은 빨간 점 */
  saved?: { tone: 'ok' | 'busy' | 'warn'; text: string };
  /** 오른쪽 버튼들 */
  children?: React.ReactNode;
}) {
  const isPhone = usePhone();
  if (isPhone) {
    return (
      <>
        <PhoneHead title={title} {...phone} />
        {/* 저장하지 못했다는 알림은 늘 보인다 */}
        {saved?.tone === 'warn' && (
          <p className="mb-3 flex flex-none items-center gap-2 rounded-tm-sm bg-tm-red-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-tm-red-deep">
            <i className="h-2 w-2 flex-none rounded-full bg-tm-red" aria-hidden />{saved.text}
          </p>
        )}
        {!phone && children && <div className="mb-3 flex flex-none flex-wrap items-center justify-end gap-2">{children}</div>}
      </>
    );
  }
  return (
    /* 좁은 화면: 오른쪽 묶음을 풀어(contents) 버튼은 제목 옆에 붙인다. 보기 알약처럼 긴 줄은
       쓰는 쪽에서 order · basis-full 을 주어 다음 줄을 다 쓰게 한다 - 버튼 밑에 깔리지 않는다 */
    /* 저장 상태 알약은 제목 옆에 둔다(제 줄을 따로 쓰지 않는다). 낮은 화면(노트북 768 · 가로로 든 휴대폰)에서는
       쓰는 법 안내 줄을 접고 여백을 줄여 보기 자리를 넓힌다 */
    <div className="mb-6 flex flex-none flex-wrap items-end justify-between gap-x-7 gap-y-4 max-[720px]:gap-x-2.5 max-[720px]:gap-y-3 max-[720px]:mb-4 max-[720px]:items-center
                    [@media(max-height:820px)]:mb-4 [@media(max-height:820px)]:items-center [@media(max-height:820px)]:gap-y-3
                    [@media(min-width:721px)_and_(max-height:500px)]:mb-3 [@media(min-width:721px)_and_(max-height:500px)]:flex-nowrap">
      <div className="min-w-0 max-w-[68ch] flex-[1_1_360px] max-[720px]:basis-[110px]
                      [@media(min-width:721px)_and_(max-height:500px)]:max-w-[44%] [@media(min-width:721px)_and_(max-height:500px)]:flex-none">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
          <h1 className="text-[28px] font-extrabold leading-[1.25] tracking-[-0.02em] text-tm-deep max-[900px]:text-[26px]
                         [@media(max-height:500px)]:text-[22px]">{title}</h1>
          {saved && (
            <p
              className={`inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-tm-line bg-tm-card px-3 py-[5px] text-[13px] font-semibold text-tm-sub ${
                saved.tone === 'warn' ? '' : 'max-[720px]:hidden [@media(max-height:500px)]:hidden'}`}
            >
              <i className={`h-2 w-2 rounded-full ${
                saved.tone === 'ok' ? 'bg-tm-ok' : saved.tone === 'busy' ? 'bg-tm-edge' : 'bg-tm-red'}`} aria-hidden />
              {saved.text}
            </p>
          )}
        </div>
        {lead && <p className="mt-2 text-[15.5px] leading-[1.7] text-tm-ink max-[720px]:hidden [@media(max-height:820px)]:hidden">{lead}</p>}
      </div>
      {children && <div className="flex min-w-0 max-w-full flex-none items-center gap-2 max-[720px]:contents
                                [@media(min-width:721px)_and_(max-height:500px)]:flex-1 [@media(min-width:721px)_and_(max-height:500px)]:justify-end">{children}</div>}
    </div>
  );
}

/* ── 아래에서 올라오는 칸 ─────────────────────────────
   좁은 화면의 자세히 · 미리보기. 판 안에 가두면(absolute) 도구 줄과 아래 줄에 눌려 몇 줄만 보인다 -
   화면 아래에 붙여 거의 다 쓰고, 뒤를 누르거나 Esc 로 닫는다 */
export function BottomSheet({ label, onClose, children }: { label: string; onClose(): void; children: React.ReactNode }) {
  return (
    <>
      <button type="button" aria-label={`${label} 닫기`} onClick={onClose} className="fixed inset-0 z-40 cursor-default bg-black/35" />
      <aside aria-label={label} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
        className="fixed inset-x-0 bottom-0 z-[41] flex h-[82dvh] animate-tm-rise flex-col overflow-hidden rounded-t-[24px] bg-tm-card
                   pb-[env(safe-area-inset-bottom)] shadow-tm-pop [@media(max-height:500px)]:h-[94dvh]">
        {children}
      </aside>
    </>
  );
}

/* ── 창(Modal) ───────────────────────────────────────── */
const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
/* 여러 창이 겹쳐 뜰 수 있다(새 문서 창 위의 확인 창) - 맨 위 창만 키보드에 반응한다 */
const stack: string[] = [];
let locks = 0;
let bodyOverflow = '';

export function Modal({
  title,
  sub,
  size = 'md',
  busy = false,
  foot,
  onClose,
  children,
}: {
  title: string;
  /** 제목 아래 한 줄 */
  sub?: string;
  /** sm = 확인 창 · 메뉴 / md = 입력 창 / lg = 넓은 창 */
  size?: 'sm' | 'md' | 'lg';
  /** 처리 중 - 닫기를 막는다 */
  busy?: boolean;
  foot?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const downOnOverlay = useRef(false);
  const live = useRef({ onClose, busy });
  useEffect(() => {
    live.current = { onClose, busy };
  });
  /* 열기 전 자리는 처음 그릴 때 잡는다 - effect 때는 안쪽 autoFocus 가 이미 초점을 가져가 있다 */
  const [opener] = useState(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  useEffect(() => {
    stack.push(id);
    if (locks++ === 0) {
      bodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id || e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!live.current.busy) live.current.onClose();
        return;
      }
      if (e.key !== 'Tab' || !box.current) return;
      /* Tab 은 이 창 안에서만 돈다 */
      const stops = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      const cur = document.activeElement;
      if (stops.length === 0) {
        e.preventDefault();
        return;
      }
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (e.shiftKey && (cur === first || cur === box.current || !box.current.contains(cur))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (cur === last || !box.current.contains(cur))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const i = stack.indexOf(id);
      if (i >= 0) stack.splice(i, 1);
      if (--locks === 0) document.body.style.overflow = bodyOverflow;
      /* 닫히면 열기 전에 있던 자리로 초점을 돌려준다 */
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [id, opener]);

  /* 좁은 화면에서 입력 창은 화면을 다 쓰고, 확인 창은 화면 아래에서 올라온다(엄지가 닿는 자리) */
  const width =
    size === 'sm'
      ? 'w-[min(460px,100%)] max-[720px]:mb-[calc(12px+env(safe-area-inset-bottom))] max-[720px]:w-[calc(100%-24px)] max-[720px]:max-h-[calc(100dvh-72px)] max-[720px]:self-end max-[720px]:animate-tm-rise max-[720px]:rounded-[28px]'
      : `${size === 'lg' ? 'w-[min(1000px,100%)]' : 'w-[min(640px,100%)]'} max-[720px]:h-[100dvh] max-[720px]:max-h-none max-[720px]:w-full max-[720px]:rounded-none max-[720px]:pt-[env(safe-area-inset-top)]`;

  return (
    <div
      className="fixed inset-0 z-[100] grid animate-tm-fade place-items-center bg-[rgba(15,26,41,0.6)] p-6 max-[720px]:p-0 [@media(max-height:500px)]:p-2"
      /* 바깥을 눌러 닫기 - 안에서 누른 채 끌다가 바깥에서 뗀 경우(글자 고르기)는 닫지 않는다 */
      onMouseDown={(e) => {
        downOnOverlay.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && downOnOverlay.current && !busy) onClose();
      }}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        className={`flex max-h-[calc(100dvh-48px)] [@media(max-height:500px)]:max-h-[calc(100dvh-16px)] animate-tm-pop flex-col overflow-hidden rounded-tm-lg bg-tm-card text-[15.5px] leading-[1.6] text-tm-ink shadow-tm-pop ${width}`}
      >
        <div className="flex flex-none items-center justify-between gap-4 border-b border-tm-line py-[18px] pl-[26px] pr-5 max-[720px]:border-transparent max-[720px]:pb-1.5 max-[720px]:pl-5 max-[720px]:pr-3 max-[720px]:pt-4 [@media(max-height:500px)]:py-2">
          <div className="min-w-0">
            <h2 className="text-[20px] font-extrabold tracking-[-0.01em] text-tm-deep" id={`${id}-title`}>{title}</h2>
            {sub && <p className="mt-0.5 text-[14px] text-tm-sub">{sub}</p>}
          </div>
          <button type="button" className={tmIconBtn} aria-label="닫기" disabled={busy} onClick={onClose}>
            <IconClose />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-[26px] max-[720px]:px-5 max-[720px]:pb-5 max-[720px]:pt-2.5">{children}</div>
        {foot && (
          <div className={`tm-foot flex flex-none flex-wrap items-center gap-2.5 border-t border-tm-line bg-tm-bg px-[26px] py-4 max-[720px]:border-transparent max-[720px]:bg-tm-card max-[720px]:px-5 max-[720px]:pt-2
                          [@media(max-height:500px)]:py-2 ${size === 'sm' ? 'max-[720px]:pb-5' : 'max-[720px]:pb-[calc(12px+env(safe-area-inset-bottom))]'}`}>
            {foot}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── 확인 창 ─────────────────────────────────────────
   브라우저 기본 확인 창(window.confirm) 대신 화면 안의 창을 쓴다 - 문구와 버튼 이름을
   상황에 맞게 적을 수 있고, 어느 브라우저에서나 같은 모양으로 보인다. */
export type ConfirmOptions = {
  title: string;
  body?: React.ReactNode;
  /** 진행 버튼 이름 - "삭제"처럼 하는 일을 그대로 적는다 */
  ok: string;
  cancel?: string;
  tone?: 'danger' | 'primary';
};
export type Confirm = (opts: ConfirmOptions) => Promise<boolean>;

export function useConfirm(): [Confirm, React.ReactNode] {
  const [ask, setAsk] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback<Confirm>((opts) => new Promise<boolean>((resolve) => setAsk({ ...opts, resolve })), []);
  const answer = (v: boolean) => {
    ask?.resolve(v);
    setAsk(null);
  };
  const node = ask ? (
    <Modal
      title={ask.title}
      size="sm"
      onClose={() => answer(false)}
      foot={
        <>
          <span className="flex-1" />
          {/* 되돌릴 수 없는 일은 "취소"에 먼저 초점을 둔다 */}
          <button type="button" className={tmBtn} autoFocus={ask.tone === 'danger'} onClick={() => answer(false)}>
            {ask.cancel ?? '취소'}
          </button>
          <button
            type="button"
            className={ask.tone === 'danger' ? tmBtnDanger : tmBtnPrimary}
            autoFocus={ask.tone !== 'danger'}
            onClick={() => answer(true)}
          >
            {ask.ok}
          </button>
        </>
      }
    >
      {ask.body && <div className="text-[15.5px] leading-[1.75] text-tm-ink [&_b]:font-bold [&_b]:text-tm-deep">{ask.body}</div>}
    </Modal>
  ) : null;
  return [confirm, node];
}

/* ── 알림(화면 아래 가운데) ──────────────────────────── */
export function Toast({
  text,
  tone = 'ok',
  action,
  onClose,
}: {
  text: string | null;
  /** err 는 실패를 알리는 빨간 알림 */
  tone?: 'ok' | 'err';
  /** 알림 안의 버튼 - 실행 취소 같은 것 */
  action?: { label: string; kbd?: string; onClick(): void };
  onClose(): void;
}) {
  return (
    /* 읽어 주는 영역은 늘 있어야 새 알림이 낭독된다 */
    <div
      className="pointer-events-none fixed inset-x-0 bottom-7 z-[200] flex justify-center px-4 max-[900px]:bottom-[calc(84px+env(safe-area-inset-bottom))]"
      role="status"
      aria-live="polite"
    >
      {text && (
        <div className={`pointer-events-auto flex max-w-[min(640px,100%)] animate-tm-rise items-center gap-3.5 rounded-tm py-[11px] pl-5 pr-3 text-[15px] font-semibold leading-[1.5] text-white shadow-tm-toast ${
          tone === 'err' ? 'bg-tm-red-deep' : 'bg-tm-deep'}`}>
          {/* 알림은 자르지 않고 줄을 넘겨 끝까지 보인다 - 까닭 · 할 일이 뒤에 오는 문장이 많다. 띄어쓰기 없는 긴 제목도 칸 안에서 꺾는다 */}
          <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
          {action && (
            <button
              type="button"
              onClick={action.onClick}
              className="inline-flex min-h-[30px] flex-none items-center gap-1.5 whitespace-nowrap font-bold text-white underline underline-offset-[3px] focus-visible:outline-white [@media(pointer:coarse)]:min-h-10"
            >
              {action.label}
              {action.kbd && (
                <kbd className="inline-block rounded border border-white/30 px-1 text-[11px] font-semibold leading-[16px] text-white/70">
                  {action.kbd}
                </kbd>
              )}
            </button>
          )}
          <button
            type="button"
            aria-label="알림 닫기"
            onClick={onClose}
            className="grid h-7 w-7 flex-none place-items-center rounded-full bg-white/[0.18] text-white transition-colors hover:bg-white/[0.32] focus-visible:outline-white [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10"
          >
            <IconClose size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

/* ── 보드 카드 ────────────────────────────────────── */

/**
 * 카드에서 바로 상태를 바꾸는 메뉴.
 *
 * HTML5 드래그는 터치 기기에서 아예 동작하지 않는다. 메뉴가 없으면
 * 휴대폰으로는 보드가 읽기 전용이 되므로, 드래그와 같은 일을 하는
 * 손가락용 경로를 따로 둔다.
 *
 * 메뉴는 body 에 띄워 버튼 자리에 맞춘다(아래가 모자라면 위로). 카드 안에 두면 아래 카드에
 * 덮이고 칸의 스크롤에 잘려, 아래쪽 항목을 누를 수 없었다.
 */
export function StatusMenu({ task, onMove }: { task: Task; onMove(s: Status, keyboard: boolean): void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  /** 키보드로 열었는가 - 그러면 첫 항목에 초점을 둔다 */
  const byKey = useRef(false);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) =>
      t instanceof Node && (!!btn.current?.contains(t) || !!menu.current?.contains(t));
    const onDown = (e: MouseEvent) => { if (!inside(e.target)) close(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(true); };
    // 칸이나 화면이 움직이면 메뉴가 버튼에서 떨어지므로 닫는다
    const onShift = (e: Event) => { if (!inside(e.target)) close(false); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onShift, true);
    window.addEventListener('resize', onShift);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onShift, true);
      window.removeEventListener('resize', onShift);
    };
  }, [open, close]);

  /* 그려진 직후(칠하기 전)에 자리를 잡는다 */
  const place = useCallback((m: HTMLDivElement | null) => {
    menu.current = m;
    const b = btn.current?.getBoundingClientRect();
    if (!m || !b) return;
    const gap = 4;
    const edge = 8;
    const h = m.offsetHeight;
    const w = m.offsetWidth;
    const below = b.bottom + gap;
    const top = below + h <= window.innerHeight - edge || b.top - gap - h < edge
      ? Math.max(edge, Math.min(below, window.innerHeight - edge - h))
      : b.top - gap - h;
    m.style.top = `${top}px`;
    m.style.left = `${Math.max(edge, Math.min(b.right - w, window.innerWidth - edge - w))}px`;
    if (byKey.current) m.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, []);

  /* ↑/↓ 로 항목을 오가고, Tab 은 메뉴를 닫고 버튼으로 돌아간다 */
  const onMenuKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      close(true);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
    const n = items.length;
    if (n === 0) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    const down = e.key === 'ArrowDown';
    items[i < 0 ? (down ? 0 : n - 1) : (i + (down ? 1 : n - 1)) % n].focus();
  };

  return (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <button
        ref={btn}
        type="button"
        onClick={(e) => {
          // detail 0 = Enter · Space 로 누른 것
          byKey.current = e.detail === 0;
          setOpen(!open);
        }}
        aria-label="상태 바꾸기"
        aria-haspopup="menu"
        aria-expanded={open}
        className={`grid h-7 w-7 place-items-center rounded-lg text-tm-sub transition-colors duration-150 hover:bg-tm-tint hover:text-tm-ink
                    [@media(pointer:coarse)]:-m-2 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11
                    ${open ? 'bg-tm-tint text-tm-ink' : 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 max-[900px]:opacity-100 [@media(hover:none)]:opacity-100'}`}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
          <circle cx="8" cy="3.5" r="1.4" fill="currentColor" />
          <circle cx="8" cy="8" r="1.4" fill="currentColor" />
          <circle cx="8" cy="12.5" r="1.4" fill="currentColor" />
        </svg>
      </button>

      {open && createPortal(
        <div ref={place} role="menu" aria-label="상태 바꾸기" onKeyDown={onMenuKey}
          className="fixed left-0 top-0 z-50 w-[156px] animate-tm-fade overflow-hidden rounded-tm border border-tm-line bg-tm-card py-1.5 shadow-tm-up">
          <p className="px-3 pb-1 pt-0.5 text-[12px] font-bold text-tm-sub">상태 바꾸기</p>
          {STATUSES.map((st) => {
            const cur = st.id === task.status;
            return (
              <button
                key={st.id}
                type="button"
                role="menuitem"
                onClick={(e) => { close(false); onMove(st.id, e.detail === 0); }}
                disabled={cur}
                className={`flex min-h-[38px] w-full items-center gap-2.5 px-3 text-left text-[14px] transition-colors [@media(pointer:coarse)]:min-h-11 ${
                  cur ? 'cursor-default font-bold text-tm-deep' : 'font-semibold text-tm-ink hover:bg-tm-tint'}`}
              >
                <span className={`h-2 w-2 flex-none rounded-full ${STATUS_STYLE[st.id].dot}`} />
                {st.label}
                {cur && <span className="ml-auto text-tm-blue"><IconCheck /></span>}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** 하위 업무 진행 - 아이콘과 '2/5'. 모두 끝났으면 초록 */
export function SubCount({ done, total }: { done: number; total: number }) {
  return (
    <span title={`하위 업무 ${total}개 중 ${done}개 완료`}
      className={`inline-flex items-center gap-1 whitespace-nowrap text-[12.5px] font-bold tabular-nums ${
        done === total ? 'text-tm-ok-deep' : 'text-tm-sub'}`}>
      <IconSubtasks />
      <span className="sr-only">하위 업무</span>
      {done}/{total}
    </span>
  );
}

/** 상위 업무 한 줄 - 보드 카드 · 목록의 제목 곁. 긴 제목은 한 줄로 자른다. level 은 상위 업무의 층(에픽 · 태스크) */
export function ParentLine({ parent, level = 0, className = '' }: { parent: Task; level?: TaskLevel; className?: string }) {
  return (
    <span title={`${DEPTH_LABEL[level]} ${parent.key} ${parent.title}`}
      className={`flex min-w-0 items-center gap-1 text-[12.5px] font-semibold leading-[1.4] text-tm-sub ${className}`}>
      <LevelIcon level={level} size={14} />
      <span className="flex-none tabular-nums">{parent.key}</span>
      <span className="min-w-0 truncate">{parent.title}</span>
    </span>
  );
}

interface CardProps {
  task: Task;
  onOpen(): void;
  onDragStart(e: React.DragEvent): void;
  onDragEnd(): void;
  dragging: boolean;
  /** 카드 메뉴와 ←/→ 키로 상태를 옮긴다. keyboard = 키보드로 옮겼다(옮긴 카드에 초점을 다시 둘 때) */
  onMove(s: Status, keyboard: boolean): void;
  /** 내 작업이면 왼쪽에 파란 표시선을 둔다 */
  mine?: boolean;
  /** 상위 업무 - 있으면 제목 위에 한 줄 */
  parent?: Task | null;
  /** 이 업무의 층 · 상위 업무의 층 - 주면 번호 앞에 아이콘 */
  level?: TaskLevel | null;
  parentLevel?: TaskLevel;
  /** 하위 업무 진행 - 있으면 마감 곁에 */
  sub?: { done: number; total: number } | null;
  /** 남이 만들거나 고친 뒤 아직 열어 보지 않은 내 작업 - 번호 곁에 빨간 점 */
  unread?: boolean;
}

export function TaskCard({ task, onOpen, onDragStart, onDragEnd, dragging, onMove, mine, parent, sub, unread, level, parentLevel }: CardProps) {
  const done = task.status === 'done';
  /* 번호 앞머리가 영역 키워드(JM-123)면 영역은 번호로 알 수 있어 영역 알약을 또 달지 않는다 */
  const keyed = !task.key.startsWith(`${KEY_FALLBACK}-`);
  const idx = STATUSES.findIndex((s) => s.id === task.status);
  const kin = `${unread ? ', 새 소식' : ''}${parent ? `, 상위 업무 ${parent.key}` : ''}${sub ? `, 하위 업무 ${sub.total}개 중 ${sub.done}개 완료` : ''}`;
  return (
    <article
      data-task={task.id}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => {
        // 안쪽 상태 메뉴의 버튼 · 항목에서 올라온 키는 그쪽 몫이다(Enter 로 패널이 열리거나 ←/→ 로 카드가 옮겨지지 않게)
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
        // 드래그 없이도 칼럼을 옮길 수 있어야 한다. 누르고 있어 되풀이되는 키로는 옮기지 않는다
        // (옮긴 카드가 걸러져 사라지면 초점이 옆 카드로 가서 칸의 카드가 줄줄이 옮겨진다)
        if (e.key === 'ArrowRight' && idx < STATUSES.length - 1) {
          e.preventDefault();
          if (!e.repeat) onMove(STATUSES[idx + 1].id, true);
        }
        if (e.key === 'ArrowLeft' && idx > 0) {
          e.preventDefault();
          if (!e.repeat) onMove(STATUSES[idx - 1].id, true);
        }
      }}
      tabIndex={0}
      role="button"
      aria-label={`${task.key} ${task.title}${kin}`}
      className={`group relative cursor-pointer rounded-tm-btn border border-tm-line bg-tm-card px-3.5 pb-3.5 pt-3 shadow-tm max-[900px]:rounded-[18px] max-[900px]:px-[18px] max-[900px]:pb-4
                  transition-[border-color,box-shadow,transform] duration-200
                  hover:-translate-y-0.5 hover:border-tm-blue hover:shadow-[0_8px_20px_rgba(22,39,60,0.12)]
                  [@media(hover:none)]:hover:translate-y-0 [@media(hover:none)]:hover:shadow-tm
                  ${mine ? 'before:absolute before:bottom-3 before:left-0 before:top-3 before:w-[3px] before:rounded-r-full before:bg-tm-blue max-[900px]:before:bottom-5 max-[900px]:before:top-5' : ''}
                  ${dragging ? 'opacity-40' : 'active:cursor-grabbing'}`}
    >
      <div className="mb-1.5 flex items-center gap-2">
        <PriorityDot p={task.priority} />
        {level != null && <LevelIcon level={level} size={16} />}
        <span className="whitespace-nowrap text-[13px] font-bold tabular-nums text-tm-sub">{task.key}</span>
        {unread && <NewMark />}
        <TaskMarks task={task} />
        <span className="ml-auto" />
        <StatusMenu task={task} onMove={onMove} />
      </div>

      {parent && <ParentLine parent={parent} level={parentLevel} className="mb-1" />}
      <p
        className={`mb-3 text-[15.5px] font-bold leading-[1.45] max-[900px]:text-[16.5px] [overflow-wrap:anywhere] ${
          done ? 'text-tm-sub line-through' : 'text-tm-ink'
        }`}
      >
        {task.title}
      </p>

      {/* 영역 알약을 맨 앞에 두고 라벨을 잇는다 - 좁은 칸에서도 번호 줄이 넘치지 않는다 */}
      {(!keyed || task.labels.length > 0) && (
      <div className="mb-3 flex flex-wrap gap-1.5">
        {!keyed && <DomainChip id={task.domain} short />}
        {task.labels.map((l) => (
          <span key={l} className="rounded-full bg-tm-bg px-2.5 py-[3px] text-[12.5px] font-semibold leading-[1.35] text-tm-sub">
            {l}
          </span>
        ))}
      </div>
      )}

      <div className="flex min-h-[26px] items-center justify-between gap-2">
        <DueBadge due={task.due} time={task.dueTime} done={done} />
        {sub && <SubCount done={sub.done} total={sub.total} />}
        <span className="ml-auto"><People task={task} size={26} /></span>
      </div>
    </article>
  );
}
