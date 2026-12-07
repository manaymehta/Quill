# Quill — agent instructions

Rules for anyone (human or AI) working in this repo. They come from the owner's
project notes; when they conflict with the code, the code wins and the notes get
fixed.

## Project knowledge & routing

Project knowledge is maintained in the private Obsidian notes outside the repo (`D:\MANAY\MANAY\Obsidian\Tech\Project Knowledge\Quill\`). If available, read the relevant note before changing that area. If the notes are unavailable, the code is the source of truth.

| If you are touching… | Read first |
|---|---|
| Architecture, data models, routes, auth | `knowledge.md` |
| Notes agent (loop, tools, bulk changes, SSE) | `agent.md` |
| Tab dock, full-screen editor, toasts, motion | `dock.md` |
| Workspace environment, tooling, dependencies | `../WORKSPACE.md` (at the parent code workspace root, if present) |

---

## Environment and tooling

- **Parent workspace**: If a parent workspace guide exists (`../WORKSPACE.md`, at the parent code workspace root), it strictly governs the local environment, tooling, and workspace workflows. Consult it before performing any environment, package, or workspace-level actions.
- **Package scripts**: Use `pnpm` for local package scripts (`pnpm dev`, `pnpm build`, `pnpm lint`) in `frontend/` and `backend/`.
- **FastAPI microservice**: Must be run from its local virtual environment: `fast_api/venv/Scripts/python.exe` (system `python` lacks required packages).

## Commits and attribution

- **No AI attribution anywhere** — not in commits, PR titles, code comments or
  PR descriptions.
- Commit only when asked to. Do not commit unrequested work.
- Small checked steps: lint / build / test scripts / a live turn where the
  area needs one.

## Decisions and scope

- **Never cut, shrink or replace a feature without asking.** "Simpler" or
  "faster" is not a reason on its own. Decide by what is right; effort only
  decides the order of work.
- Parked items are the owner's call; do not start them unasked.
- If a requested change touches a documented decision, raise it before implementing rather than silently doing it.
- **Surface conflicts**: If a request is ambiguous or two changes conflict, surface the conflict and ask — never silently guess. In product features (such as agent bulk changes), conflicting actions must be flagged as clashes for user review.

## Testing, data and browsers

- MongoDB and Qdrant are **the live app's instances**. There is no dev database.
  Never write tests against real notes, and never change production data without
  an explicit yes.
- Automated scripts use their own throwaway users (`000000000000000000000001`,
  `…02`) and delete everything they create.
- Manual and browser tests use the dedicated test account: `test@gmail.com` (credentials in private project notes — ask the owner; do not add credentials to the repo, fixtures, or commits).
- **Ask before any browser automation.** It has crashed the owner's machine
  before. Go slowly, take few screenshots, and leave the test account clean
  (discard test lists, delete throwaway notes and chats).
- Space live agent turns out (about 10 s or more); they spend a shared free-tier
  quota. Real 429s hurt every user.
- FastAPI has no auto-reload on Windows. Any prompt, tool-description or
  tool-flow change needs a restart before a live check, and live turns are
  required — passing scripts do not prove the agent behaves.
- Do not re-run `backend/scripts/reindex-search.js` or other maintenance scripts against the live index without asking.

## Motion and visual work

- Motion is tuned and load-bearing. Change one thing at a time, then look; do
  not batch motion edits.
- Owner has the ability to view the changes made on a mobile phone via the same Wi-Fi; mention when required.
- Before editing dock or editor motion, read `dock.md` §5–6 for intentional behaviors.
- No bounce on widths, no spring on opacity, titles fade rather than show "…":
  the taste is iOS-like — snappy, fluid, no blink.

## Docs and code comments

- `knowledge.md`, `agent.md` and `dock.md` each own one topic ("one place per topic"). Update the right note when behaviour changes; describe how it is now, not the history.
- When the code and a note disagree, fix the note in the same change.
- Code comments: keep them about the "why" that the code cannot express.
- Add inline comments explaining rationale behind any heavily iterated or non-obvious logic, to prevent regression in context-free agent sessions.
- All comments to be concise yet informative, avoiding unwanted fluff.

## House rules

- Backend settings are read only in `backend/config/env.js`; do not add new `process.env` reads. Required values fail at startup by name.
- Express handlers do not catch just to answer 500: throw `HttpError` (`utils/http-error.js`) and let the central handler answer.
- AI service calls go through `services/fastapi.service.js`; the backend uses Node `fetch`, not axios.
- Frontend server state goes through TanStack Query and `QUERY_KEYS` — no literal query keys, no new per-view caches.
- Media queries come from `constants/breakpoints.js`, so JS and Tailwind agree.
- The agent's safety rules (drafts not direct writes, review before bulk apply, exact tags, no permanent delete) are product guarantees: re-check them in code before changing anything nearby.
