'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import DocEditor, { type WikiRefs } from './DocEditor';
import { localUpload, teamFileUrl, uploadTeamFile } from './blogStore';
import { isRemote } from './supabase';
import {
  DEPTH_LABEL, TASK_DEPTH_MAX, ancestorsOf, depthOf, descendantIds, heightOf, localDay,
  type Task,
} from './types';
import { TaskRefs } from './TaskRefs';
import { Fields, Subtasks, type Draft, type Extras, type Family } from './TaskPanel';
import { useMember } from './members';
import {
  Avatar, DomainChip, IconArrow, IconLock, PriorityDot, StatusPill, SubCount,
  tmCard, tmFieldBase, tmGhostBtn, tmGhostDanger, tmLabel, useConfirm,
} from './ui';

/*
 * 업무 페이지(2026-12-07) - 작업 하나를 화면 가득 연다. 예전에는 보드 옆에 붙는 좁은 패널이었다.
 * 왼쪽은 제목 · 설명 · 참고자료 · 하위 업무, 오른쪽은 상태 · 담당 · 날짜 같은 칸. 고치는 즉시 저장된다.
 * 설명은 팀 위키와 같은 편집기라 그림(붙여 넣기 · 끌어다 놓기) · 표 · 체크 목록 · 문서 링크를 넣을 수 있다.
 * 그 업무에만 해당하는 내용은 여기에 적고, 팀이 함께 알아야 하는 것(새 개발 규칙 등)은 팀 위키에 적어 참고자료로 잇는다.
 * 편집기가 커서 작업을 열 때만 받는다(TaskManagerClient 의 dynamic).
 */

const uploadTaskFile = (file: File) => uploadTeamFile('tasks', file);
const passThrough = async (src: string) => src;
const upload = isRemote ? uploadTaskFile : localUpload;
const fileUrl = isRemote ? teamFileUrl : passThrough;

const sectionHead = 'mb-3 text-[15px] font-extrabold text-tm-deep';

