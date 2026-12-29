# CLAUDE.md

Project: MATE (digital-circus-website) — Next.js web app, driven entirely through Claude Code.
The user does not edit code by hand. Optimize for correctness on the first pass
and for minimal context usage.

Stack: Next.js 14 · App Router · React 18 · TypeScript · Tailwind CSS · npm

## Commands

Run only when needed. Never start long-lived / watch processes.

- Build:  `npm run build`
- Lint:   `npm run lint`
- Types:  `npx tsc --noEmit`
- Dev server: assume it is already running on :3000. DO NOT start it.

(No test script defined in package.json.)

## Project map

Trust this map. Do not scan the file tree to rediscover structure.

- `src/app/`        — routes, layouts, server components (App Router); dynamic
  routes `projects/[slug]`, `team/[id]`; client subcomponents live alongside
  pages as `*Client.tsx`. Also holds `robots.ts`, `sitemap.ts`, `not-found.tsx`.
- `src/components/`  — shared UI / client components (e.g. SafeImage, ServiceCard)
- `src/data/`        — static content sources (projects, team, services, faq, …)
- `src/types/`       — shared TypeScript types (`index.ts`)
- `public/`          — static assets, images, robots.txt, sitemap.xml
- `src/app/hub/` — internal Hub, route `/hub` (renamed from `/taskmanager` on
  2026-11-16; next.config.js redirects the old path). Tasks (opened as a full
  page `TaskPage.tsx`, `?task=<id>`; key prefix per domain `tm_domains.prefix`
  or a keyword-like short name, personal domains force private; levels
  epic/task/subtask, max 3; one 책임자 `assignee` + 담당자 `assignees`; opt-in
  title keyword `JM) …` added on create, switch in `Settings.tsx`, rules
  `tagTitle` / `retagTitle` in `types.ts`) ·
  backlog tab with sprints (`Sprints.tsx`, `sprintStore.ts`, table `tm_sprints`,
  `tm_tasks.sprint_id`; an active sprint limits the board) · team schedule (`Schedule.tsx`,
  `scheduleStore.ts`, table `tm_events`) · wiki · meeting minutes
  (`Meetings.tsx`, `meetingStore.ts`, table `tm_meetings`, loaded only when
  opened) · memos ·
  daily/weekly reports (`Reports.tsx`, `reportParts.tsx`, `reportStore.ts`,
  `reportRemote.ts`, loaded only when the report screen opens; format follows the
  team's Confluence scrum / weekly pages) · Google Drive tree (`Drive.tsx`,
  `driveTree.ts`; table `tm_drive_snapshot` filled by the Apps Script
  `supabase/drive-sync.gs` in contact@devteammate.co.kr, which checks Drive
  changes every minute and resends on change or every 30 min; deployed as a
  web app it also serves the Hub's "드라이브 확인" button via doPost). Sejong admin design, `tm-*`
  tokens; at 900px and below globals.css "휴대폰 모양" swaps the token values for a
  Toss-like look, use `tm-soft` / `tm-field` / `tm-press`, PC unchanged; at 720px and
  below every screen puts its title, search, tabs, ⋯ menu and single round add button
  in the shell's top bar via `PhoneHead` / `PageHead phone={…}` in `ui.tsx`, never as
  extra rows in the page). Phones open on `Today.tsx` (due today, today's events,
  unread blog posts; `PHONE_QUERY` in `TaskManagerClient.tsx`; a refresh or deep link
  keeps its own screen). Installable
  PWA: `Pwa.tsx`, `public/hub.webmanifest`, `public/hub-sw.js` (offline page only, no
  caching). With `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  at build time it uses Supabase (login, `remote.ts`, `team.ts`; schema/RLS in
  `supabase/taskmanager.sql`); without them it falls back to localStorage.
  Long-body tables (docs, blog posts, meetings) reload only rows whose `updated_at`
  changed (`fresh` in `remote.ts`) and keep rows in IndexedDB (`rowCache.ts`,
  cleared on sign-out) to stay inside the Free plan's 5 GB egress.
  Setup: `TASKMANAGER_SETUP.md`.
- Config: `next.config.js`, `tailwind.config.ts`, `tsconfig.json`,
  `postcss.config.mjs`, `.eslintrc.json`

There is no `lib/` directory. Docs live at repo root (`README.md`,
`PROJECT_OVERVIEW.md`, `DEPLOYMENT_GUIDE.md`, etc.).

Never read these (no value, large): `node_modules/`, `.next/`, `dist/`,
`coverage/`, `*.lock`, and any generated output.

## Conventions

- TypeScript strict. Avoid `any`.
- Server Components by default; add `"use client"` only when actually required.
  Pattern here: a server `page.tsx` that renders a `*Client.tsx` for interactivity.
- Content/data is centralized in `src/data/*` — edit there, not inline in pages.
- Reuse existing components/utilities before writing new ones.
- Copy the import / styling / naming patterns from neighboring files.
- Styling via Tailwind utility classes; animations via framer-motion;
  icons via react-icons; theming via next-themes.

## How to work (keep context small)

- Be terse. No preamble, no "I'll now…", no recap of unchanged code.
- Make the smallest targeted edit. Never rewrite a whole file for a small change.
- Search narrowly: grep/glob by symbol or path. Don't read whole directories
  or files you don't need for the task.
- Don't echo large file contents back to me — summarize in 1–2 lines.
- After a meaningful change, run lint + types on the touched scope only.
- Stop and confirm before any change spanning more than ~3 files, or touching
  config / build / auth.
- Prefer editing existing files over creating new ones.
