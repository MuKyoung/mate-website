'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  DEPTH_LABEL, PRIORITIES, STATUSES, TASK_DEPTH_MAX, ancestorsOf, depthOf, heightOf, statusLabel, tagToAdd,
  type Doc, type DomainKey, type Priority, type Status, type Task, type TaskRef,
} from './types';
import { TaskRefs } from './TaskRefs';
import { TaskTreeSelect } from './TaskTree';
import { assignable, useMembers } from './members';
import { useDomains } from './domainStore';
import {
  Avatar, IconClose, IconLock, LevelIcon, Modal, People, STATUS_STYLE,
  tmBtn, tmBtnPrimary, tmCallout, tmGhostBtn, tmIconBtnSm, tmInput, tmLabel, tmSelect, tmTab, tmTextarea,
  useConfirm, type Confirm,
} from './ui';

/* ── 폼 입력 ──────────────────────────────────────── */

interface Draft {
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  domain: DomainKey;
  /** 책임자 - 한 사람 */
  assignee: string | null;
  /** 담당자 - 여럿 */
  assignees: string[];
  start: string | null;
  due: string | null;
  /** 마감 시각 HH:MM - 없으면 그날 안 */
  dueTime: string | null;
  labels: string[];
  /** 상위 업무(Task.id) - 없으면 맨 위 업무 */
  parentId: string | null;
  /** 나만 보기 - 만든 사람만 본다 */
  private: boolean;
  /** 참고자료 */
  refs: TaskRef[];
}

const emptyDraft = (status: Status, domain: DomainKey): Draft => ({
  title: '',
  description: '',
  status,
  priority: 'normal',
  domain,
  assignee: null,
  assignees: [],
  start: null,
  due: null,
  dueTime: null,
  labels: [],
  parentId: null,
  private: false,
  refs: [],
});

/** 나만 보기 · 참고자료를 다루는 데 필요한 것 - 주지 않으면(Supabase 에 그 칸이 아직 없을 때) 그 칸들을 숨긴다 */
export interface Extras {
  /** 지금 쓰는 사람(Member.id) */
  me: string;
  /** 위키 문서 - 참고자료 고르기 · 지금 제목 */
  docs: Doc[];
  /** 위키 문서를 연다 */
  onOpenDoc?(id: string): void;
  onNotice?(text: string): void;
}

/** 상위 · 하위 업무를 다루는 데 필요한 것 - 주지 않으면(Supabase 에 상위 업무 칸이 아직 없을 때) 그 칸들을 숨긴다 */
export interface Family {
  /** 모든 작업 */
  tasks: Task[];
  /** 다른 작업을 이 창에 연다 */
  open(id: string): void;
  /** 다른 작업을 고친다 - 하위 업무 잇기 · 빼기 · 완료 */
  update(id: string, patch: Partial<Task>): void;
  /** 이 작업 아래에 새 하위 업무를 만든다 */
  create(title: string): void;
  /** 새 하위 업무 제목 앞에 저절로 붙을 키워드('JM)') - 설정에서 껐거나 붙일 것이 없으면 null */
  tagFor?(title: string): string | null;
}

/* 날짜 칸에 연도를 치는 동안에는 0002-, 0020- 같은 값이 잠깐 들어온다 - 그때는 다른 날짜를 옮기지 않는다 */
const settled = (v: string) => v >= '1000';

