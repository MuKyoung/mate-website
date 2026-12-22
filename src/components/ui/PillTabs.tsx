'use client';

import { useEffect, useId, useRef } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';

export interface PillTab {
  key: string;
  label: string;
  /** 있으면 링크, 없으면 버튼 (onSelect) */
  href?: string;
  count?: number;
}

interface PillTabsProps {
  tabs: PillTab[];
  active: string;
  onSelect?: (key: string) => void;
  className?: string;
}

/**
 * 알약 탭 - 회색 홈 안에서 고른 칸만 로고 파랑으로 찬다 (Figma 하위 페이지 머리 · 시공사례 필터).
 * 좁은 화면에서는 가로로 밀린다. 고른 칸이 가려져 있으면 보이는 자리로 옮겨 놓는다.
 */
export default function PillTabs({ tabs, active, onSelect, className = '' }: PillTabsProps) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);

  // 휴대폰에서 네 번째 탭(교육 · 강의)을 고른 채 들어오면 그 칸이 오른쪽 끝에서 잘려 보였다 - 칸 안에서만 옆으로 옮긴다(쪽은 움직이지 않는다)
  useEffect(() => {
    const el = box.current;
    const on = el?.querySelector<HTMLElement>('[data-on="true"]');
    if (!el || !on || el.scrollWidth <= el.clientWidth) return;
    const left = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
    el.scrollTo({ left: Math.max(0, left) });
  }, [active]);

  return (
    <div className={`flex max-w-full justify-center ${className}`}>
      <div ref={box} className="no-scrollbar relative inline-flex max-w-full overflow-x-auto rounded-pill border border-gray-200 bg-gray-100 p-1">
        {tabs.map((t) => {
          const on = t.key === active;
          // 400px 아래(갤럭시 360 · 아이폰 375~393)에서는 좌우를 조금 좁혀 탭 넷이 한 줄에 다 들어오게 한다
          const cls = `relative inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-pill px-3.5 text-[14px] transition-colors duration-200 min-[400px]:px-5 sm:h-11 sm:px-6 sm:text-[15px] ${
            on ? 'font-bold text-white' : 'text-gray-500 hover:text-ink'
          }`;
          const inner = (
            <>
              {on && (
                <motion.span layoutId={`pill-${id}`} aria-hidden
                  className="absolute inset-0 rounded-pill bg-point-200"
                  transition={{ type: 'spring', stiffness: 420, damping: 36 }} />
              )}
              <span className="relative">{t.label}</span>
              {t.count !== undefined && (
                <span className={`relative text-[12px] tabular-nums ${on ? 'text-white/75' : 'text-gray-400'}`}>{t.count}</span>
              )}
            </>
          );
          // 같은 페이지 안의 칸으로 가는 탭은 일반 링크로 둔다 - 관성 스크롤(SmoothScroll)이 받아서 옮긴다
          if (t.href?.startsWith('#')) {
            return <a key={t.key} href={t.href} aria-current={on ? 'location' : undefined} data-on={on} className={cls}>{inner}</a>;
          }
          return t.href ? (
            <Link key={t.key} href={t.href} aria-current={on ? 'page' : undefined} data-on={on} className={cls}>{inner}</Link>
          ) : (
            <button key={t.key} type="button" aria-pressed={on} data-on={on} onClick={() => onSelect?.(t.key)} className={cls}>
              {inner}
            </button>
          );
        })}
      </div>
    </div>
  );
}
