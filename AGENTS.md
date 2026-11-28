# Vybatron agent guide

Discord music bot (`src/`, discord.js + lavalink-client) with a private web portal
(`portal/server` API, `portal/web` React/Vite PWA), audio services (Lavalink, cipher,
WARP via Docker Compose), and Python ops drivers (`ops/`) that run on one home server (ADR-0010).
Node 24, npm, ESM. Read `README.md` (code map), `docs/adr/` and `docs/GLOSSARY.md`
before designing. The repository is public: never commit secrets, hostnames of
private infrastructure, guild or user IDs, or `.env*` values.

## Verify

Run the narrowest checks that cover your change locally. CI runs everything.
On Windows use `npm.cmd` if `npm.ps1` is blocked.

| Change | Command |
|---|---|
| bot `src/`, `tests/*.test.js`, agent docs/scripts | `npm test` (or `node --test tests/<file>.test.js`) |
| `ops/`, `tests/*_test.py` | `python -m unittest discover -s tests -p '*_test.py'` |
| `portal/server` | `npm run portal:test` |
| `portal/web` | `npm --prefix portal/web run typecheck`, `npm run portal:build`, then `npx playwright test <spec>` in `portal/web` (build before HTTP specs) |
| `portal/android` | in `portal/android` with JDK 21 and the Android SDK: `./gradlew testDebugUnitTest lintDebug assembleDebug`; on a device or emulator, `connectedDebugAndroidTest -Pvybatron.portalOrigin=<origin>` (set `ANDROID_SERIAL` so it never reaches a real phone) |
| portal end-to-end | `npm run portal:integration` (rejects `data:` URLs in built CSS; production CSP) |
| workflows, shell, lint | CI `lint` job: `actionlint`, `shellcheck warp/*.sh tests/*.sh`, `ruff check ops tests` (`pip install -r .github/lint/requirements.txt`) |

Required check: **`Check`**, the CI aggregate enforced by the `main` ruleset.
Never weaken, skip or delete a check to get a pass.

## Workflow

This repository keeps no copies of user-wide skills; the repo rules here and in
`docs/agent-workflow.md` take precedence over skill defaults. Read *Full Send*,
*Releases*, or *Pull requests* in `docs/agent-workflow.md` before doing those steps.

- **Branching:** `<type>/<slug>` from `origin/main` → PR → `main`. `main` is
  the only long-lived branch; do not create a staging branch. One task per
  worktree (`git worktree add -b <branch> ../Vybertron-<slug> origin/main` outside T3).
- **Commits and PRs:** Conventional Commits, plain language, and one request per PR.
  Open PRs as drafts against `main` with the body template from `docs/agent-workflow.md`,
  then mark ready. Update a branch by merging `origin/main`; rebase only a branch only
  you pushed. UI changes include before/after screenshots in the PR, not in the repo.
- **Full Send & Deploy:** a merge to `main` deploys the bot and portal to production
  automatically, so an explicit "Full Send" (or "merge it") authorizes that merge and
  its Deploy, and nothing more. Watch CI and Deploy for the merge SHA and report
  Deploy's conclusion; never re-run Deploy, roll back, or SSH if Deploy fails. Use
  `promote` for version tags, GitHub Releases, and operator audio releases.
- **Merge gate:** `node scripts/pr-gate.mjs <n>` must print `READY` before a
  merge, and an agent merges only with `node scripts/pr-gate.mjs <n> --merge`
  (squash, pinned to the approved head). Never `gh pr merge` directly or `--auto`.
  Full Stop reports the gate verdict and does not merge.
- **CI failures:** at most 3 fix attempts per distinct failure, and one re-run
  for a proven flake. Then report as blocked with logs.

## Hard limits

- **Production mutations require explicit approval:** no container restarts, deploys,
  Deploy re-runs, rollbacks, tags or releases, config/secret/variable edits, Docker
  volume pruning, or ruleset/repository-setting changes without explicit approval for
  that action. Never run the production Compose stack from a development checkout on
  this host.
- **Read-only production diagnostics are allowed** when the user asks to investigate
  alerts or incidents (`journalctl`, `docker ps`/`logs`/`stats`, loopback `/health`,
  `/status`, `/playback`, `/alerts`), without mutating state or exposing secrets,
  `.env` values, or private IDs. Full Send monitoring ends with the Deploy report and
  does not open host diagnostics on its own.
- **Hold paths:** explicit approval is required to merge changes to audio services
  (`docker-compose*.yml`, `docker-compose*.yaml`, `lavalink/`, `warp/`), `ops/`
  (except `*.md`), `.env*.example`, `.github/workflows/`, `.agents/`, `.claude/`,
  `AGENTS.md`, `CLAUDE.md`, `docs/agent-workflow.md`, and `scripts/pr-gate.mjs`.
  `pr-gate.mjs` enforces this.
- **Rulesets:** never bypass rulesets (`--admin`, bypass actors, disabling rules).
  Stop and report instead.
- **Audio proof:** search and metadata success doesn't prove playback. Audio claims
  need decoded canaries and a listening check (`ops/README.md`).
