# Quill — agent instructions

Rules for anyone (human or AI) working in this repo. They come from the owner's
project notes; when they conflict with the code, the code wins and the notes get
fixed.

Project knowledge lives in the Obsidian notes (private, outside the repo):
`Tech/Project Knowledge/Quill/knowledge.md` (overview), `agent.md` (notes
agent), `dock.md` (tab dock + full-screen editor), plus `code-review.md` and
`fix-phases.md`. Read the relevant note before changing that area. If the notes
are unavailable, the code is the source of truth.

---

## Dependencies and tooling

- **Never run `npm install` or `npm ci` locally.** This repo is part of a single
  pnpm catalog workspace at `D:\MANAY\MANAY\Code\Projects`. npm breaks the pnpm
  links. To recover: `pnpm install --force` at the workspace root.
- **`"catalog:"` in `package.json` is normal locally.** A pre-commit hook turns
  it into real versions in the commit; do not "clean it up" by hand. If a git
  operation left SemVer in it, run
  `node scripts/normalize-to-catalog.js <project-folder>` at the workspace root,
  then `pnpm install` there.
- **Never commit with `--no-verify`** — the hook is what keeps `"catalog:"` out
  of GitHub.
- Read `WORKSPACE.md` before any dependency, lockfile, CI or git-hook work.
  Never edit workspace automation for a project task.
- `npm ci` appears only in CI and Docker build files; leave it there.
- Use the project's own scripts: `pnpm dev` / `pnpm build` in `frontend/`,
  `pnpm dev` in `backend/`, and `fast_api/venv/Scripts/python.exe` for FastAPI
  (plain `python` lacks the dependencies).

## Commits and attribution

- **No AI attribution anywhere** — not in commits, PR titles, code comments or
  PR descriptions.
- Commit only when the owner asks. Do not commit unrequested work.
- Small steps, each checked: lint / build / test scripts / a live turn where the
  area needs one.

## Product decisions

- **Never cut, shrink or replace a feature without asking.** "Simpler" or
  "faster" is not a reason on its own. Decide by what is right; effort only
  decides the order of work.
- **Parked items are the owner's call — do not start them unasked.** Examples in
  `dock.md` §1.1 and `agent.md` §1.4 (e.g. a movable dock dot, extra full-screen
  modes, web search, suggestion chips).
- Contradictions between changes are surfaced, never guessed away — in the UI
  (clashes, warnings) and in code review alike.
- If a requested change touches a documented decision ("why it is this way"),
  raise it before implementing rather than silently improving it.

## Testing, data and browsers

- MongoDB and Qdrant are **the live app's instances**. There is no dev database.
  Never write tests against real notes, and never change production data without
  an explicit yes.
- Automated scripts use their own throwaway users (`000000000000000000000001`,
  `…02`) and delete everything they create. The manual/browser test account's
  credentials are in the private project notes — ask the owner; do not add them
  to the repo, fixtures or commits.
- **Ask before any browser automation.** It has crashed the owner's machine
  before. Go slowly, take few screenshots, and leave the test account clean
  (discard test lists, delete throwaway notes and chats).
- Space live agent turns out (about 10 s or more); they spend a shared free-tier
  quota. Real 429s hurt every user.
- FastAPI has no auto-reload on Windows. Any prompt, tool-description or
  tool-flow change needs a restart before a live check, and live turns are
  required — passing scripts do not prove the agent behaves.
- Do not re-run `backend/scripts/reindex-search.js` without asking; it has
  already run against the live index.

## Motion and visual work

- Motion is tuned and load-bearing. Change one thing at a time, then look; do
  not batch motion edits.
- The owner checks motion by eye, on a real phone where the notes say so.
  "Looks right" cannot be established by reasoning about the code.
- Do not "fix" the behaviours listed as intentional in `dock.md` §5 and
  `code-review.md` §5 (per-frame measuring in the dot morph, scale-only bounce,
  no spring on opacity/width, the compaction pill, cache-before-cancel in
  reorders, and similar).
- No bounce on widths, no spring on opacity, titles fade rather than show "…":
  the taste is iOS-like — snappy, fluid, no blink.

## Docs

- `knowledge.md`, `agent.md` and `dock.md` each own one topic ("one place per
  topic"). Update the right note when behaviour changes; describe how it is now,
  not the history (git has the history).
- When the code and a note disagree, fix the note in the same change.
- Do not duplicate the notes inside code comments; point at the rule or keep
  the comment about the "why" the code cannot express.

## Code conventions that bite

- Backend settings are read only in `config/env.js`; do not add new
  `process.env` reads. Required values fail at startup by name.
- Express handlers do not catch just to answer 500: throw `HttpError` and let
  the central handler answer.
- AI service calls go through `services/fastapi.service.js`; the backend uses
  Node `fetch`, not axios.
- Frontend server state goes through TanStack Query and `QUERY_KEYS` — no
  literal query keys, no new per-view caches.
- Media queries come from `constants/breakpoints.js`, so JS and Tailwind agree.
- The agent's safety rules (drafts not direct writes, review before bulk apply,
  exact tags, no permanent delete) are product guarantees: re-check them in code
  before changing anything nearby.