/** 세종 관리자 수정 창의 칸 배치 - 두 줄씩, 좁은 화면에서는 한 줄 */
export function Fields({ draft, set, knownLabels = [], parents, privacy, times, crew }: {
  draft: Draft;
  set: (p: Partial<Draft>) => void;
  /** 담당자 여럿 칸 - 거짓이면(그 칸이 없는 DB) 책임자 한 사람만 고른다 */
  crew?: boolean;
  /** 마감 시각 칸 - 거짓이면(그 칸이 없는 DB) 숨긴다 */
  times?: boolean;
  /** 다른 작업에 이미 쓰인 라벨 - 라벨 칸의 추천 목록 */
  knownLabels?: string[];
  /** 상위 업무로 고를 수 있는 작업(자기 자신 · 자기 하위 업무는 뺀 것) - 주지 않으면 상위 업무 칸을 숨긴다 */
  parents?: Task[];
  /** 공개 범위 칸 - 주지 않으면(그 칸이 없는 DB) 숨긴다. can 이 거짓이면(남이 만든 작업) 바꿀 수 없다 */
  privacy?: { me: string; can: boolean };
}) {
  const [labelInput, setLabelInput] = useState('');
  /** '시간 정하기'를 눌러 시간 칸을 열었는가(아직 고르기 전) */
  const [timeOpen, setTimeOpen] = useState(false);
  /** 거꾸로 된 기간을 막으려고 옮긴 쪽 */
  const [moved, setMoved] = useState<'start' | 'due' | null>(null);
  const members = useMembers();
  const people = assignable(members, draft.assignee);
  /* 담당자 고르기 - 이미 고른 사람은 목록에서 빼고, 고른 사람은 칩으로 보인다(그사이 비활성이 된 사람도) */
  const crewPick = assignable(members, null).filter((m) => !draft.assignees.includes(m.id));
  const crewName = (id: string) => members.find((m) => m.id === id)?.name ?? '알 수 없는 팀원';
  const domains = useDomains();
  /* 개인 영역 - 그 영역의 작업은 늘 나만 보기(나만 보기 칸이 있는 DB 에서만). 남이 만든 작업은 개인 영역으로 옮기지 못한다 */
  const personal = !!privacy && domains.find((d) => d.id === draft.domain)?.personal === true;
  const setDomain = (id: DomainKey) => {
    const to = domains.find((d) => d.id === id);
    set(privacy && to?.personal ? { domain: id, private: true, assignee: privacy.me, assignees: [] } : { domain: id });
  };
  const listId = useId();
  const suggest = knownLabels.filter((l) => !draft.labels.includes(l));

  const addLabel = () => {
    const v = labelInput.trim();
    if (!v || draft.labels.includes(v)) return setLabelInput('');
    set({ labels: [...draft.labels, v] });
    setLabelInput('');
  };

  /* 시작일이 마감일을 넘어가면 다른 쪽을 같은 날로 맞춘다.
     날짜는 한 자리 칠 때마다 들어온다(18일을 치면 1일이 먼저 온다). 그래서 다른 쪽을 옮겼으면 옮기기 전 날짜를
     칸을 떠날 때까지 들고 있다가, 뒤이어 들어온 날짜와 맞으면 그 날짜로 되돌린다 */
  const before = useRef<{ field: 'start' | 'due'; other: string } | null>(null);
  const setStart = (v: string | null) => {
    const held = before.current?.field === 'start' ? before.current.other : null;
    const due = held ?? draft.due;
    const flip = !!(v && due && settled(v) && v > due);
    if (flip && !held && draft.due) before.current = { field: 'start', other: draft.due };
    const nextDue = flip ? v : due;
    set(nextDue === draft.due ? { start: v } : { start: v, due: nextDue });
    setMoved(flip ? 'due' : null);
  };
  const setDue = (v: string | null) => {
    const held = before.current?.field === 'due' ? before.current.other : null;
    const start = held ?? draft.start;
    const flip = !!(v && start && settled(v) && v < start);
    if (flip && !held && draft.start) before.current = { field: 'due', other: draft.start };
    const nextStart = flip ? v : start;
    // 마감일을 지우면 마감 시각도 함께 비운다(시간만 남지 않게)
    const time = !v && draft.dueTime ? { dueTime: null } : {};
    if (!v) setTimeOpen(false);
    set(nextStart === draft.start ? { due: v, ...time } : { due: v, start: nextStart, ...time });
    setMoved(flip ? 'start' : null);
  };
  const release = () => { before.current = null; };

  const badRange = !!(draft.start && draft.due && draft.start > draft.due);

  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-[18px] max-[480px]:grid-cols-1">
      {privacy && (
        <div className="col-span-full">
          <p className={tmLabel} id="tm-privacy-head">공개 범위</p>
          <div role="group" aria-labelledby="tm-privacy-head" className="flex flex-wrap gap-1.5">
            {([false, true] as const).map((v) => (
              <button key={String(v)} type="button"
                disabled={(!privacy.can || (personal && !v)) && draft.private !== v}
                onClick={() => set(v ? { private: true, assignee: privacy.me, assignees: [] } : { private: false })}
                className={`${tmTab} inline-flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50`} aria-pressed={draft.private === v}>
                {v && <IconLock />}
                {v ? '나만 보기' : '팀 공개'}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[13px] leading-[1.5] text-tm-sub">
            {personal ? '개인 영역의 작업은 늘 나에게만 보입니다. 팀에 보이려면 영역을 바꿔 주세요.' : draft.private
              ? '나에게만 보입니다. 팀원 화면 · 캘린더 · 주간보고에는 나오지 않습니다.'
              : privacy.can ? '팀원 모두가 봅니다. 혼자 기록할 개발 메모 같은 것은 나만 보기로 두세요.' : '나만 보기는 작업을 만든 사람만 바꿀 수 있습니다.'}
          </p>
        </div>
      )}
      <div>
        <label className={tmLabel} htmlFor="tm-status">상태</label>
        <select id="tm-status" className={`${tmSelect} w-full`}
          value={draft.status} onChange={(e) => set({ status: e.target.value as Status })}>
          {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </div>
      <div>
        <label className={tmLabel} htmlFor="tm-priority">우선순위</label>
        <select id="tm-priority" className={`${tmSelect} w-full`}
          value={draft.priority} onChange={(e) => set({ priority: e.target.value as Priority })}>
          {PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </div>
      <div>
        <label className={tmLabel} htmlFor="tm-domain">영역</label>
        <select id="tm-domain" className={`${tmSelect} w-full`}
          value={draft.domain} onChange={(e) => setDomain(e.target.value)}>
          {domains.map((d) => (
            <option key={d.id} value={d.id} disabled={!!privacy && !!d.personal && !privacy.can && d.id !== draft.domain}>
              {d.label}{d.personal ? ' (개인)' : ''}
            </option>
          ))}
          {/* 방금 지워진 영역 - 고르기 칸이 엉뚱한 영역을 보이지 않게 */}
          {!domains.some((d) => d.id === draft.domain) && <option value={draft.domain} disabled>영역 없음</option>}
        </select>
      </div>
      <div>
        <label className={tmLabel} htmlFor="tm-assignee">책임자</label>
        {/* 나만 보기 작업은 남이 볼 수 없어 책임자도 나 */}
        <select id="tm-assignee" className={`${tmSelect} w-full`} disabled={draft.private}
          value={draft.assignee ?? ''} onChange={(e) => set({ assignee: e.target.value || null })}>
          <option value="">없음</option>
          {people.map((m) => <option key={m.id} value={m.id}>{m.role ? `${m.name} · ${m.role}` : m.name}</option>)}
        </select>
      </div>

      {/* 담당자 - 실제로 맡아 하는 사람들. 고른 사람은 칩(누르면 빠짐), 더하기는 고르기 칸 */}
      {crew && (
        <div className="col-span-full">
          <label className={tmLabel} htmlFor="tm-crew">담당자</label>
          {draft.assignees.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {draft.assignees.map((id) => (
                <button key={id} type="button" aria-label={`담당자에서 ${crewName(id)} 빼기`} disabled={draft.private}
                  onClick={() => set({ assignees: draft.assignees.filter((x) => x !== id) })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-tm-tint pl-1 pr-2.5 text-[13px] font-bold text-tm-deep
                             transition-colors duration-150 hover:bg-tm-red-tint hover:text-tm-red-deep disabled:opacity-60 [@media(pointer:coarse)]:h-10">
                  <Avatar id={id} size={24} />
                  {crewName(id)}
                  <IconClose size={13} />
                </button>
              ))}
            </div>
          )}
          <select id="tm-crew" className={`${tmSelect} w-full`} disabled={draft.private || crewPick.length === 0}
            value="" onChange={(e) => { if (e.target.value) set({ assignees: [...draft.assignees, e.target.value] }); }}>
            <option value="">{crewPick.length ? '+ 담당자 더하기' : '모두 골랐습니다'}</option>
            {crewPick.map((m) => <option key={m.id} value={m.id}>{m.role ? `${m.name} · ${m.role}` : m.name}</option>)}
          </select>
          <p className="mt-1.5 text-[13px] leading-[1.5] text-tm-sub">
            {draft.private ? '나만 보기 업무는 나 혼자 맡습니다.' : '책임자는 한 사람, 담당자는 여럿 고를 수 있습니다. 둘 다 그 사람의 내 작업에 나옵니다.'}
          </p>
        </div>
      )}

      <div>
        <label className={tmLabel} htmlFor="tm-start">시작일</label>
        <input id="tm-start" type="date" className={tmInput} aria-invalid={badRange || undefined}
          value={draft.start ?? ''} onChange={(e) => setStart(e.target.value || null)} onBlur={release} />
      </div>
      <div>
        <label className={tmLabel} htmlFor="tm-due">마감일</label>
        <input id="tm-due" type="date" className={tmInput} aria-invalid={badRange || undefined}
          value={draft.due ?? ''} onChange={(e) => setDue(e.target.value || null)} onBlur={release} />
        {/* 마감 시각 - 회의처럼 시간이 정해진 일만. 마감일을 고른 뒤에 연다 */}
        {times && draft.due && (draft.dueTime || timeOpen ? (
          <div className="mt-2 flex items-center gap-2">
            <input id="tm-due-time" type="time" aria-label="마감 시각" className={`${tmInput} min-w-0`}
              autoFocus={timeOpen && !draft.dueTime}
              value={draft.dueTime ?? ''} onChange={(e) => set({ dueTime: e.target.value || null })} />
            <button type="button" onClick={() => { set({ dueTime: null }); setTimeOpen(false); }}
              aria-label="마감 시각 빼기" title="시간 빼기" className={`${tmIconBtnSm} flex-none`}>
              <IconClose size={15} />
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setTimeOpen(true)}
            className="mt-1.5 inline-flex min-h-[32px] items-center rounded-tm-sm px-1 text-[13.5px] font-semibold text-tm-blue hover:underline [@media(pointer:coarse)]:min-h-11">
            + 시간 정하기
          </button>
        ))}
      </div>
      {badRange ? (
        <p className="col-span-full -mt-2 text-[13.5px] font-semibold leading-[1.5] text-tm-red-deep">
          시작일이 마감일보다 늦습니다. 둘 중 한 날짜를 다시 고르면 맞춰집니다.
        </p>
      ) : moved && (
        <p role="status" className="col-span-full -mt-2 text-[13.5px] font-semibold leading-[1.5] text-tm-sub">
          {moved === 'due' ? '마감일을 시작일과 같은 날로 옮겼습니다.' : '시작일을 마감일과 같은 날로 옮겼습니다.'}
        </p>
      )}

      <div className="col-span-full">
        <label className={tmLabel} htmlFor="tm-label">라벨</label>
        <div className="flex items-center gap-2">
          {/* 치다가 칸을 떠나면(만들기 · 닫기를 눌러도) 그대로 붙인다 */}
          <input id="tm-label" className={tmInput} placeholder="입력 후 Enter"
            list={suggest.length ? listId : undefined}
            value={labelInput}
            onChange={(e) => setLabelInput(e.target.value)}
            onBlur={addLabel}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addLabel(); } }} />
          {suggest.length > 0 && (
            <datalist id={listId}>
              {suggest.map((l) => <option key={l} value={l} />)}
            </datalist>
          )}
          <button type="button" onClick={addLabel} className={`${tmBtn} flex-none`}>
            추가
          </button>
        </div>
        {draft.labels.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {draft.labels.map((l) => (
              <button key={l} type="button" aria-label={`${l} 라벨 빼기`}
                onClick={() => set({ labels: draft.labels.filter((x) => x !== l) })}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-tm-tint pl-3 pr-2.5 text-[13px] font-bold text-tm-deep
                           transition-colors duration-150 hover:bg-tm-red-tint hover:text-tm-red-deep [@media(pointer:coarse)]:h-10">
                {l}
                <IconClose size={13} />
              </button>
            ))}
          </div>
        )}
      </div>

      {parents && (
        <div className="col-span-full">
          <label className={tmLabel} htmlFor="tm-parent">상위 업무</label>
          {/* 지운 작업을 가리키고 있으면 '없음'으로 보인다 - 고르면 그 칸도 비운다 */}
          <TaskTreeSelect id="tm-parent" tasks={parents}
            value={draft.parentId && parents.some((t) => t.id === draft.parentId) ? draft.parentId : null}
            onChange={(v) => set({ parentId: v })}
            placeholder="없음 (맨 위 업무)" noneLabel="없음 (맨 위 업무)" />
        </div>
      )}
    </div>
  );
}

