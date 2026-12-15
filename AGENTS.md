# Quill — agent instructions

Rules for anyone (human or AI) working in this repo. They come from the owner's project notes; when they conflict with the code, the code wins and the notes get fixed.

## Project knowledge & routing

Project knowledge is maintained in the private Obsidian notes outside the repo (`D:\MANAY\MANAY\Obsidian\Tech\Project Knowledge\Quill\`). If available, read the relevant note before changing that area. If the notes are unavailable, the code is the source of truth.

| If you are touching… | Read first |
|---|---|
| Architecture, frontend/UI (Visual Language), data models, routes, auth | `knowledge.md` |
| Notes agent (loop, tools, bulk changes, SSE) | `agent.md` |
| Tab dock, full-screen editor, toasts, motion | `dock.md` |
| Workspace environment, tooling, dependencies, Git state | `../WORKSPACE.md` (at the parent code workspace root, if present) |

---

## Environment and tooling

- If a parent workspace guide exists (`../WORKSPACE.md`, at the parent code workspace root), it strictly governs the local environment, tooling, and workspace workflows. Consult it before performing any environment, package, Git state change (commit, hook, stash, reset, checkout, pull), or workspace-level task.
- Use `pnpm` for local package scripts (`pnpm dev`, `pnpm build`, `pnpm lint`) in `frontend/` and `backend/`.
- Run the FastAPI microservice from its local virtual environment: `fast_api/venv/Scripts/python.exe` (system `python` lacks required packages).

## Commits and attribution

- **No AI attribution anywhere** — not in commits, PR titles, code comments or
  PR descriptions.
- Do not add credentials to the repo, fixtures, or commits.
- Commit only when asked to. Do not commit unrequested work.

## Decisions and scope

- **Never cut, shrink or replace a feature without asking.** "Simpler" or "faster" is not a reason on its own. Decide by what is right; effort only decides the order of work.
- Parked items are the owner's call; do not start them unasked.
- If a requested change touches a documented decision, raise it before implementing rather than silently doing it.
- For new Obsidian Quill docs, explain briefly why and ask first; for the codebase, notify the owner of any new files added and why.
- When feedback says something looks or works badly, fix the underlying cause rather than deleting or reverting the feature. When asked to adjust UI, don't restyle unrelated visuals or alter tuned motion, without raising it first.
- If a request is ambiguous or two changes conflict, surface the conflict and ask; never silently guess.
- Check facts in the code before proposing changes, trace a fix through what it touches along with any downsides or trade-offs, and state anything left unverified.
- Cut filler, not substance; keep relevant technical specifics and explain the reasoning or mechanism clearly when the task calls for it.

## Testing, data and browsers

- MongoDB and Qdrant are **the live app's instances**. There is no dev database. Never change production data without an explicit yes.
- Manual, browser, UI tests use `test@gmail.com` (credentials in `knowledge.md` or ask the owner); clean up by discarding test lists and deleting only throwaway notes and chats you created.
- Ask before starting browser automation.
- Automated backend scripts (`backend/scripts/test-*.js`, `scripts/lib/harness.js`) use separate throwaway IDs only (`000000000000000000000001`, `…02`) and wipe everything they create.
- FastAPI has no auto-reload on Windows. Any prompt, tool-description/flow change needs a restart before a live check/turn — passing scripts do not prove the agent behaves.

## Motion and visual work

- Motion is tuned and load-bearing. Avoid batch motion edits, and verify whether seemingly redundant layout/animation code is load-bearing before removing it.
- Owner can preview changes on a real mobile phone over the same Wi-Fi; mention when mobile visual or touch checking helps.
- Before editing dock or editor motion, read `dock.md` §5–6 for intentional behaviors.
- Keep motion iOS-like — snappy, fluid, no blink.

## Docs and code comments

- `knowledge.md`, `agent.md` and `dock.md` each own one topic ("one place per topic"). Update the right note when behaviour changes; describe how it is now, not the history.
- Keep code comments concise and about the "why" that the code cannot express, especially around heavily iterated or non-obvious logic.

## House rules

- Read backend env vars only through `backend/config/env.js` (validates required keys at startup); do not add raw `process.env` reads.
- Throw `HttpError` (`backend/utils/http-error.js`) for expected HTTP errors and let Express 5's central handler in `backend/index.js` reply; do not catch just to return 500.
- Frontend server state goes through TanStack Query and `QUERY_KEYS` — no literal query keys, no new per-view caches.