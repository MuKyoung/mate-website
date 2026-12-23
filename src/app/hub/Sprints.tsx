'use client';

import { useId, useMemo, useState } from 'react';
import {
  PRIORITIES, STATUSES, descendantIds, levelOf, localToday, parentOf, statusLabel,
  type Priority, type Status, type Task,
} from './types';
import {
  SPRINT_GOAL_MAX, SPRINT_NAME_MAX, SPRINT_WEEKS, addDays, daysBetween, isOpen, shortDate, sprintEnd, sprintSpan, sprintWeeks,
  type Sprint, type SprintStore, type SprintText,
} from './sprintStore';
import {
  DueBadge, IconChevron, IconPlus, LevelIcon, Modal, MoreMenu, NewMark, People, PriorityDot, STATUS_STYLE, StatusMenu,
  tmBtn, tmBtnPrimary, tmCard, tmCount, tmEditBtn, tmGhostBtn, tmGhostDanger, tmInput, tmLabel, tmSelect, tmTextarea, useConfirm, usePhone, type SheetItem,
} from './ui';

/*
 * 백로그 탭 · 스프린트(2026-12-08) - 위에 스프린트 칸(진행 중 → 계획 순), 아래에 백로그.
 * 스프린트를 만들고(이름 · 기간 · 시작 · 종료 날짜 · 목표) 업무를 끌어 넣거나 줄 끝의 고르기 칸으로 넣은 뒤 시작한다.
 * 진행 중인 스프린트가 있으면 보드 탭은 그 스프린트의 업무만 보인다(TaskManagerClient). 스프린트를 완료하면
 * 끝나지 않은 업무는 백로그나 다음 스프린트로 옮긴다.
 * 업무를 옮기면 그 아래 하위 업무(끝난 것은 빼고)도 함께 옮긴다 - 에픽을 넣으면 그 태스크 · 서브태스크가 다 들어간다.
 */

export interface PlanEnv {
  /** 이 화면(영역 · 걸러 보기 · 찾기)에 보이는 업무 */
  tasks: Task[];
  /** 내게 보이는 모든 업무 - 하위 업무 따라가기 · 스프린트 진행 세기 */
  all: Task[];
  /** 이 화면(영역)에 속한 스프린트 - 끝난 것까지 */
  sprints: Sprint[];
  store: SprintStore;
  /** 스프린트를 쓸 수 있는가(브라우저 저장 모드이거나 서버에 표 · 칸이 있다) */
  on: boolean;
  me: string;
  admin: boolean;
  /** 영역 화면이면 그 영역 - 새 스프린트가 그 영역 것이 된다 */
  domain: string | null;
  /** 새 스프린트 이름 앞머리(영역 키워드) */
  prefix?: string;
  /** 상위 · 하위 업무를 쓰는 DB 인가 - 아니면 층 아이콘 · 접기를 그리지 않는다 */
  hierarchy: boolean;
  unread?: ReadonlySet<string>;
  onOpen(id: string): void;
  onUpdate(id: string, patch: Partial<Task>): void;
  onMove(id: string, status: Status): void;
  /** 그 칸에 새 업무를 만든다 - null 은 백로그 */
  onAdd(sprintId: string | null): void;
  onNotice(text: string): void;
}

const STATUS_RANK = Object.fromEntries(STATUSES.map((s, i) => [s.id, i])) as Record<Status, number>;
const PRI_RANK = Object.fromEntries(PRIORITIES.map((p) => [p.id, p.rank])) as Record<Priority, number>;
/** 칸 안의 순서 - 상태(할 일 → 완료) · 우선순위 · 마감일(없는 것은 뒤) · 칸 안 순서 */
const byPlan = (a: Task, b: Task) => STATUS_RANK[a.status] - STATUS_RANK[b.status]
  || PRI_RANK[a.priority] - PRI_RANK[b.priority]
  || (a.due ?? '9999').localeCompare(b.due ?? '9999')
  || a.order - b.order;

const BACKLOG = '__backlog';

/** 진행 중인 스프린트의 남은 날 - 'D-5' · '오늘 끝' · '2일 지남' */
export function sprintLeft(s: Pick<Sprint, 'end'>, today = localToday()): string {
  const d = daysBetween(today, s.end);
  return d > 0 ? `D-${d}` : d === 0 ? '오늘 끝' : `${-d}일 지남`;
}

/** 스프린트 칸의 상태 알약 */
function StateChip({ state }: { state: Sprint['state'] }) {
  const style = state === 'active' ? 'bg-tm-blue text-white' : state === 'planned' ? 'bg-tm-bg text-tm-sub ring-1 ring-inset ring-tm-line' : 'bg-tm-ok-tint text-tm-ok-deep';
  return (
    <span className={`inline-flex flex-none items-center rounded-full px-2.5 py-0.5 text-[12.5px] font-bold ${style}`}>
      {state === 'active' ? '진행 중' : state === 'planned' ? '계획' : '완료'}
    </span>
  );
}

