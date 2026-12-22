'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { motion, AnimatePresence } from 'framer-motion';
import { FiClipboard, FiChevronUp } from 'react-icons/fi';

import { isLandingScreen, isToolScreen, MAIN_ORIGIN } from '@/lib/shell';

/** 휴대폰 세로(폭 640 미만)와 가로로 든 휴대폰(높이 500 이하) - 단추가 본문을 가리기 쉬운 화면 */
const COMPACT = '(max-width: 639px), (max-height: 500px)';

/**
 * 오른쪽 아래 동그란 버튼 둘 - 로고 파랑 '문의하기'와 흰 '맨 위로' (Figma Key Results 화면).
 * 맨 위로는 조금 내려온 뒤에 나타난다.
 *
 * 작은 화면에서는 둘이 겹쳐 서면 카드 오른쪽의 화살표 · 글을 가리므로 자리를 덜 차지하게 한다.
 *   - 맨 위로는 위로 되돌아갈 때(스크롤을 올릴 때)와 쪽 맨 끝에서만 보인다
 *   - 푸터(연락 창구 목록)가 보이면 문의하기는 숨긴다 - 같은 창구가 바로 그 자리에 있다
 *   - 가로로 든 휴대폰에서는 옆으로 나란히 놓는다
 */
export default function FloatingContactButton() {
  const pathname = usePathname();
  const [showTop, setShowTop] = useState(false);
  const [atFoot, setAtFoot] = useState(false);

  useEffect(() => {
    let last = window.scrollY;
    let up = false;
    const onScroll = () => {
      const y = window.scrollY;
      if (Math.abs(y - last) > 6) {
        up = y < last;
        last = y;
      }
      const compact = window.matchMedia(COMPACT).matches;
      const foot = document.querySelector('footer')?.getBoundingClientRect();
      // 푸터가 화면 아래에서 120px 넘게 올라왔을 때
      const footIn = Boolean(foot && foot.top < window.innerHeight - 120);
      // 쪽 맨 끝 - 여기서는 푸터 작은 글씨가 오른쪽을 비워 두어 단추가 아무것도 가리지 않는다
      const atEnd = window.innerHeight + y >= document.documentElement.scrollHeight - 96;
      setAtFoot(compact && footIn);
      setShowTop(y > 480 && (!compact || up || atEnd));
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [pathname]);

  if (isToolScreen(pathname)) return null;
  const isContact = /^\/contact\/?$/.test(pathname);

  const circle = 'flex items-center justify-center rounded-pill';
  // 가로로 든 휴대폰은 폭이 sm 을 넘어도 작은 크기를 지킨다
  const short = '[@media(max-height:500px)]:h-12 [@media(max-height:500px)]:w-12';

  return (
    <div className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-3 z-40 flex flex-col items-center gap-2.5 sm:bottom-8 sm:right-6 sm:gap-3 2xl:right-[100px]
                    [@media(max-height:500px)]:bottom-3 [@media(max-height:500px)]:right-3 [@media(max-height:500px)]:flex-row-reverse [@media(max-height:500px)]:gap-2">
      {!isContact && (
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.6, duration: 0.32, ease: [0.2, 0.6, 0.25, 1] }}
          className={atFoot ? 'hidden' : undefined}>
          <Link href={isLandingScreen(pathname) ? `${MAIN_ORIGIN}/contact/?domain=web` : '/contact'}
            className={`${circle} h-14 w-14 flex-col gap-0.5 bg-point-200 text-white shadow-float-lg transition-colors duration-200 hover:bg-point-300 sm:h-[68px] sm:w-[68px] ${short}`}>
            <FiClipboard size={20} className="[@media(max-height:500px)]:h-[18px] [@media(max-height:500px)]:w-[18px]" />
            <span className="text-[11px] font-bold leading-none sm:text-[12px] [@media(max-height:500px)]:sr-only">문의하기</span>
          </Link>
        </motion.div>
      )}
      <AnimatePresence>
        {showTop && (
          <motion.button type="button" aria-label="맨 위로"
            initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }}
            transition={{ duration: 0.2 }}
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className={`${circle} h-12 w-12 border-2 border-gray-600 bg-white text-gray-600 shadow-float transition-colors hover:border-point-200 hover:text-point-200 sm:h-[68px] sm:w-[68px] ${short}`}>
            <FiChevronUp size={26} />
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