/* ── 새 작업 ──────────────────────────────────────── */

export function NewTaskDialog({
  defaultStatus, defaultDomain, defaultAssignee = null, defaultDue, knownLabels, tasks, extras, times, crew, autoTag, onCreate, onClose,
}: {
  /** 제목 앞에 영역 키워드를 저절로 붙이는가(설정) - 붙을 키워드를 제목 칸 앞에 미리 보인다. 붙이는 일은 onCreate 쪽에서 */
  autoTag?: boolean;
  /** 마감 시각 칸을 보일까(그 칸이 있는 DB) */
  times?: boolean;
  /** 담당자 여럿 칸을 보일까(그 칸이 있는 DB) */
  crew?: boolean;
  defaultStatus: Status;
  defaultDomain: DomainKey;
  /** 책임자 처음 값 - 보통 나, 담당자로 걸러 보는 중이면 그 사람 */
  defaultAssignee?: string | null;
  /** 나만 보기 · 참고자료 - 주지 않으면 그 칸들을 숨긴다 */
  extras?: Extras;
  /** 캘린더에서 날짜를 눌러 들어온 경우 미리 채운다 */
  defaultDue?: string | null;
  /** 이미 쓰인 라벨 - 라벨 칸 추천 목록 */
  knownLabels?: string[];
  /** 상위 업무로 고를 수 있는 작업 - 주지 않으면 상위 업무 칸을 숨긴다 */
  tasks?: Task[];
  onCreate(d: Draft): void;
  onClose(): void;
}) {
  const domains = useDomains();
  const [draft, setDraft] = useState<Draft>(() => ({
    ...emptyDraft(defaultStatus, defaultDomain), assignee: defaultAssignee, due: defaultDue ?? null,
    // 개인 영역에서 만들면 처음부터 나만 보기 · 책임자 나
    ...(extras && domains.find((d) => d.id === defaultDomain)?.personal ? { private: true, assignee: extras.me } : {}),
  }));
  /* 상위 업무로 고를 수 있는 것 - 세 층(에픽 · 태스크 · 서브태스크)까지라 맨 아래 층의 작업은 뺀다 */
  const parents = useMemo(() => {
    if (!tasks) return undefined;
    const byId = new Map(tasks.map((t) => [t.id, t]));
    return tasks.filter((t) => depthOf(t, byId) < TASK_DEPTH_MAX);
  }, [tasks]);
  const titleRef = useRef<HTMLInputElement>(null);
  const formId = useId();
  const tag = autoTag ? tagToAdd(draft.title, domains.find((d) => d.id === draft.domain)) : null;
  const [confirm, confirmNode] = useConfirm();

  useEffect(() => { titleRef.current?.focus(); }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.title.trim()) return;
    onCreate({ ...draft, title: draft.title.trim() });
  };

  /* 적은 제목 · 설명이 있으면 묻고 닫는다. 미리 채운 상태 · 마감일은 적은 것으로 보지 않는다 */
  const tryClose = async () => {
    if (!draft.title.trim() && !draft.description.trim() && !draft.refs.length) return onClose();
    const yes = await confirm({
      title: '작성 중인 작업을 버릴까요?',
      body: '지금까지 적은 내용이 지워집니다.',
      ok: '버리기',
      cancel: '계속 쓰기',
      tone: 'danger',
    });
    if (yes) onClose();
  };

  return (
    <>
      <Modal
        title="새 작업"
        onClose={() => void tryClose()}
        foot={
          <>
            <span className="flex-1" />
            <button type="button" onClick={() => void tryClose()} className={tmBtn}>
              취소
            </button>
            <button type="submit" form={formId} disabled={!draft.title.trim()} className={tmBtnPrimary}>
              만들기
            </button>
          </>
        }
      >
        <form id={formId} onSubmit={submit} className="flex flex-col gap-[18px]">
          <div>
            <label className={tmLabel} htmlFor="tm-title">
              제목 <b className="text-[12.5px] font-bold text-tm-red">필수</b>
            </label>
            <div className="flex items-center gap-2">
              {tag && (
                <b title="설정에서 끌 수 있습니다" className="grid h-12 flex-none place-items-center rounded-tm-sm bg-tm-tint px-3 text-[15px] font-bold text-tm-deep">
                  {tag}<span className="sr-only"> 만들 때 제목 앞에 붙습니다</span>
                </b>
              )}
              <input id="tm-title" ref={titleRef} className={`${tmInput} min-w-0`} required
                placeholder="무엇을 해야 하나요?"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </div>
          </div>
          <div>
            <label className={tmLabel} htmlFor="tm-desc">
              설명 <em className="text-[12.5px] font-medium not-italic text-tm-sub">선택</em>
            </label>
            <textarea id="tm-desc" rows={3} className={tmTextarea}
              placeholder="배경, 완료 조건, 참고 링크"
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            <p className="mt-1.5 text-[13px] leading-[1.5] text-tm-sub">
              만들면 업무 페이지가 열립니다. 그림 · 표 · 체크 목록은 거기서 넣습니다.
            </p>
          </div>
          {extras && (
            <TaskRefs idPrefix="tm-new-ref" refs={draft.refs} docs={extras.docs} onNotice={extras.onNotice}
              onChange={(refs) => setDraft((d) => ({ ...d, refs }))} />
          )}
          <Fields draft={draft} set={(p) => setDraft((d) => ({ ...d, ...p }))} knownLabels={knownLabels} parents={parents}
            privacy={extras ? { me: extras.me, can: true } : undefined} times={times} crew={crew} />
        </form>
      </Modal>
      {confirmNode}
    </>
  );
}