/** 스프린트 진행 막대 - 끝낸 업무 수 / 모든 업무 수 */
function Progress({ done, total, className = '' }: { done: number; total: number; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <span role="progressbar" aria-label="스프린트 진행" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}
        className="h-1.5 w-24 overflow-hidden rounded-full bg-tm-bg ring-1 ring-inset ring-tm-line">
        <span className="block h-full rounded-full bg-tm-ok transition-[width] duration-300" style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
      </span>
      <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-tm-sub">{done}/{total} 완료</span>
    </span>
  );
}

/* ── 스프린트 만들기 · 고치기 · 시작 창 ─────────────────── */

function SprintDialog({ mode, init, onSubmit, onClose }: {
  mode: 'create' | 'edit' | 'start';
  init: SprintText;
  onSubmit(t: SprintText): void;
  onClose(): void;
}) {
  const [t, setT] = useState<SprintText>(init);
  const [weeks, setWeeks] = useState(() => sprintWeeks(init.start, init.end));
  const formId = useId();
  const set = (p: Partial<SprintText>) => setT((x) => ({ ...x, ...p }));
  const bad = !t.name.trim() || !t.start || !t.end || t.end < t.start;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (bad) return;
    onSubmit({ ...t, name: t.name.trim(), goal: t.goal.trim() });
  };

  return (
    <Modal
      title={mode === 'create' ? '새 스프린트' : mode === 'edit' ? '스프린트 고치기' : '스프린트 시작'}
      sub={mode === 'start' ? '시작하면 보드 탭에 이 스프린트의 업무만 보입니다. 날짜와 목표를 확인하세요.' : undefined}
      onClose={onClose}
      foot={
        <>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={tmBtn}>취소</button>
          <button type="submit" form={formId} disabled={bad} className={tmBtnPrimary}>
            {mode === 'create' ? '만들기' : mode === 'edit' ? '저장' : '시작'}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="grid grid-cols-2 gap-x-4 gap-y-[18px] max-[480px]:grid-cols-1">
        <div className="col-span-full">
          <label className={tmLabel} htmlFor="tm-sp-name">스프린트 이름 <b className="text-[12.5px] font-bold text-tm-red">필수</b></label>
          <input id="tm-sp-name" className={tmInput} required maxLength={SPRINT_NAME_MAX} autoFocus
            value={t.name} onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div className="col-span-full">
          <label className={tmLabel} htmlFor="tm-sp-weeks">기간</label>
          <select id="tm-sp-weeks" className={`${tmSelect} w-full`} value={weeks}
            onChange={(e) => {
              const n = Number(e.target.value);
              setWeeks(n);
              if (n > 0 && t.start) set({ end: sprintEnd(t.start, n) });
            }}>
            {SPRINT_WEEKS.map((n) => <option key={n} value={n}>{n}주</option>)}
            <option value={0}>직접 고르기</option>
          </select>
        </div>
        <div>
          <label className={tmLabel} htmlFor="tm-sp-start">시작 날짜</label>
          <input id="tm-sp-start" type="date" className={tmInput} required value={t.start}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return set({ start: '' });
              // 주 단위면 종료 날짜를 같이 옮긴다. 직접 고른 기간이면 종료가 앞서지 않게만
              set(weeks > 0 ? { start: v, end: sprintEnd(v, weeks) } : { start: v, end: t.end && t.end < v ? v : t.end });
            }} />
        </div>
        <div>
          <label className={tmLabel} htmlFor="tm-sp-end">종료 날짜</label>
          <input id="tm-sp-end" type="date" className={tmInput} required value={t.end} min={t.start || undefined}
            aria-invalid={(!!t.end && !!t.start && t.end < t.start) || undefined}
            onChange={(e) => {
              const v = e.target.value;
              set({ end: v });
              setWeeks(v && t.start ? sprintWeeks(t.start, v) : 0);
            }} />
        </div>
        {t.start && t.end && t.end >= t.start && (
          <p className="col-span-full -mt-2 text-[13.5px] leading-[1.5] text-tm-sub">
            {sprintSpan(t)} · 종료 날짜까지 스프린트에 들어갑니다.
          </p>
        )}
        <div className="col-span-full">
          <label className={tmLabel} htmlFor="tm-sp-goal">스프린트 목표 <em className="text-[12.5px] font-medium not-italic text-tm-sub">선택</em></label>
          <textarea id="tm-sp-goal" rows={3} className={tmTextarea} maxLength={SPRINT_GOAL_MAX}
            placeholder="이번 스프린트에서 끝낼 것"
            value={t.goal} onChange={(e) => set({ goal: e.target.value })} />
        </div>
      </form>
    </Modal>
  );
}

/* ── 스프린트 완료 창 ─────────────────────────────────── */