export default function TaskPage({
  task, tasks, backLabel, knownLabels, unsaved, family, extras, times, onUpdate, onRemove, onClose, onOpenTask, onNewDoc,
}: {
  task: Task;
  /** 내게 보이는 모든 작업 - 설명 안의 작업 번호 칩과 [[ 고르기 */
  tasks: Task[];
  /** 돌아갈 곳의 이름(모든 작업 · 내 작업 · 영역 이름) */
  backLabel: string;
  /** 마감 시각 칸을 보일까(그 칸이 있는 DB) */
  times?: boolean;
  /** 이미 쓰인 라벨 - 라벨 칸 추천 목록 */
  knownLabels?: string[];
  /** 서버에 아직 보내지 못한 변경이 있다 */
  unsaved?: boolean;
  /** 상위 · 하위 업무 - 주지 않으면 그 칸들을 숨긴다 */
  family?: Family;
  /** 나만 보기 · 참고자료 - 주지 않으면 그 칸들을 숨긴다 */
  extras?: Extras;
  onUpdate(patch: Partial<Task>): void;
  onRemove(): void;
  onClose(): void;
  /** 설명에 적은 작업 번호를 눌렀다 */
  onOpenTask(ref: string): void;
  /** 이 업무의 위키 문서를 새로 만들어 참고자료에 잇고 연다 - 주지 않으면(참고자료 칸이 없는 DB) 단추를 숨긴다 */
  onNewDoc?(): void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [confirm, confirmNode] = useConfirm();
  const owner = useMember(task.assignee);
  /* 확인 창이 떠 있는 동안의 Esc 는 확인 창 몫이다 */
  const asking = useRef(false);
  asking.current = confirmNode !== null;

  /* 상위 업무 줄(맨 위부터) · 상위로 고를 수 있는 작업(자기 자신과 자기 하위 업무를 빼야 고리가 생기지 않고,
     옮겼을 때 자기 하위까지 세 층을 넘지 않아야 한다) */
  const all = family?.tasks;
  const byId = useMemo(() => new Map((all ?? []).map((t) => [t.id, t])), [all]);
  const chain = useMemo(() => (all ? ancestorsOf(task, byId).reverse() : []), [all, byId, task]);
  const parents = useMemo(() => {
    if (!all) return undefined;
    const below = descendantIds(task.id, all);
    const height = heightOf(task.id, all);
    return all.filter((t) => t.id !== task.id && !below.has(t.id)
      // 지금 상위 업무는 층이 넘쳐 있어도(예전에 이은 것) 목록에 남긴다
      && (t.id === task.parentId || depthOf(t, byId) + height <= TASK_DEPTH_MAX));
  }, [all, byId, task.id, task.parentId]);
  const kids = all ? all.filter((t) => t.parentId === task.id && t.id !== task.id) : [];
  const kidDone = kids.filter((t) => t.status === 'done').length;
  /** 몇째 층인가 - 줄기에 속한 업무(상위가 있거나 하위가 있는 것)에만 적는다 */
  const depth = chain.length + 1;
  const layer = family && (chain.length > 0 || kids.length > 0) ? DEPTH_LABEL[Math.min(depth, TASK_DEPTH_MAX) - 1] : null;

  /* 다른 작업으로 넘어가면 맨 위부터 보인다 */
  const shown = useRef(task.id);
  useEffect(() => {
    if (shown.current === task.id) return;
    shown.current = task.id;
    bodyRef.current?.scrollTo({ top: 0 });
    document.querySelector('.tm-page')?.scrollTo({ top: 0 });
  }, [task.id]);

  /* 제목은 빈 채로 저장하지 않는다. 칸의 글자는 따로 들고, 비어 있는 동안은 저장을 건너뛰고
     칸을 떠나면 마지막 제목으로 돌린다 */
  const [title, setTitle] = useState(task.title);
  const titleFocused = useRef(false);
  const titleFor = useRef(task.id);
  useEffect(() => {
    // 다른 작업을 열었거나, 치고 있지 않을 때 들어온 제목(다른 팀원의 수정)은 그대로 따른다
    if (titleFor.current !== task.id || !titleFocused.current) setTitle(task.title);
    titleFor.current = task.id;
  }, [task.id, task.title]);

  /* Esc - 칸 · 편집기 · 떠 있는 메뉴 안에서는 그쪽 몫이고, 아무 데도 들어가 있지 않을 때만 목록으로 돌아간다 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || asking.current || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) {
        el.blur();
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const remove = async () => {
    const yes = await confirm({
      title: '이 작업을 삭제할까요?',
      body: (
        <>
          <b>{task.key} {task.title}</b> 작업이 지워집니다. 지운 직후에는 화면 아래 알림의 실행 취소로 되돌릴 수 있습니다.
          {kids.length > 0 && ` 하위 업무 ${kids.length}개는 지우지 않고 맨 위 업무로 남깁니다(실행 취소하면 다시 이어집니다).`}
        </>
      ),
      ok: '삭제',
      tone: 'danger',
    });
    if (yes) onRemove();
  };

  /* ── 설명 편집기에 넘기는 것 - 위 화면이 넘기는 함수는 그릴 때마다 새것이라 ref 로 든다 ── */
  const docs = extras?.docs;
  const docRefs = useMemo(
    () => (docs ?? []).map((d) => ({ id: d.id, title: d.title || '제목 없음', icon: d.icon, gone: !!d.trashedAt, parentId: d.parentId, order: d.order })),
    [docs],
  );
  const taskRefs = useMemo(() => tasks.map((t) => ({ key: t.key, title: t.title, status: t.status })), [tasks]);
  const jump = useRef({ onOpenTask, openDoc: extras?.onOpenDoc, notice: extras?.onNotice });
  jump.current = { onOpenTask, openDoc: extras?.onOpenDoc, notice: extras?.onNotice };
  const refs = useMemo<WikiRefs>(() => ({
    docs: docRefs,
    tasks: taskRefs,
    openDoc: (id) => jump.current.openDoc?.(id),
    openTask: (key) => jump.current.onOpenTask(key),
    fileUrl,
    notice: (text) => jump.current.notice?.(text),
  }), [docRefs, taskRefs]);

  const copyLink = () => {
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('task', task.id);
    navigator.clipboard.writeText(url.toString()).then(
      () => extras?.onNotice?.('업무 페이지 링크를 복사했습니다'),
      () => extras?.onNotice?.('링크를 복사하지 못했습니다. 주소창의 주소를 복사해 주세요'),
    );
  };

  const draft: Draft = {
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    domain: task.domain,
    assignee: task.assignee,
    start: task.start,
    due: task.due,
    dueTime: task.dueTime ?? null,
    labels: task.labels,
    parentId: task.parentId ?? null,
    private: !!task.private,
    refs: task.refs ?? [],
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-task-page={task.id}>
      {/* ── 머리 - 돌아가기 · 번호 · 영역 · 저장 상태 ── */}
      <div className="mb-4 flex flex-none flex-wrap items-center gap-x-2.5 gap-y-2 max-[720px]:mb-3">
        <button type="button" onClick={onClose} className={tmGhostBtn} title="목록으로 (Esc)">
          <IconArrow dir="left" />
          <span className="max-w-[16ch] truncate">{backLabel}</span>
        </button>
        <PriorityDot p={task.priority} />
        <span className="text-[17px] font-extrabold tabular-nums text-tm-deep">{task.key}</span>
        <DomainChip id={task.domain} />
        <StatusPill s={task.status} />
        {layer && (
          <span className="rounded-full bg-tm-bg px-2.5 py-0.5 text-[12.5px] font-bold text-tm-sub ring-1 ring-inset ring-tm-line">
            {layer} 업무
          </span>
        )}
        {task.private && (
          <span className="inline-flex items-center gap-1 rounded-full bg-tm-bg px-2 py-0.5 text-[12.5px] font-bold text-tm-sub ring-1 ring-inset ring-tm-line">
            <IconLock size={13} /> 나만 보기
          </span>
        )}
        {/* 하위 업무 칸은 아래에 있어 머리에서 알리고, 누르면 그리로 내려간다 */}
        {family && kids.length > 0 && (
          <button type="button" aria-label={`하위 업무 ${kids.length}개 중 ${kidDone}개 완료, 하위 업무 칸으로`}
            onClick={() => document.getElementById('tm-sub-head')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
            className="grid min-h-[30px] place-items-center rounded-lg px-1.5 transition-colors duration-150 hover:bg-tm-tint">
            <SubCount done={kidDone} total={kids.length} />
          </button>
        )}
        <span className="ml-auto inline-flex items-center gap-2 text-[13px] font-semibold text-tm-sub max-[720px]:hidden">
          <i className={`h-2 w-2 rounded-full ${unsaved ? 'bg-tm-red' : 'bg-tm-ok'}`} aria-hidden />
          {unsaved ? '저장하지 못한 변경이 있습니다' : '고치면 바로 저장됩니다'}
        </span>
        <span className="flex flex-none items-center gap-2 max-[720px]:ml-auto">
          <button type="button" onClick={copyLink} className={tmGhostBtn}>링크 복사</button>
          <button type="button" onClick={() => void remove()} className={tmGhostDanger}>삭제</button>
        </span>
      </div>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto pb-1">
        <div className="grid items-start gap-5 min-[1180px]:grid-cols-[minmax(0,1fr)_400px] max-[720px]:gap-3.5">

          {/* ── 왼쪽 - 제목 · 설명 · 참고자료 · 하위 업무 ── */}
          <div className="flex min-w-0 flex-col gap-5 max-[720px]:gap-3.5">
            <section className={`${tmCard} px-7 py-6 max-[720px]:px-4 max-[720px]:py-4`}>
              {family && chain.length > 0 && (
                <nav aria-label="상위 업무" className="mb-3 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[13.5px] leading-[1.5]">
                  {chain.map((p, i) => (
                    <Fragment key={p.id}>
                      {i > 0 && <span aria-hidden className="text-tm-sub">›</span>}
                      <button type="button" onClick={() => family.open(p.id)}
                        className="max-w-full truncate rounded py-1 font-semibold text-tm-blue underline-offset-[3px] hover:underline">
                        <span className="mr-1 font-bold text-tm-sub">{DEPTH_LABEL[Math.min(i, TASK_DEPTH_MAX - 1)]}</span>
                        <span className="tabular-nums">{p.key}</span> {p.title || '제목 없음'}
                      </button>
                    </Fragment>
                  ))}
                  <span aria-hidden className="text-tm-sub">›</span>
                </nav>
              )}

              <label className="sr-only" htmlFor="tm-edit-title">제목</label>
              {/* 테두리 없는 큰 제목 - 칸 안쪽 여백만큼 왼쪽으로 당겨 글자가 본문과 같은 선에 선다 */}
              <div className="-mx-2">
              <input id="tm-edit-title"
                className={`${tmFieldBase} block h-auto w-full border-transparent bg-transparent px-2 py-1.5 text-[26px] font-extrabold leading-[1.35] tracking-[-0.01em] text-tm-deep
                            hover:border-tm-line max-[720px]:text-[21px]`}
                placeholder="제목"
                aria-invalid={!title.trim() || undefined}
                aria-describedby={title.trim() ? undefined : 'tm-edit-title-hint'}
                value={title}
                onFocus={() => { titleFocused.current = true; }}
                onChange={(e) => {
                  const v = e.target.value;
                  setTitle(v);
                  if (v.trim()) onUpdate({ title: v });
                }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur(); }}
                onBlur={() => { titleFocused.current = false; setTitle(task.title); }} />
              </div>
              {!title.trim() && (
                <p id="tm-edit-title-hint" className="mt-1 text-[13.5px] font-semibold leading-[1.5] text-tm-red-deep">
                  제목은 비워 둘 수 없습니다. 칸을 떠나면 마지막으로 저장된 제목으로 돌아갑니다.
                </p>
              )}

              <h2 className={`${sectionHead} mt-5`}>설명</h2>
              {/* 다른 작업으로 넘어가면 편집기를 새로 세운다 */}
              <div className="min-h-[260px] rounded-tm-sm border border-tm-edge bg-tm-card px-6 py-5 focus-within:border-tm-blue max-[720px]:min-h-[180px] max-[720px]:px-3.5 max-[720px]:py-3.5">
                <DocEditor key={task.id} body={task.description} editable refs={refs}
                  onChange={(md) => onUpdate({ description: md })}
                  upload={upload} allowData={!isRemote}
                  onNotice={(text) => extras?.onNotice?.(text)} />
              </div>
              <p className="mt-2 text-[13px] leading-[1.6] text-tm-sub">
                그림은 붙여 넣거나 끌어다 놓습니다. / 를 누르면 표 · 체크 목록 · 그림 같은 것을 넣는 메뉴가 열리고, [[ 를 치면 위키 문서나 다른 작업을 겁니다.
              </p>
            </section>

            {extras && (
              <section className={`${tmCard} px-7 py-6 max-[720px]:px-4 max-[720px]:py-4`}>
                <TaskRefs refs={task.refs ?? []} docs={extras.docs} onOpenDoc={extras.onOpenDoc} onNotice={extras.onNotice}
                  onChange={(next) => onUpdate({ refs: next })} />
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-tm-sm bg-tm-bg px-3.5 py-3">
                  <p className="min-w-0 flex-[1_1_260px] text-[13.5px] leading-[1.6] text-tm-sub">
                    이 업무에만 해당하는 내용은 위 설명에 적습니다. 작업하다 새로 정한 개발 규칙처럼 <b className="font-bold text-tm-ink">팀이 함께 알아야 하는 것</b>은
                    팀 위키에 문서로 적고 여기에 이어 두세요.
                  </p>
                  {onNewDoc && (
                    <button type="button" onClick={onNewDoc} className={`${tmGhostBtn} flex-none`}>위키 문서 만들어 잇기</button>
                  )}
                </div>
              </section>
            )}

            {family && (
              <section className={`${tmCard} px-7 py-6 max-[720px]:px-4 max-[720px]:py-4`}>
                <Subtasks task={task} family={family} confirm={confirm} />
              </section>
            )}
          </div>

          {/* ── 오른쪽 - 상태 · 담당 · 날짜 같은 칸. 넓은 화면에서는 스크롤해도 따라온다 ── */}
          <aside aria-label="업무 정보" className={`${tmCard} px-6 py-6 min-[1180px]:sticky min-[1180px]:top-0 max-[720px]:px-4 max-[720px]:py-4`}>
            <p className={`${tmLabel} !mb-4 text-[15px] font-extrabold text-tm-deep`}>업무 정보</p>
            {/* 다른 작업으로 넘어가면 칸 상태(연 시간 칸 · 치던 라벨)를 새로 */}
            <Fields key={task.id} draft={draft} set={(p) => onUpdate(p as Partial<Task>)} knownLabels={knownLabels} parents={parents}
              privacy={extras ? { me: extras.me, can: task.owner === extras.me } : undefined} times={times} />

            <dl className="mt-6 grid grid-cols-[96px_minmax(0,1fr)] gap-x-4 gap-y-2.5 border-t border-tm-line pt-[18px] text-[14.5px] leading-[1.6]">
              <dt className="font-bold text-tm-sub">담당</dt>
              <dd className="flex min-w-0 items-center gap-2 text-tm-ink">
                <Avatar id={task.assignee} size={22} />
                {owner?.name ?? '미배정'}
              </dd>
              <dt className="font-bold text-tm-sub">만든 날</dt>
              <dd className="tabular-nums text-tm-ink">{localDay(task.createdAt)}</dd>
              <dt className="font-bold text-tm-sub">마지막 수정</dt>
              <dd className="tabular-nums text-tm-ink">{localDay(task.updatedAt)}</dd>
            </dl>
          </aside>
        </div>
      </div>
      {confirmNode}
    </div>
  );
}