/* ── 하위 업무 ────────────────────────────────────────
   진행 막대 · 목록(체크로 완료) · 바로 만들기 · 이미 있는 작업 잇기.
   상태는 저절로 바꾸지 않는다 - 하위가 모두 끝났거나, 이 업무를 끝냈는데 하위가 남았을 때 한 번에 맞추는 단추만 보인다 */

export function Subtasks({ task, family, confirm }: { task: Task; family: Family; confirm: Confirm }) {
  const [title, setTitle] = useState('');
  /* 세 층(에픽 · 태스크 · 서브태스크)까지 - 서브태스크 아래로는 더 달지 않는다 */
  const depth = useMemo(() => depthOf(task, new Map(family.tasks.map((t) => [t.id, t]))), [family.tasks, task]);
  const full = depth >= TASK_DEPTH_MAX;
  /** 이 업무 아래에 다는 것의 층 - 에픽 아래는 태스크, 태스크 아래는 서브태스크 */
  const kidLevel = Math.min(depth, TASK_DEPTH_MAX - 1) as 1 | 2;
  const kidLabel = DEPTH_LABEL[kidLevel];
  const kids = useMemo(
    () => family.tasks
      .filter((t) => t.parentId === task.id && t.id !== task.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [family.tasks, task.id],
  );
  const tag = family.tagFor?.(title) ?? null;
  const done = kids.filter((t) => t.status === 'done').length;
  const left = kids.filter((t) => t.status !== 'done');
  /* 하위로 이을 수 있는 작업 - 자기 자신, 이미 하위인 것, 자기 위의 작업(고리가 된다)은 뺀다.
     다른 작업의 하위인 것은 이 작업 아래로 옮겨 온다 */
  const linkable = useMemo(() => {
    const above = new Set(ancestorsOf(task, new Map(family.tasks.map((t) => [t.id, t]))).map((t) => t.id));
    if (full) return [];
    // 이어 붙였을 때 그 작업의 하위까지 세 층을 넘지 않는 것만
    return family.tasks.filter((t) => t.id !== task.id && t.parentId !== task.id && !above.has(t.id)
      && depth + heightOf(t.id, family.tasks) <= TASK_DEPTH_MAX);
  }, [family.tasks, task, depth, full]);

  const add = () => {
    const v = title.trim();
    if (!v) return;
    family.create(v);
    setTitle('');
  };

  const finishAll = async () => {
    const shown = left.slice(0, 6);
    const yes = await confirm({
      title: `하위 업무 ${left.length}개를 완료로 바꿀까요?`,
      body: (
        <>
          {shown.map((t) => <span key={t.id} className="block"><b>{t.key}</b> {t.title || '제목 없음'}</span>)}
          {left.length > shown.length && <span className="block text-tm-sub">외 {left.length - shown.length}개</span>}
        </>
      ),
      ok: '모두 완료',
    });
    if (yes) left.forEach((t) => family.update(t.id, { status: 'done' }));
  };

  return (
    <section aria-labelledby="tm-sub-head">
      <div className="mb-2.5 flex items-center gap-2.5">
        <h3 id="tm-sub-head" className="inline-flex items-center gap-1.5 text-[14px] font-bold text-tm-ink">
          {!full && <LevelIcon level={kidLevel} size={16} />}
          {full ? '하위 업무' : kidLabel}
        </h3>
        {kids.length > 0 && (
          <span className="text-[13px] font-semibold tabular-nums text-tm-sub">{kids.length}개 중 {done}개 완료</span>
        )}
      </div>

      {kids.length > 0 && (
        <>
          <div role="progressbar" aria-label="하위 업무 진행" aria-valuemin={0} aria-valuemax={kids.length} aria-valuenow={done}
            className="mb-3 h-1.5 overflow-hidden rounded-full bg-tm-bg ring-1 ring-inset ring-tm-line">
            <div className="h-full rounded-full bg-tm-ok transition-[width] duration-300" style={{ width: `${(done / kids.length) * 100}%` }} />
          </div>
          <ul className="mb-3 rounded-tm-sm border border-tm-line">
            {kids.map((k) => {
              const fin = k.status === 'done';
              return (
                <li key={k.id} className="flex items-center gap-1.5 border-b border-tm-line pr-1.5 last:border-0">
                  {/* 체크 상자는 작아서 둘레까지 누를 수 있게 칸을 키운다. 풀면 할 일로 돌아간다 */}
                  <label className="grid h-11 w-10 flex-none cursor-pointer place-items-center">
                    <input type="checkbox" checked={fin} aria-label={`${k.key} ${k.title} 완료`}
                      onChange={(e) => family.update(k.id, { status: e.target.checked ? 'done' : 'todo' })}
                      className="h-[18px] w-[18px] cursor-pointer accent-tm-blue" />
                  </label>
                  <button type="button" onClick={() => family.open(k.id)}
                    className="group/sub flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left">
                    <LevelIcon level={kidLevel} size={15} />
                    <span className="flex-none text-[13px] font-bold tabular-nums text-tm-sub">{k.key}</span>
                    <span className={`min-w-0 truncate text-[14.5px] font-semibold underline-offset-[3px] group-hover/sub:underline ${
                      fin ? 'text-tm-sub line-through' : 'text-tm-ink'}`}>
                      {k.title || '제목 없음'}
                    </span>
                  </button>
                  <span className={`flex-none whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-bold max-[420px]:hidden ${STATUS_STYLE[k.status].pill}`}>
                    {statusLabel(k.status)}
                  </span>
                  <People task={k} size={22} max={2} />
                  <button type="button" onClick={() => family.update(k.id, { parentId: null })}
                    aria-label={`${k.key} 하위 업무에서 빼기`} title="하위 업무에서 빼기" className={tmIconBtnSm}>
                    <IconClose size={15} />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {kids.length > 0 && left.length === 0 && task.status !== 'done' && (
        <div className={`${tmCallout} mb-3`}>
          <span className="min-w-0 flex-1">하위 업무가 모두 끝났습니다.</span>
          <button type="button" onClick={() => family.update(task.id, { status: 'done' })} className={tmGhostBtn}>
            이 업무도 완료
          </button>
        </div>
      )}
      {task.status === 'done' && left.length > 0 && (
        <div className={`${tmCallout} mb-3`}>
          <span className="min-w-0 flex-1">끝나지 않은 하위 업무가 {left.length}개 있습니다.</span>
          <button type="button" onClick={() => void finishAll()} className={tmGhostBtn}>
            모두 완료로
          </button>
        </div>
      )}

      {full ? (
        <p className="text-[13.5px] leading-[1.6] text-tm-sub">
          업무는 에픽 · 태스크 · 서브태스크 세 층까지 나눕니다. 서브태스크 아래로는 더 만들지 않습니다.
        </p>
      ) : (
      <div className="flex items-center gap-2">
        <label className="sr-only" htmlFor="tm-sub-new">새 {kidLabel} 제목</label>
        {tag && (
          <b title="설정에서 끌 수 있습니다" className="grid h-12 flex-none place-items-center rounded-tm-sm bg-tm-tint px-3 text-[15px] font-bold text-tm-deep">
            {tag}<span className="sr-only"> 만들 때 제목 앞에 붙습니다</span>
          </b>
        )}
        <input id="tm-sub-new" className={`${tmInput} min-w-0`} placeholder={`새 ${kidLabel} 제목 입력 후 Enter`}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
        <button type="button" onClick={add} disabled={!title.trim()} className={`${tmBtn} flex-none`}>
          추가
        </button>
      </div>
      )}
      {linkable.length > 0 && (
        <div className="mt-2.5">
          <label className="sr-only" htmlFor="tm-sub-link">이미 있는 작업을 하위 업무로 잇기</label>
          <TaskTreeSelect id="tm-sub-link" tasks={linkable} value={null}
            onChange={(v) => { if (v) family.update(v, { parentId: task.id }); }}
            placeholder="이미 있는 작업을 하위 업무로 잇기" />
        </div>
      )}
    </section>
  );
}

/* 상세 화면(업무 페이지)은 TaskPage.tsx - 위키 편집기를 쓰므로 작업을 열 때만 받는다 */

export type { Draft };