function CompleteDialog({ sprint, done, left, targets, onSubmit, onClose }: {
  sprint: Sprint;
  done: number;
  left: number;
  /** 끝나지 않은 업무를 옮길 수 있는 다음 스프린트(계획) */
  targets: Sprint[];
  onSubmit(target: string | null): void;
  onClose(): void;
}) {
  const [to, setTo] = useState<string>(BACKLOG);
  return (
    <Modal title={`'${sprint.name}' 스프린트를 완료할까요?`} size="sm" onClose={onClose}
      foot={
        <>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={tmBtn}>취소</button>
          <button type="button" onClick={() => onSubmit(to === BACKLOG ? null : to)} className={tmBtnPrimary}>완료</button>
        </>
      }>
      <div className="flex flex-col gap-3 text-[14.5px] leading-[1.6] text-tm-ink">
        <p>완료한 업무 <b className="tabular-nums">{done}개</b>, 끝나지 않은 업무 <b className="tabular-nums">{left}개</b>입니다.</p>
        {left > 0 && (
          <div>
            <label className={tmLabel} htmlFor="tm-sp-carry">끝나지 않은 업무를 옮길 곳</label>
            <select id="tm-sp-carry" className={`${tmSelect} w-full`} value={to} onChange={(e) => setTo(e.target.value)}>
              <option value={BACKLOG}>백로그</option>
              {targets.map((s) => <option key={s.id} value={s.id}>{s.name} ({shortDate(s.start)} 시작)</option>)}
            </select>
          </div>
        )}
        <p className="text-[13.5px] text-tm-sub">완료한 스프린트는 백로그 탭 아래 &lsquo;끝난 스프린트&rsquo;에 남습니다.</p>
      </div>
    </Modal>
  );
}

/* ── 스프린트 동작 - 백로그 탭과 보드 위 막대가 함께 쓴다 ─────── */

function useSprintActions(env: PlanEnv) {
  const [completing, setCompleting] = useState<Sprint | null>(null);

  const finish = (s: Sprint, target: string | null) => {
    const left = env.all.filter((t) => t.sprintId === s.id && t.status !== 'done');
    const to = target ? env.sprints.find((x) => x.id === target) : undefined;
    left.forEach((t) => env.onUpdate(t.id, {
      sprintId: target,
      ...(to?.state === 'active' && t.status === 'backlog' ? { status: 'todo' as Status } : {}),
    }));
    env.store.update(s.id, { state: 'closed', closedAt: new Date().toISOString() });
    env.onNotice(`'${s.name}' 스프린트를 완료했습니다.${left.length ? ` 끝나지 않은 업무 ${left.length}개를 ${to ? `'${to.name}'` : '백로그'}로 옮겼습니다.` : ''}`);
    setCompleting(null);
  };

  const node = completing && (() => {
    const mine = env.all.filter((t) => t.sprintId === completing.id);
    const done = mine.filter((t) => t.status === 'done').length;
    const targets = env.sprints.filter((x) => x.state === 'planned' && x.id !== completing.id).sort((a, b) => a.order - b.order);
    return (
      <CompleteDialog sprint={completing} done={done} left={mine.length - done} targets={targets}
        onSubmit={(to) => finish(completing, to)} onClose={() => setCompleting(null)} />
    );
  })();

  return { complete: setCompleting, node };
}

/* ── 보드 위 막대 - 진행 중인 스프린트 ───────────────────── */

export function SprintBar({ env, active, onBacklog }: { env: PlanEnv; active: Sprint[]; onBacklog(): void }) {
  const { complete, node } = useSprintActions(env);
  const phone = usePhone();
  if (phone) {
    /* 휴대폰 - 얇은 한 줄. 누르면 스프린트를 마치거나 고칠 수 있는 백로그로 간다 */
    const ids = new Set(active.map((s) => s.id));
    const mine = env.all.filter((t) => t.sprintId && ids.has(t.sprintId));
    const done = mine.filter((t) => t.status === 'done').length;
    const one = active.length === 1 ? active[0] : null;
    return (
      <button type="button" onClick={onBacklog} aria-label={`${one ? one.name : `진행 중인 스프린트 ${active.length}개`}, ${mine.length}개 중 ${done}개 완료, 백로그에서 보기`}
        className="tm-press mb-1.5 flex min-h-11 w-full flex-none items-center gap-2 rounded-tm-sm bg-tm-tint px-3.5 text-left text-[14px]">
        <b className="min-w-0 truncate font-bold text-tm-ink">{one ? one.name : `진행 중인 스프린트 ${active.length}개`}</b>
        {one && <span className="flex-none font-semibold tabular-nums text-tm-sub">{sprintLeft(one)}</span>}
        <span className="ml-auto flex-none font-bold tabular-nums text-tm-blue">{done}/{mine.length}</span>
        <span className="-rotate-90 text-tm-sub" aria-hidden><IconChevron size={15} /></span>
      </button>
    );
  }
  return (
    <>
      <div className="mb-3 flex flex-none flex-col gap-2">
        {active.map((s) => {
          const mine = env.all.filter((t) => t.sprintId === s.id);
          const done = mine.filter((t) => t.status === 'done').length;
          return (
            <div key={s.id} className={`${tmCard} flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 max-[720px]:gap-x-2.5 max-[720px]:gap-y-0.5`}>
              <span className="max-[720px]:hidden"><StateChip state="active" /></span>
              <b className="min-w-0 text-[15px] font-extrabold text-tm-deep max-[720px]:flex-[1_1_44%] max-[720px]:truncate">{s.name}</b>
              <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-tm-sub max-[720px]:order-1">{sprintSpan(s)} · {sprintLeft(s)}</span>
              {s.goal && (
                <span className="min-w-0 flex-[1_1_200px] max-[720px]:hidden truncate text-[13.5px] text-tm-ink" title={s.goal}>
                  <b className="mr-1 font-bold text-tm-sub">목표</b>{s.goal}
                </span>
              )}
              <Progress done={done} total={mine.length} className="ml-auto max-[720px]:order-1 max-[720px]:[&>[role=progressbar]]:w-14" />
              <span className="flex flex-none items-center gap-1.5">
                {/* 휴대폰에서는 바로 위 보기 줄에 백로그가 있다 */}
                <button type="button" onClick={onBacklog} className={`${tmGhostBtn} max-[720px]:hidden`}>백로그에서 보기</button>
                <button type="button" onClick={() => complete(s)} className={tmGhostBtn}>스프린트 완료</button>
              </span>
            </div>
          );
        })}
        <p className="px-1 text-[13px] leading-[1.5] text-tm-sub">
          진행 중인 스프린트의 업무만 보입니다.<span className="max-[720px]:hidden"> 다른 업무는 백로그 탭에서 스프린트에 넣으면 여기 나타납니다.</span>
        </p>
      </div>
      {node}
    </>
  );
}

