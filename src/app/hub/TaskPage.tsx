'use client';

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import DocEditor, { type WikiRefs } from './DocEditor';
import { docToMd } from './docMarkdown';
import { localUpload, teamFileUrl, uploadTeamFile } from './blogStore';
import { isRemote } from './supabase';
import {
  DEPTH_LABEL, TASK_DEPTH_MAX, ancestorsOf, depthOf, descendantIds, heightOf, localDay, priorityLabel,
  type Task, type TaskLevel,
} from './types';
import { TaskRefs } from './TaskRefs';
import { Fields, Subtasks, type Draft, type Extras, type Family } from './TaskPanel';
import { useMember, useMembers } from './members';
import {
  Avatar, DomainChip, DueBadge, IconArrow, IconChevron, IconLock, LevelIcon, Modal, MoreMenu, PhoneHead, PriorityDot, StatusPill, SubCount,
  tmBtn, tmBtnPrimary, tmCard, tmFieldBase, tmGhostBtn, tmGhostDanger, tmLabel, useConfirm, usePhone,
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
  task, tasks, backLabel, knownLabels, unsaved, family, extras, times, crew, onUpdate, onRemove, onClose, onOpenTask, onNewDoc,
}: {
  task: Task;
  /** 내게 보이는 모든 작업 - 설명 안의 작업 번호 칩과 [[ 고르기 */
  tasks: Task[];
  /** 돌아갈 곳의 이름(모든 작업 · 내 작업 · 영역 이름) */
  backLabel: string;
  /** 마감 시각 칸을 보일까(그 칸이 있는 DB) */
  times?: boolean;
  /** 담당자 여럿 칸을 보일까(그 칸이 있는 DB) */
  crew?: boolean;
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
  const phone = usePhone();
  /** 휴대폰 - 업무 정보(상태 · 담당 · 날짜 …) 고치기 창 */
  const [infoOpen, setInfoOpen] = useState(false);
  const [confirm, confirmNode] = useConfirm();
  const owner = useMember(task.assignee);
  const members = useMembers();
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
  /** 몇째 층인가 - 줄기에 속한 업무(상위가 있거나 하위가 있는 것)는 에픽 · 태스크 · 서브태스크, 혼자인 업무는 태스크 */
  const depth = chain.length + 1;
  const level: TaskLevel | null = !family ? null
    : chain.length > 0 || kids.length > 0 ? (Math.min(depth, TASK_DEPTH_MAX) - 1) as TaskLevel : 1;

  /* ── 설명 - 읽기와 쓰기를 나눈다(2026-12-08). 읽을 때는 꾸민 그대로 보이고, '수정'을 눌러야 편집기가 열린다.
     쓰는 동안의 글은 등록을 누를 때 저장한다. 등록 전에 다른 업무로 넘어가거나 목록으로 돌아가면 쓰던 글을 그대로 등록한다
     (모르고 잃지 않게). 취소는 쓰던 글을 버린다 ── */
  const [editing, setEditing] = useState(false);
  /** 편집을 연 때의 설명 - 편집 중에는 이것을 편집기에 둬 다른 팀원의 저장이 쓰던 글을 덮지 않게 */
  const [editBase, setEditBase] = useState(task.description);
  /** 편집기가 내보낸 마지막 글 - 아직 등록 전 */
  const pending = useRef<string | null>(null);
  /** 편집 중인가 - 등록 · 취소 뒤 편집기가 닫히며 늦게 내보내는 글은 받지 않는다 */
  const writing = useRef(false);
  /** 편집기에서 무엇이든 고쳤는가 - 고치지 않았으면 등록 · 떠날 때 저장하지 않는다(정리만 된 글을 고친 것으로 보지 않게) */
  const dirty = useRef(false);
  const editorRef = useRef<Editor | null>(null);
  /** 지금 편집기의 글 - 막 친 글(0.25초 안)까지 */
  const currentDesc = () => {
    const ed = editorRef.current;
    if (ed && !ed.isDestroyed) {
      try {
        return docToMd(ed.getJSON());
      } catch { /* 아래 값으로 */ }
    }
    return pending.current;
  };
  const startEdit = () => {
    pending.current = null;
    writing.current = true;
    dirty.current = false;
    setEditBase(task.description);
    setEditing(true);
  };
  const saveDesc = () => {
    const md = currentDesc();
    if (dirty.current && md !== null && md !== task.description) onUpdate({ description: md });
    pending.current = null;
    writing.current = false;
    dirty.current = false;
    setEditing(false);
  };
  const cancelDesc = async () => {
    const md = currentDesc();
    if (dirty.current && md !== null && md !== editBase) {
      const yes = await confirm({ title: '쓰던 설명을 버릴까요?', body: '등록하지 않은 내용이 지워지고 처음 설명으로 돌아갑니다.', ok: '버리기', cancel: '계속 쓰기', tone: 'danger' });
      if (!yes) return;
    }
    pending.current = null;
    writing.current = false;
    dirty.current = false;
    setEditing(false);
  };
  /* 다른 업무로 넘어가거나 페이지를 닫으면 등록하지 않은 글을 그 업무에 등록하고 편집을 닫는다 */
  useEffect(() => {
    const up = onUpdate;
    const base = task.description;
    return () => {
      if (!writing.current || !dirty.current) return;
      writing.current = false;
      // 편집기는 이미 닫혔을 수 있다 - 그때는 마지막으로 내보낸 글
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const ed = editorRef.current;
      let md = pending.current;
      if (ed && !ed.isDestroyed) {
        try { md = docToMd(ed.getJSON()); } catch { /* pending 그대로 */ }
      }
      if (md !== null && md !== base) up({ description: md });
      pending.current = null;
    };
    // 업무가 바뀔 때만 - 그 업무의 저장 함수를 들고 있는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id]);
  useEffect(() => {
    setEditing(false);
    dirty.current = false;
  }, [task.id]);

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
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const titleFor = useRef(task.id);
  /* 제목 칸 높이 = 글 높이(줄이 늘거나 화면을 돌리면 다시) */
  useLayoutEffect(() => {
    const fit = () => {
      const el = titleRef.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
    };
    fit();
    void document.fonts?.ready.then(fit);
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [title]);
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
    assignees: task.assignees ?? [],
    start: task.start,
    due: task.due,
    dueTime: task.dueTime ?? null,
    labels: task.labels,
    parentId: task.parentId ?? null,
    private: !!task.private,
    refs: task.refs ?? [],
  };

  /** 상태 · 담당 · 날짜 칸 - 넓은 화면은 오른쪽 칸, 휴대폰은 창 */
  const info = (
    <>
      {/* 다른 작업으로 넘어가면 칸 상태(연 시간 칸 · 치던 라벨)를 새로 */}
      <Fields key={task.id} draft={draft} set={(p) => onUpdate(p as Partial<Task>)} knownLabels={knownLabels} parents={parents}
        privacy={extras ? { me: extras.me, can: task.owner === extras.me } : undefined} times={times} crew={crew} />

      <dl className="mt-6 grid grid-cols-[96px_minmax(0,1fr)] gap-x-4 gap-y-2.5 border-t border-tm-line pt-[18px] text-[14.5px] leading-[1.6]">
        {/* 휴대폰은 바로 위 고르는 칸과 겹치므로 날짜만 */}
        {!phone && (
          <>
        <dt className="font-bold text-tm-sub">책임자</dt>
        <dd className="flex min-w-0 items-center gap-2 text-tm-ink">
          <Avatar id={task.assignee} size={22} />
          {owner?.name ?? '없음'}
        </dd>
        {crew && (
          <>
            <dt className="font-bold text-tm-sub">담당자</dt>
            <dd className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-tm-ink">
              {(task.assignees ?? []).length ? (task.assignees ?? []).map((id) => (
                <span key={id} className="inline-flex items-center gap-1.5">
                  <Avatar id={id} size={22} />
                  {members.find((m) => m.id === id)?.name ?? '알 수 없는 팀원'}
                </span>
              )) : '없음'}
            </dd>
          </>
        )}
          </>
        )}
        <dt className="font-bold text-tm-sub">만든 날</dt>
        <dd className="tabular-nums text-tm-ink">{localDay(task.createdAt)}</dd>
        <dt className="font-bold text-tm-sub">마지막 수정</dt>
        <dd className="tabular-nums text-tm-ink">{localDay(task.updatedAt)}</dd>
      </dl>
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-task-page={task.id}>
      {/* 휴대폰 - 돌아가기 · 번호는 위 띠에, 링크 복사 · 삭제는 ⋯ 에 */}
      <PhoneHead title={task.key} back={{ label: `${backLabel} 목록으로`, go: onClose }}
        tools={<MoreMenu label="업무 메뉴" items={[
          { label: '링크 복사', onSelect: copyLink },
          { label: '업무 정보 고치기', onSelect: () => setInfoOpen(true) },
          { label: '업무 삭제', danger: true, sep: true, onSelect: () => void remove() },
        ]} />} />
      {phone && unsaved && (
        <p className="mb-3 flex items-center gap-2 rounded-tm-sm bg-tm-red-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-tm-red-deep">
          <i className="h-2 w-2 rounded-full bg-tm-red" aria-hidden />저장하지 못한 변경이 있습니다
        </p>
      )}

      {/* ── 머리 - 돌아가기 · 번호 · 영역 · 저장 상태 ── */}
      {!phone && (
      <div className="mb-4 flex flex-none flex-wrap items-center gap-x-2.5 gap-y-2 max-[720px]:mb-3">
        <button type="button" onClick={onClose} className={tmGhostBtn} title="목록으로 (Esc)">
          <IconArrow dir="left" />
          <span className="max-w-[16ch] truncate max-[720px]:sr-only">{backLabel}</span>
          <span aria-hidden className="hidden max-[720px]:inline max-[360px]:hidden">목록</span>
        </button>
        <PriorityDot p={task.priority} />
        <span className="text-[17px] font-extrabold tabular-nums text-tm-deep">{task.key}</span>
        {/* 휴대폰: 첫 줄은 돌아가기 · 번호 · 단추, 알약들은 둘째 줄로 모은다 */}
        <span className="contents max-[720px]:order-1 max-[720px]:flex max-[720px]:basis-full max-[720px]:flex-wrap max-[720px]:items-center max-[720px]:gap-x-2 max-[720px]:gap-y-1.5">
        <DomainChip id={task.domain} />
        <StatusPill s={task.status} />
        {level !== null && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-tm-bg py-0.5 pl-1 pr-2.5 text-[12.5px] font-bold text-tm-sub ring-1 ring-inset ring-tm-line">
            <LevelIcon level={level} size={16} />
            {DEPTH_LABEL[level]}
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
            className="grid min-h-[30px] place-items-center rounded-lg px-1.5 [@media(pointer:coarse)]:min-h-11 transition-colors duration-150 hover:bg-tm-tint">
            <SubCount done={kidDone} total={kids.length} />
          </button>
        )}
        </span>
        {/* 좁은 화면에서는 자리를 아끼되, 저장하지 못했다는 알림은 늘 보인다 */}
        <span className={`ml-auto inline-flex items-center gap-2 text-[13px] font-semibold text-tm-sub ${unsaved ? 'max-[720px]:order-1 max-[720px]:ml-0 max-[720px]:basis-full' : 'max-[900px]:hidden'}`}>
          <i className={`h-2 w-2 rounded-full ${unsaved ? 'bg-tm-red' : editing ? 'bg-tm-warn' : 'bg-tm-ok'}`} aria-hidden />
          {unsaved ? '저장하지 못한 변경이 있습니다' : editing ? '설명은 등록을 눌러야 저장됩니다' : '고치면 바로 저장됩니다'}
        </span>
        <span className="flex flex-none items-center gap-2 max-[900px]:ml-auto">
          <button type="button" onClick={copyLink} aria-label="링크 복사" className={tmGhostBtn}>링크<span className="max-[360px]:hidden">복사</span></button>
          <button type="button" onClick={() => void remove()} className={tmGhostDanger}>삭제</button>
        </span>
      </div>
      )}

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
                        <LevelIcon level={Math.min(i, TASK_DEPTH_MAX - 1) as TaskLevel} size={15} className="mr-1 align-[-2px]" />
                        <span className="sr-only">{DEPTH_LABEL[Math.min(i, TASK_DEPTH_MAX - 1)]} </span>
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
              {/* 긴 제목은 줄을 바꿔 다 보인다 - 한 줄 입력칸이면 휴대폰에서 앞부분만 보였다. 줄바꿈 글자는 넣지 않는다 */}
              <textarea id="tm-edit-title" ref={titleRef} rows={1}
                className={`${tmFieldBase} block w-full resize-none overflow-hidden border-transparent bg-transparent px-2 py-1.5 text-[26px] font-extrabold leading-[1.35] tracking-[-0.01em] text-tm-deep
                            hover:border-tm-line max-[720px]:text-[21px]`}
                placeholder="제목"
                aria-invalid={!title.trim() || undefined}
                aria-describedby={title.trim() ? undefined : 'tm-edit-title-hint'}
                value={title}
                onFocus={() => { titleFocused.current = true; }}
                onChange={(e) => {
                  const v = e.target.value.replace(/\s*\n\s*/g, ' ');
                  setTitle(v);
                  if (v.trim()) onUpdate({ title: v });
                }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur(); } }}
                onBlur={() => { titleFocused.current = false; setTitle(task.title); }} />
              </div>
              {!title.trim() && (
                <p id="tm-edit-title-hint" className="mt-1 text-[13.5px] font-semibold leading-[1.5] text-tm-red-deep">
                  제목은 비워 둘 수 없습니다. 칸을 떠나면 마지막으로 저장된 제목으로 돌아갑니다.
                </p>
              )}

              {/* 휴대폰 - 상태 · 책임자 · 마감 · 우선순위를 제목 바로 아래에. 누르면 고치는 창이 올라온다 */}
              {phone && (
                <button type="button" onClick={() => setInfoOpen(true)} aria-haspopup="dialog" aria-label="업무 정보 고치기"
                  className="tm-press mt-3 block w-full rounded-tm-sm bg-[var(--tm-fill)] px-4 py-3.5 text-left">
                  <span className="grid grid-cols-2 gap-x-4 gap-y-3.5">
                    {([
                      ['상태', <StatusPill key="s" s={task.status} />],
                      ['마감', task.due ? <DueBadge key="d" due={task.due} time={task.dueTime} done={task.status === 'done'} /> : <span key="d" className="text-tm-sub">없음</span>],
                      ['책임자', <span key="o" className="flex min-w-0 items-center gap-1.5"><Avatar id={task.assignee} size={22} /><span className="truncate">{owner?.name ?? '없음'}</span></span>],
                      ['우선순위', <span key="p" className="flex items-center gap-1.5"><PriorityDot p={task.priority} />{priorityLabel(task.priority)}</span>],
                    ] as const).map(([k, v]) => (
                      <span key={k} className="flex min-w-0 flex-col gap-1">
                        <span className="text-[12.5px] font-semibold text-tm-sub">{k}</span>
                        <span className="flex min-h-[26px] min-w-0 items-center text-[15px] font-semibold text-tm-ink">{v}</span>
                      </span>
                    ))}
                  </span>
                  <span className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-tm-line pt-3">
                    <DomainChip id={task.domain} />
                    {level !== null && <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-tm-sub"><LevelIcon level={level} size={15} />{DEPTH_LABEL[level]}</span>}
                    {task.private && <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-tm-sub"><IconLock size={13} />나만 보기</span>}
                    {family && kids.length > 0 && <SubCount done={kidDone} total={kids.length} />}
                    <span className="ml-auto inline-flex items-center gap-0.5 text-[13.5px] font-bold text-tm-blue">모두 보기<span className="-rotate-90" aria-hidden><IconChevron size={14} /></span></span>
                  </span>
                </button>
              )}

              <div className="mt-5 mb-3 flex items-center gap-2">
                <h2 className={`${sectionHead} !mb-0`}>설명</h2>
                {editing ? (
                  <span className="ml-auto flex flex-none items-center gap-2">
                    <button type="button" onClick={() => void cancelDesc()} className={tmBtn}>취소</button>
                    <button type="button" onClick={saveDesc} className={tmBtnPrimary} title="Ctrl+Enter">등록</button>
                  </span>
                ) : (
                  <button type="button" onClick={startEdit} className={`${tmGhostBtn} ml-auto`}>
                    {task.description.trim() ? '수정' : '설명 쓰기'}
                  </button>
                )}
              </div>
              {editing ? (
                <>
                  {/* 쓰는 상태 - 파란 테두리 상자. Ctrl+Enter 로 등록 */}
                  <div className="min-h-[260px] rounded-tm-sm border-2 border-tm-blue bg-tm-card px-6 py-5 max-[720px]:min-h-[180px] max-[720px]:px-3.5 max-[720px]:py-3.5"
                    onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); saveDesc(); } }}>
                    <DocEditor key={`${task.id}:edit`} body={editBase} editable refs={refs} autoFocus editorRef={editorRef}
                      onChange={(md) => { if (writing.current) pending.current = md; }}
                      onPending={(p) => { if (p) dirty.current = true; }}
                      upload={upload} allowData={!isRemote}
                      onNotice={(text) => extras?.onNotice?.(text)} />
                  </div>
                  <p className="mt-2 text-[13px] leading-[1.6] text-tm-sub">
                    그림은 붙여 넣거나 끌어다 놓습니다. / 를 누르면 표 · 체크 목록 · 그림 같은 것을 넣는 메뉴가 열리고, [[ 를 치면 위키 문서나 다른 작업을 겁니다.
                    다 쓰면 등록(Ctrl+Enter)을 누르세요.
                  </p>
                </>
              ) : task.description.trim() ? (
                /* 읽는 상태 - 테두리 없이 꾸민 그대로. 체크 목록은 여기서도 누를 수 있다 */
                <div className="min-h-[60px] px-0.5">
                  <DocEditor key={`${task.id}:view`} body={task.description} editable={false} checkable refs={refs}
                    onChange={(md) => onUpdate({ description: md })}
                    upload={upload} allowData={!isRemote}
                    onNotice={(text) => extras?.onNotice?.(text)} />
                </div>
              ) : (
                <button type="button" onClick={startEdit}
                  className="flex w-full flex-col items-center gap-1 rounded-tm-sm border-2 border-dashed border-tm-edge/60 px-4 py-8 text-center
                             transition-colors duration-150 hover:border-tm-blue hover:bg-tm-tint">
                  <span className="text-[14.5px] font-bold text-tm-blue">설명 쓰기</span>
                  <span className="text-[13px] text-tm-sub">배경, 완료 조건, 그림 · 표 · 체크 목록을 적습니다</span>
                </button>
              )}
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
          {!phone && (
          <aside aria-label="업무 정보" className={`${tmCard} px-6 py-6 min-[1180px]:sticky min-[1180px]:top-0 max-[720px]:px-4 max-[720px]:py-4`}>
            <p className={`${tmLabel} !mb-4 text-[15px] font-extrabold text-tm-deep`}>업무 정보</p>
            {info}
          </aside>
          )}
        </div>
      </div>
      {phone && infoOpen && (
        <Modal title="업무 정보" sub="고치면 바로 저장됩니다" onClose={() => setInfoOpen(false)}
          foot={<button type="button" onClick={() => setInfoOpen(false)} className={tmBtnPrimary}>완료</button>}>
          {info}
        </Modal>
      )}
      {confirmNode}
    </div>
  );
}
