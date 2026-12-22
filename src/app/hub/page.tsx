import type { Metadata } from 'next';
import TaskManagerClient from './TaskManagerClient';

/* 휴대폰 홈 화면에 까는 앱(PWA) - 공유 링크(/hub/share/)는 팀 밖 사람이 여는 쪽이라 레이아웃이 아니라 여기에만 단다 */
export const metadata: Metadata = {
  manifest: '/hub.webmanifest',
  applicationName: 'MATE Hub',
  appleWebApp: { capable: true, title: 'MATE Hub', statusBarStyle: 'default' },
  icons: { apple: '/images/hub-app/apple-180.png' },
  // 날짜 · 번호가 전화 링크로 바뀌지 않게
  formatDetection: { telephone: false },
};

export default function TaskManagerPage() {
  return <TaskManagerClient />;
}