/* ── 백로그 탭 ─────────────────────────────────────── */

export function Backlog({ env, missing }: { env: PlanEnv; missing: boolean }) {
  const { tasks, all, sprints, store, on, hierarchy } = env;
  const [confirm, confirmNode] = useConfirm();
  const { complete, node: completeNode } = useSprintActions(env);
  const phone = usePhone();
  const [dialog, setDialog] = useState<{ mode: 'create' | 'edit' | 'start'; sprint?: Sprint } | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [showClosed, setShowClosed] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropBox, setDropBox] = useState<string | null>(null);

  /** 위에서부터 진행 중 · 계획(순서대로) */
  const open = useMemo(
    () => (on ? sprints.filter(isOpen).sort((a, b) => (a.state === 'active' ? 0 : 1) - (b.state === 'active' ? 0 : 1) || a.order - b.order) : []),
    [on, sprints],
  );
  const closed = useMemo(
    () => (on ? sprints.filter((s) => s.state === 'closed').sort((a, b) => (b.closedAt ?? b.end).localeCompare(a.closedAt ?? a.end)) : []),
    [on, sprints],
  );
  const openIds = useMemo(() => new Set(open.map((s) => s.id)), [open]);
  const byId = useMemo(() => new Map(all.map((t) => [t.id, t])), [all]);
  const hasKids = useMemo(() => {
    const set = new Set<string>();
    if (hierarchy) all.forEach((t) => { const p = parentOf(t, byId); if (p) set.add(p.id); });
    return set;
  }, [all, byId, hierarchy]);
  /** 그 업무가 든 칸 - 끝난 · 지운 스프린트를 가리키면 백로그 */
  const boxOf = (t: Task) => (t.sprintId && openIds.has(t.sprintId) ? t.sprintId : null);

  /** 칸의 줄 - 같은 칸 안의 상위 업무 아래에 하위 업무를 들여 쓴다 */
  const rowsOf = (items: Task[]) => {
    const inBox = new Set(items.map((t) => t.id));
    const kids = new Map<string, Task[]>();
    const roots: Task[] = [];
    items.forEach((t) => {
      const p = hierarchy ? parentOf(t, byId) : null;
      if (p && inBox.has(p.id)) kids.set(p.id, [...(kids.get(p.id) ?? []), t]);
      else roots.push(t);
    });
    const out: { t: Task; depth: number; kids: number }[] = [];
    const seen = new Set<string>();
    const walk = (t: Task, depth: number) => {
      if (seen.has(t.id)) return;
      seen.add(t.id);
      const ks = (kids.get(t.id) ?? []).sort(byPlan);
      out.push({ t, depth, kids: ks.length });
      if (!folded.has(t.id)) ks.forEach((k) => walk(k, depth + 1));
    };
    roots.sort(byPlan).forEach((r) => walk(r, 0));
    return out;
  };

  const backlogItems = tasks.filter((t) => !boxOf(t) && t.status !== 'done');

  /** 업무를 칸으로 옮긴다 - 그 아래 하위 업무(끝난 것은 빼고)도 함께. 진행 중인 스프린트로 가면 백로그 상태는 할 일로 */
  const assign = (id: string, target: string | null) => {
    const head = byId.get(id);
    if (!head) return;
    const to = target ? open.find((s) => s.id === target) : undefined;
    let n = 0;
    [id, ...Array.from(descendantIds(id, all))].forEach((tid) => {
      const x = byId.get(tid);
      if (!x || (tid !== id && x.status === 'done')) return;
      const patch: Partial<Task> = {};
      if ((x.sprintId ?? null) !== target) patch.sprintId = target;
      if (to?.state === 'active' && x.status === 'backlog') patch.status = 'todo';
      if (Object.keys(patch).length) {
        env.onUpdate(tid, patch);
        n += 1;
      }
    });
    if (n > 1) env.onNotice(`${head.key}와 하위 업무 ${n - 1}개를 ${to ? `'${to.name}'` : '백로그'}로 옮겼습니다.`);
  };

  /* ── 스프린트 만들기 · 시작 · 지우기 ── */
  const defaults = (): SprintText => {
    const same = sprints.filter((s) => (s.domain ?? null) === env.domain);
    const today = localToday();
    const last = same.reduce<string | null>((m, s) => (!m || s.end > m ? s.end : m), null);
    const next = last ? addDays(last, 1) : today;
    const start = next > today ? next : today;
    return { name: `${env.prefix ? `${env.prefix} ` : ''}스프린트 ${same.length + 1}`, goal: '', domain: env.domain, start, end: sprintEnd(start, 2) };
  };
  /** 같은 영역에 진행 중인 다른 스프린트 - 있으면 시작하지 못한다 */
  const busyWith = (s: Sprint) => sprints.find((o) => o.id !== s.id && o.state === 'active' && (o.domain ?? '') === (s.domain ?? ''));

  const submit = (text: SprintText) => {
    if (!dialog) return;
    if (dialog.mode === 'create') {
      const sp = store.create(env.me, text);
      env.onNotice(`'${sp.name}' 스프린트를 만들었습니다. 백로그의 업무를 끌어 넣으세요.`);
    } else if (dialog.sprint) {
      const s = dialog.sprint;
      const { name, goal, start, end } = text;
      if (dialog.mode === 'edit') {
        store.update(s.id, { name, goal, start, end });
      } else {
        store.update(s.id, { name, goal, start, end, state: 'active', startedAt: new Date().toISOString() });
        // 넣어 둔 업무 중 백로그 상태인 것은 할 일로 - 보드에 나오게
        all.filter((t) => t.sprintId === s.id && t.status === 'backlog').forEach((t) => env.onUpdate(t.id, { status: 'todo' }));
        env.onNotice(`'${name}' 스프린트를 시작했습니다. 보드 탭에는 이 스프린트의 업무만 보입니다.`);
      }
    }
    setDialog(null);
  };

  const remove = async (s: Sprint) => {
    const inside = all.filter((t) => t.sprintId === s.id && t.status !== 'done');
    const yes = await confirm({
      title: `'${s.name}' 스프린트를 지울까요?`,
      body: inside.length ? `넣어 둔 업무 ${inside.length}개는 백로그로 돌아갑니다. 업무는 지워지지 않습니다.` : '업무는 지워지지 않습니다.',
      ok: '지우기',
      tone: 'danger',
    });
    if (!yes) return;
    inside.forEach((t) => env.onUpdate(t.id, { sprintId: null }));
    store.remove(s.id);
  };
  const canRemove = (s: Sprint) => env.admin || !s.author || s.author === env.me;

  /* ── 끌어 옮기기 ── */
  const dropProps = (box: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (dropBox !== box) setDropBox(box);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropBox((b) => (b === box ? null : b));
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('text/plain') || dragId;
      setDropBox(null);
      setDragId(null);
      if (id) assign(id, box === BACKLOG ? null : box);
    },
  });

  /* ── 한 줄 ── */
  const row = ({ t, depth, kids }: { t: Task; depth: number; kids: number }, box: string | null) => {
    const fin = t.status === 'done';
    const isFolded = folded.has(t.id);
    const level = hierarchy ? levelOf(t, byId, hasKids.has(t.id)) : null;
    const parent = depth === 0 && hierarchy ? parentOf(t, byId) : null;
    if (phone) {
      /* 휴대폰 - 제목이 먼저, 아래에 번호 · 상태 · 마감. 옮길 칸은 ⋯ (기기의 고르기 창이 뜬다) */
      return (
        <li key={t.id} className="flex items-stretch border-b border-tm-line last:border-0" style={{ paddingLeft: depth * 16 }}>
          <button type="button" onClick={() => env.onOpen(t.id)} className="flex min-w-0 flex-1 items-start gap-2.5 py-3 pl-4 pr-1 text-left active:bg-tm-bg">
            <span className="mt-[3px] flex-none">{level !== null ? <LevelIcon level={level} size={17} /> : <PriorityDot p={t.priority} />}</span>
            <span className="min-w-0 flex-1">
              <span className={`line-clamp-2 text-[15.5px] font-semibold leading-[1.4] ${fin ? 'text-tm-sub line-through' : 'text-tm-ink'}`}>{t.title || '제목 없음'}</span>
              <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] font-semibold text-tm-sub">
                <span className="tabular-nums">{t.key}</span>
                <span className="inline-flex items-center gap-1.5"><i aria-hidden className={`h-2 w-2 rounded-full ${STATUS_STYLE[t.status].dot}`} />{statusLabel(t.status)}</span>
                <DueBadge due={t.due} time={t.dueTime} done={fin} />
                {env.unread?.has(t.id) && <NewMark />}
              </span>
            </span>
            <span className="mt-0.5 flex-none"><People task={t} size={24} max={2} /></span>
          </button>
          {kids > 0 && (
            <button type="button" onClick={() => setFolded((f) => { const n = new Set(f); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); return n; })}
              aria-label={`${t.key} 하위 업무 ${kids}개 ${isFolded ? '펼치기' : '접기'}`} aria-expanded={!isFolded}
              className="grid w-10 flex-none place-items-center text-tm-sub">
              <span className={`transition-transform duration-150 ${isFolded ? '-rotate-90' : ''}`}><IconChevron size={16} /></span>
            </button>
          )}
          {on && (
            <span className="relative mr-1 grid w-10 flex-none place-items-center text-tm-sub">
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden fill="currentColor">
                <circle cx="10" cy="4.5" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle cx="10" cy="15.5" r="1.6" />
              </svg>
              <select aria-label={`${t.key} 옮길 칸`} value={box ?? BACKLOG} onChange={(e) => assign(t.id, e.target.value === BACKLOG ? null : e.target.value)}
                className="absolute inset-0 h-full w-full cursor-pointer appearance-none text-[16px] opacity-0">
                <option value={BACKLOG}>백로그로</option>
                {open.map((s) => <option key={s.id} value={s.id}>{s.name}{s.state === 'active' ? ' (진행 중)' : ''}</option>)}
              </select>
            </span>
          )}
        </li>
      );
    }
    return (
      <li key={t.id} draggable={on}
        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); setDragId(t.id); }}
        onDragEnd={() => { setDragId(null); setDropBox(null); }}
        className={`flex min-h-[48px] items-center gap-2 border-b border-tm-line pr-2.5 last:border-0 max-[640px]:flex-wrap max-[640px]:gap-y-1 max-[640px]:py-2 ${
          dragId === t.id ? 'opacity-40' : ''} ${on ? 'cursor-grab active:cursor-grabbing' : ''}`}
        style={{ paddingLeft: `calc(8px + ${depth} * clamp(12px, 3vw, 22px))` }}>
        {kids > 0 ? (
          <button type="button" onClick={() => setFolded((f) => { const n = new Set(f); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); return n; })}
            aria-label={`${t.key} 하위 업무 ${kids}개 ${isFolded ? '펼치기' : '접기'}`} aria-expanded={!isFolded}
            className="grid h-8 w-7 flex-none place-items-center rounded-md text-tm-sub hover:bg-tm-tint [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-9">
            <span className={`transition-transform duration-150 ${isFolded ? '-rotate-90' : ''}`}><IconChevron size={15} /></span>
          </button>
        ) : <span className="w-7 flex-none max-[640px]:w-1" aria-hidden />}
        <PriorityDot p={t.priority} />
        {level !== null && <LevelIcon level={level} size={16} />}
        <button type="button" onClick={() => env.onOpen(t.id)}
          className="group/row flex min-h-[40px] min-w-0 flex-1 items-center gap-2 text-left max-[640px]:basis-[70%] max-[640px]:flex-wrap max-[640px]:gap-y-0">
          <span className="flex-none text-[13px] font-bold tabular-nums text-tm-sub">{t.key}</span>
          {env.unread?.has(t.id) && <NewMark />}
          <span className={`min-w-0 truncate text-[14.5px] font-semibold underline-offset-[3px] max-[640px]:line-clamp-2 max-[640px]:basis-full max-[640px]:whitespace-normal max-[640px]:leading-[1.45] group-hover/row:underline ${fin ? 'text-tm-sub line-through' : 'text-tm-ink'}`}>
            {t.title || '제목 없음'}
          </span>
          {parent && (
            <span className="min-w-0 flex-none truncate text-[12.5px] font-semibold text-tm-sub max-[760px]:hidden" title={`${parent.key} ${parent.title}`}>
              · {parent.key}
            </span>
          )}
        </button>
        {/* 휴대폰에서는 제목이 첫 줄을 다 쓰고, 상태 · 사람 · 옮길 칸은 둘째 줄로 내려간다 */}
        <span className="contents max-[640px]:flex max-[640px]:min-w-0 max-[640px]:basis-full max-[640px]:items-center max-[640px]:gap-2 max-[640px]:pl-1">
        <span className="flex-none max-[360px]:hidden"><DueBadge due={t.due} time={t.dueTime} done={fin} /></span>
        <span className="flex-none"><StatusMenu task={t} onMove={(s) => env.onMove(t.id, s)} /></span>
        <People task={t} size={22} max={2} />
        {on && (
          <select aria-label={`${t.key} 옮길 칸`} value={box ?? BACKLOG}
            onChange={(e) => assign(t.id, e.target.value === BACKLOG ? null : e.target.value)}
            className={`${tmSelect} h-9 w-[132px] flex-none text-[13px] max-[640px]:ml-auto max-[640px]:w-[148px] max-[640px]:pl-3 max-[640px]:min-w-0 max-[640px]:flex-initial
                        [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:text-[16px]`}>
            <option value={BACKLOG}>백로그</option>
            {open.map((s) => <option key={s.id} value={s.id}>{s.state === 'active' ? '▶ ' : ''}{s.name}</option>)}
          </select>
        )}
        </span>
      </li>
    );
  };

  const boxClass = (box: string) => `${tmCard} overflow-hidden transition-colors duration-150 ${dropBox === box ? '!border-tm-blue bg-tm-tint' : ''}`;
  const addBtn = (sprintId: string | null, label: string) => (
    <button type="button" onClick={() => env.onAdd(sprintId)}
      className="flex min-h-11 w-full items-center gap-1.5 px-4 py-2.5 text-[13.5px] font-bold text-tm-blue transition-colors duration-150 hover:bg-tm-tint">
      <IconPlus size={15} /> {label}
    </button>
  );

  return (
    <div className="tm-flow-body min-h-0 flex-1 overflow-y-auto pb-6 max-[900px]:pb-2">
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-4">

        {/* ── 스프린트 칸 ── */}
        {on && !phone && (
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[16px] font-extrabold text-tm-deep">스프린트</h2>
            {open.length > 0 && <span className={tmCount}>{open.length}</span>}
            <button type="button" onClick={() => setDialog({ mode: 'create' })} className={`${tmBtnPrimary} ml-auto`}>
              <IconPlus size={16} /> 스프린트 만들기
            </button>
          </div>
        )}
        {on && open.length === 0 && (
          <p className="rounded-tm border-2 border-dashed border-tm-edge/50 px-4 py-5 text-[14px] leading-[1.65] text-tm-sub">
            스프린트를 만들면 백로그 위에 스프린트 칸이 생깁니다. 그 기간에 할 업무를 {phone ? '넣고' : '끌어 넣고'} <b className="text-tm-ink">스프린트 시작</b>을 누르면,
            보드 탭에는 그 스프린트의 업무만 보입니다.
          </p>
        )}
        {!on && missing && (
          <p className="rounded-tm bg-tm-bg px-4 py-3 text-[13.5px] leading-[1.6] text-tm-sub">
            스프린트는 서버 준비가 끝나면 쓸 수 있습니다. 지금은 백로그만 보입니다.
          </p>
        )}

        {open.map((s) => {
          const items = tasks.filter((t) => boxOf(t) === s.id);
          const mine = all.filter((t) => t.sprintId === s.id);
          const done = mine.filter((t) => t.status === 'done').length;
          const busy = s.state === 'planned' ? busyWith(s) : undefined;
          const rows = rowsOf(items);
          const menu: SheetItem[] = [
            { label: '이름 · 목표 · 기간 고치기', onSelect: () => setDialog({ mode: 'edit', sprint: s }) },
            ...(s.state === 'active' ? [{ label: '스프린트 완료', onSelect: () => complete(s) }] : []),
            ...(s.state === 'planned' && canRemove(s) ? [{ label: '스프린트 지우기', danger: true, onSelect: () => void remove(s) }] : []),
          ];
          return (
            <section key={s.id} aria-label={`${s.name} 스프린트`} className={boxClass(s.id)} {...dropProps(s.id)}>
              {phone ? (
              <header className="border-b border-tm-line pb-3 pl-4 pr-2 pt-2">
                <div className="flex items-center gap-2">
                  <h3 className="min-w-0 truncate text-[17px] font-extrabold text-tm-deep">{s.name}</h3>
                  <StateChip state={s.state} />
                  <span className="ml-auto flex flex-none items-center">
                    {s.state === 'planned' && (
                      <button type="button" disabled={!!busy} onClick={() => setDialog({ mode: 'start', sprint: s })} className={`${tmEditBtn} px-3.5 disabled:opacity-40`}>시작</button>
                    )}
                    <MoreMenu label={`${s.name} 메뉴`} items={menu} />
                  </span>
                </div>
                <p className="text-[13.5px] font-semibold tabular-nums text-tm-sub">
                  {sprintSpan(s)}{s.state === 'active' ? ` · ${sprintLeft(s)} · ${done}/${mine.length} 완료` : ` · 업무 ${items.length}개`}
                </p>
                {s.goal && <p className="mt-1 line-clamp-2 pr-2 text-[14px] leading-[1.5] text-tm-ink">{s.goal}</p>}
                {busy && <p className="mt-1 pr-2 text-[13px] font-semibold text-tm-sub">&lsquo;{busy.name}&rsquo; 스프린트를 먼저 완료해야 시작할 수 있습니다.</p>}
              </header>
              ) : (
              <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-tm-line px-4 py-3">
                <h3 className="text-[16px] font-extrabold text-tm-deep">{s.name}</h3>
                <StateChip state={s.state} />
                <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-tm-sub">
                  {sprintSpan(s)}{s.state === 'active' ? ` · ${sprintLeft(s)}` : ''}
                </span>
                <span className={tmCount}>{items.length}</span>
                {s.state === 'active' && <Progress done={done} total={mine.length} />}
                <span className="ml-auto flex flex-none flex-wrap items-center gap-1.5">
                  {s.state === 'planned' ? (
                    <button type="button" disabled={!!busy} onClick={() => setDialog({ mode: 'start', sprint: s })}
                      title={busy ? `'${busy.name}' 스프린트가 진행 중입니다. 먼저 완료하세요` : undefined}
                      className={`${tmBtnPrimary} disabled:cursor-not-allowed disabled:opacity-50`}>
                      스프린트 시작
                    </button>
                  ) : (
                    <button type="button" onClick={() => complete(s)} className={tmBtnPrimary}>스프린트 완료</button>
                  )}
                  <button type="button" onClick={() => setDialog({ mode: 'edit', sprint: s })} className={tmGhostBtn}>수정</button>
                  {s.state === 'planned' && canRemove(s) && (
                    <button type="button" onClick={() => void remove(s)} className={tmGhostDanger}>지우기</button>
                  )}
                </span>
                {s.goal && (
                  <p className="basis-full text-[13.5px] leading-[1.6] text-tm-ink">
                    <b className="mr-1.5 font-bold text-tm-sub">목표</b>{s.goal}
                  </p>
                )}
                {busy && (
                  <p className="basis-full text-[13px] font-semibold text-tm-sub">
                    &lsquo;{busy.name}&rsquo; 스프린트가 진행 중이라 시작할 수 없습니다. 먼저 완료하세요.
                  </p>
                )}
              </header>
              )}
              {rows.length > 0 ? (
                <ul>{rows.map((r) => row(r, s.id))}</ul>
              ) : (
                <p className="px-4 py-5 text-center text-[13.5px] font-semibold text-tm-sub">
                  {phone ? '아래 백로그의 업무 오른쪽 점 세 개를 눌러 이 스프린트를 고르세요.' : '아래 백로그에서 업무를 끌어다 놓거나, 업무 줄 끝의 칸에서 이 스프린트를 고르세요.'}
                </p>
              )}
              <div className="border-t border-tm-line">{addBtn(s.id, '이 스프린트에 업무 추가')}</div>
            </section>
          );
        })}

        {on && phone && (
          <button type="button" onClick={() => setDialog({ mode: 'create' })}
            className="tm-press -my-1 flex min-h-12 w-full items-center justify-center gap-1.5 rounded-tm-btn border border-dashed border-tm-edge/60 text-[14.5px] font-bold text-tm-sub">
            <IconPlus size={16} /> 스프린트 만들기
          </button>
        )}

        {/* ── 백로그 ── */}
        <section aria-label="백로그" className={boxClass(BACKLOG)} {...dropProps(BACKLOG)}>
          <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-tm-line px-4 py-3">
            <h3 className="text-[16px] font-extrabold text-tm-deep">백로그</h3>
            <span className={tmCount}>{backlogItems.length}</span>
            <span className="text-[13px] text-tm-sub max-[720px]:hidden">
              {on ? '아직 스프린트에 넣지 않은 업무입니다. 끝낸 업무는 보이지 않습니다.' : '끝내지 않은 업무입니다. 상태를 바꾸면 보드에 나타납니다.'}
            </span>
          </header>
          {backlogItems.length > 0 ? (
            <ul>{rowsOf(backlogItems).map((r) => row(r, null))}</ul>
          ) : (
            <p className="px-4 py-6 text-center text-[13.5px] font-semibold text-tm-sub">
              {tasks.length ? '백로그가 비었습니다.' : '조건에 맞는 업무가 없습니다.'}
            </p>
          )}
          <div className="border-t border-tm-line">{addBtn(null, '백로그에 업무 추가')}</div>
        </section>

        {/* ── 끝난 스프린트 ── */}
        {closed.length > 0 && (
          <section className={`${tmCard} px-4 py-3`}>
            <button type="button" onClick={() => setShowClosed((v) => !v)} aria-expanded={showClosed}
              className="flex w-full items-center gap-2 text-left text-[14.5px] font-bold text-tm-ink">
              <span className={`transition-transform duration-150 ${showClosed ? '' : '-rotate-90'}`}><IconChevron size={15} /></span>
              끝난 스프린트 <span className={tmCount}>{closed.length}</span>
            </button>
            {showClosed && (
              <ul className="mt-2">
                {closed.map((s) => {
                  const mine = all.filter((t) => t.sprintId === s.id);
                  const done = mine.filter((t) => t.status === 'done').length;
                  return (
                    <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-tm-line py-2.5 text-[13.5px]">
                      <b className="font-bold text-tm-ink">{s.name}</b>
                      <span className="tabular-nums text-tm-sub">{sprintSpan(s)}</span>
                      <span className="tabular-nums text-tm-sub">완료한 업무 {done}개</span>
                      {s.goal && <span className="min-w-0 flex-[1_1_200px] truncate text-tm-sub" title={s.goal}>목표 · {s.goal}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
      </div>

      {dialog && (
        <SprintDialog mode={dialog.mode}
          init={dialog.sprint ? { name: dialog.sprint.name, goal: dialog.sprint.goal, domain: dialog.sprint.domain, start: dialog.sprint.start, end: dialog.sprint.end } : defaults()}
          onSubmit={submit} onClose={() => setDialog(null)} />
      )}
      {completeNode}
      {confirmNode}
    </div>
  );
}
