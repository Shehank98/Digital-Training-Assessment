# Digital Training Assessment System

A production-ready, web-based exam / assessment platform backed by **PostgreSQL**
and deployable to **Railway**. It supports a 40-question assessment, automatic
scoring, full assessment history, two separate admin areas, and a securely
enforced "hidden coded answer" feature for authorized examiners.

- **Stack:** Node.js + Express, PostgreSQL (`pg`), `node-pg-migrate` migrations,
  vanilla JS front-end (no build step), JWT httpOnly-cookie sessions.
- **No question is hard-coded in the front-end** — questions, options and correct
  answers all come from PostgreSQL and are managed from the admin panels.

---

## Table of contents

1. [Features](#features)
2. [Architecture & security model](#architecture--security-model)
3. [Local development](#local-development)
4. [Environment variables](#environment-variables)
5. [Database schema](#database-schema)
6. [Railway deployment](#railway-deployment)
7. [How the hidden-answer feature works](#how-the-hidden-answer-feature-works)
8. [Managing questions & data](#managing-questions--data)
9. [API overview](#api-overview)
10. [Design decisions](#design-decisions)

---

## Features

**Participant**
- Email-gated entry validated against an approved guest list.
- Instructions screen (title, question count, time limit, passing score).
- Exam interface with a **left-side question navigation panel** (boxes 1–40):
  - 🟩 **green** = answered, 🟨 **yellow** = unanswered, blue border = current.
  - Click any box to jump directly; go forward, back, change or clear answers.
  - Status updates instantly with no page refresh.
- **Server-authoritative countdown timer**, always visible, persists across
  navigation. Auto-submits when it reaches zero.
- **Review-before-submit** flow: a review modal lists unanswered questions with
  "Review Unanswered" / "Submit Anyway", then a final confirmation.
- Clean results screen: score, percentage, correct / incorrect / unanswered.

**Normal Admin** (`/admin`, normal PIN)
- Dashboard (totals, average score, recent results).
- Question management: edit text, edit options, change the correct answer,
  activate/deactivate.
- Participant management: add / edit / remove guests, search.
- Results dashboard with per-participant detailed answer breakdown.
- Exam settings (title, time limit, passing score, active flag).
- Audit history of question/answer/guest changes.
- **Contains zero indication that the hidden system exists.**

**Hidden Admin** (reached only via the hidden PIN → `/hidden`)
- Everything the normal admin can do, **plus**:
  - Hidden Answer Access whitelist management (add / remove / enable / disable /
    search).
  - Per-question hidden coded answers (edit or regenerate).
  - Full audit history **including** hidden-related changes.

---

## Architecture & security model

Two roles are enforced entirely on the backend:

| Role | Granted by | Can access |
|------|-----------|-----------|
| `NORMAL_ADMIN` | normal `ADMIN_PIN` | `/api/admin/*` only |
| `HIDDEN_ADMIN` | secret `HIDDEN_ADMIN_PIN` | `/api/admin/*` **and** `/api/hidden-admin/*` |

Key guarantees:

- **A normal admin can never reach hidden functionality.** Requests to
  `/api/hidden-admin/*` from a normal admin return **404** (not 403) so the
  existence of the hidden surface is never revealed. The hidden panel's HTML/JS
  (`/hidden`, `/hidden/app.js`) live outside the public static directory and are
  served only to a verified `HIDDEN_ADMIN` session — every other visitor gets a
  plain 404.
- **The normal admin API never returns hidden-answer data.** `GET /api/admin/questions`
  returns only question text, options and the correct flag — no hidden codes, no
  whitelist, no hidden-audit rows.
- **Hidden-answer visibility is enforced server-side.** During an exam, the
  hidden reference code is only ever attached to the response payload if the
  participant's email is on the active whitelist. It is not hidden with CSS — the
  data simply never leaves the server for anyone else.
- PINs are **bcrypt-hashed in memory** and compared in constant time; PIN
  endpoints are **rate-limited** (default 5 attempts / 15 min).
- All DB access uses **parameterized queries**; `helmet` sets a strict CSP;
  sessions are signed JWTs in `httpOnly` cookies.

---

## Local development

**Prerequisites:** Node.js ≥ 20 and a PostgreSQL database.

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# edit .env — at minimum set DATABASE_URL, ADMIN_PIN, HIDDEN_ADMIN_PIN, SESSION_SECRET

# 3. Create schema + import the 40 questions (and sample data)
npm run setup          # = npm run migrate && npm run seed

# 4. Run
npm start              # http://localhost:3000
# or: npm run dev      # auto-restart on change
```

Then open:
- Participant: <http://localhost:3000/>
- Admin: <http://localhost:3000/admin>

The seed inserts two **sample** guests (`john@example.com`, `jane@example.com`)
and puts `john@example.com` on the hidden-answer whitelist so you can test both
paths immediately. Replace these with your real guest list from the admin panel.

---

## Environment variables

See [`.env.example`](.env.example) for the full annotated list. The important ones:

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | ✅ | PostgreSQL connection string (Railway provides this). |
| `DATABASE_SSL` | – | `true` to connect with SSL (managed Postgres). Defaults to `true` in production. |
| `ADMIN_PIN` | ✅ | Normal admin PIN. |
| `HIDDEN_ADMIN_PIN` | ✅ | Hidden admin PIN. **Must differ** from `ADMIN_PIN`. |
| `SESSION_SECRET` | ✅ (prod) | Long random string used to sign session cookies. |
| `COOKIE_SECURE` | – | `true` in production (HTTPS-only cookies). Defaults to `true` in production. |
| `PORT` | – | Injected by Railway; defaults to 3000. |
| `PIN_MAX_ATTEMPTS` / `PIN_WINDOW_MINUTES` | – | PIN rate-limit tuning. |

Generate a strong secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

---

## Database schema

Created by [`migrations/1000000000000_init-schema.js`](migrations/1000000000000_init-schema.js).

| Table | Purpose |
|-------|---------|
| `exam_config` | Exam title, time limit, passing score, active flag. |
| `questions` | Question number, text, active flag. |
| `question_options` | Options per question; one `is_correct` per question (enforced by a partial unique index). |
| `guests` | Approved participants (name, email, identifier, active, can-take flag). |
| `hidden_answer_access` | **Hidden** — whitelist of emails that receive coded answers. |
| `hidden_answer_config` | **Hidden** — per-question coded answer. |
| `assessments` | One row per attempt: participant, timings, deadline, status, score, percentage, counts, `hidden_access` snapshot. |
| `assessment_answers` | One row per question per attempt, **snapshotting** the question text and the correct answer at submission time. |
| `audit_logs` | Change history; `is_hidden_related` flags entries only the hidden admin may see. |

Hidden-answer data lives in dedicated tables that normal-admin queries never
touch, keeping the feature logically separated at the database level.

---

## Railway deployment

1. **Create the project & database**
   - New Project → *Deploy from GitHub repo* (or `railway init`).
   - Add a **PostgreSQL** plugin. Railway creates a `DATABASE_URL` variable and
     exposes it to the service via a reference.

2. **Set environment variables** on the service (Variables tab):
   ```
   DATABASE_URL   = ${{ Postgres.DATABASE_URL }}   # reference the plugin
   DATABASE_SSL   = true
   NODE_ENV       = production
   COOKIE_SECURE  = true
   ADMIN_PIN          = <your normal admin PIN>
   HIDDEN_ADMIN_PIN   = <your DIFFERENT hidden admin PIN>
   SESSION_SECRET     = <long random string>
   ```
   `PORT` is injected automatically — do not set it.

3. **Deploy.** The included [`railway.json`](railway.json) uses Nixpacks and runs:
   ```
   npm run migrate && npm run seed && npm start
   ```
   - `migrate` applies the schema.
   - `seed` is **idempotent** — it imports the 40 questions and ensures hidden
     codes, and only inserts sample guests/whitelist rows if those tables are
     empty, so it never clobbers your real data on redeploys.
   - A health check is configured at `/api/health`.

4. **Verify.** Visit the generated domain (`/` for participants, `/admin` for
   admins). Log in with `ADMIN_PIN`; enter `HIDDEN_ADMIN_PIN` on the same login
   screen to reach the hidden console.

> **SSL note:** the app and the migration runner both honour `DATABASE_SSL` and
> use `rejectUnauthorized: false` so Railway's managed-Postgres certificate is
> accepted. If you connect over Railway's private network you may set
> `DATABASE_SSL=false`.

---

## How the hidden-answer feature works

- Each question has a **hidden coded answer** (e.g. correct option `A` →
  `A1-X7`). **The first character of the code is the correct option letter**; the
  rest is random padding so the value reads like an ordinary internal reference
  tag. The hidden admin can edit any code or regenerate it.
- **The code stays in sync automatically.** Whenever an admin (normal *or*
  hidden) changes a question's correct answer, the hidden code's first character
  is rewritten to the new answer while its padding is preserved (e.g. correct
  `B` → `A` turns `B0-8F` into `A0-8F`). This happens entirely server-side: the
  normal admin never sees the code, and the change is recorded only in the
  hidden audit trail.
- The **hidden admin** maintains a whitelist of emails (`hidden_answer_access`).
- When a participant takes the exam, the backend checks whether their email is on
  the **enabled + active** whitelist. If so, each question in the exam payload
  carries a small `ref` field showing the code, rendered as an unobtrusive
  "Ref:" tag. Unauthorized participants **never receive that field at all** — the
  UI shows nothing, and there is nothing in the network response to inspect.
- Because the check is server-side and the codes only ship to authorized
  sessions, this cannot be bypassed by editing HTML/CSS or by calling the API
  directly.

An examiner who knows the scheme reads the first character of the `Ref:` tag to
identify the correct option; to everyone else it looks like a tracking code.

---

## Managing questions & data

- **Source of truth for the initial import:** `src/data/questions.json`
  (40 questions, options, correct letters). Edit it and re-run `npm run seed` to
  re-import (options are rebuilt to match; existing correct answers for untouched
  questions are preserved, and hidden codes are (re)generated only when missing).
- **After go-live**, edit questions, options and correct answers from the admin
  panel — changes are audited. Historical results are unaffected because each
  submitted assessment snapshots the correct answer it was graded against.

---

## API overview

Participant (`/api/exam`): `POST /check`, `POST /start`, `GET /state`,
`POST /answer`, `POST /submit`, `GET /result`.

Auth (`/api/auth`): `POST /login`, `GET /session`, `POST /logout`.

Normal admin (`/api/admin`, requires `NORMAL_ADMIN`): `dashboard`, `config`,
`questions`, `options/:id`, `questions/:id/correct`, `guests`, `results`,
`results/:id`, `audit`.

Hidden admin (`/api/hidden-admin`, requires `HIDDEN_ADMIN`): `verify`, `access`,
`codes`, `codes/:questionId/regenerate`, `audit`.

---

## Design decisions

Where the brief left implementation details open, the most secure / maintainable
option was chosen:

- **Single login page, PIN decides the role.** Rather than a discoverable
  `/admin?hidden=true` flag, both PINs are entered on the same `/admin` screen.
  The backend decides the role from which secret matched; a `HIDDEN_ADMIN`
  session is redirected to the separately-served `/hidden` console. This keeps
  the hidden panel undiscoverable while still being a completely separate
  interface with separate, independently-authorized endpoints.
- **404 over 403 for hidden routes.** Concealment beats correctness-of-status
  here: unauthorized access to any hidden page or endpoint returns 404.
- **Server-authoritative timer.** The deadline is computed and stored at
  `start`; the client countdown is cosmetic. Expiry is enforced on every exam
  request and auto-submits, so a manipulated front-end clock cannot extend time.
- **Answer snapshotting at submit.** `assessment_answers` stores the question
  text and correct answer used at grading time, so later edits to the question
  bank never rewrite history.
- **Single attempt per guest.** Once submitted (or expired), a guest cannot
  retake; an in-progress attempt is resumed instead of duplicated.
- **PIN handling.** PINs come from environment variables (never the front-end),
  are bcrypt-hashed in memory, compared in constant time, and rate-limited.
- **Hidden coded-answer format.** First character = correct option, remainder =
  random padding — simple, examiner-friendly, and indistinguishable from a
  reference tag to anyone who doesn't know the scheme. Codes are editable, so a
  different scheme can be adopted at any time from the hidden console.
```
