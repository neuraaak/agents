# agents

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://github.com/neuraaak/agents/actions/workflows/02-tag-sync.yml/badge.svg?branch=main)](https://github.com/neuraaak/agents/actions/workflows/02-tag-sync.yml)

One set of personal instructions for every AI coding agent. The rules are
written once in `rules/common/`, and an installer distributes them to each
provider's own instructions file.

Two distribution mechanisms, because providers differ:

| Provider     | Target file                                           | How rules get there                                                                 |
| ------------ | ----------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Claude Code  | `~/.claude/CLAUDE.md`                                 | `~/.claude/rules/` links to `rules/common/`, which Claude Code discovers on its own |
| Gemini CLI   | `~/.gemini/GEMINI.md`                                 | inlined at install time                                                             |
| Codex        | `~/.codex/AGENTS.md`                                  | inlined at install time                                                             |
| Mistral Vibe | `~/.vibe/AGENTS.md`                                   | inlined at install time                                                             |
| Kimi Code    | `$KIMI_CODE_HOME/AGENTS.md` (default `~/.kimi-code/`) | inlined at install time                                                             |

Only Claude Code has a usable import mechanism. For the others the rule text
is copied into the generated file, so **editing a rule means re-running the
installer**. For Claude Code an edit is live, no regeneration needed.

## Install

Windows:

    install-config.cmd --claude --gemini --codex --vibe --kimi

Linux, macOS, WSL:

    ./install-config.sh --claude --gemini --codex --vibe --kimi

Pick only the providers you use; with no option at all, `--claude` is assumed.
Both scripts take the same options and are idempotent — run them again after
editing a rule or a template.

## Check an installation

    install-config.cmd --verify      # Windows
    ./install-config.sh --verify     # elsewhere

It writes nothing. It re-renders what the templates produce today, compares it
with what is actually installed, checks the link and reports a non-zero exit
code if anything is off.

## Tests

    bash tests/test-install-config.sh

Covers the rendering mechanics and the installer's guards against a rule file
outside `rules/`. It uses its own fixtures and a temporary `HOME`; it never
touches a real installation.

The memory tool uses Node's built-in SQLite support (Node 24 recommended):

    node --test tests/test-memory.mjs

These tests use temporary stores, including import fidelity, scope isolation,
revision conflicts, Markdown fallback edits and database backups.

## Shared memory

Memory uses SQLite first, the existing Markdown files when compatible Node
is unavailable, and native harness memory as a final read-only recovery source.
No package installation is needed. The rules tell each agent how to choose the
backend; the installer does not require Node and does not migrate user data.

Each context has its own `memory.sqlite3` under its resolved store root.
The personal root is this repository's `memory/`; professional roots remain
external. The CLI always requires an absolute `--root` to avoid routing a work
memory into the personal store by default.

    node scripts/memory.mjs status --root /absolute/store
    node scripts/memory.mjs sync --root /absolute/store --project /absolute/project
    node scripts/memory.mjs search --root /absolute/store --project /absolute/project --query "topic"
    node scripts/memory.mjs get --root /absolute/store --project /absolute/project --id UUID
    node scripts/memory.mjs insert --root /absolute/store --input /path/to/fact.json
    node scripts/memory.mjs update --root /absolute/store --id UUID --revision 1 --input /path/to/patch.json
    node scripts/memory.mjs backup --root /absolute/store

Insert JSON contains `scope`, `name`, `summary`, `content` (Markdown) and `type`:

    {
      "scope": "global",
      "name": "review-preference",
      "summary": "How the user wants reviews presented",
      "content": "Present findings by severity, with supporting evidence.",
      "type": "user",
      "tags": ["review"]
    }

For project facts, use `"scope": "project"` and pass `--project` to every
operation. With no project, search/get read only the global layer; with a
project they read global plus that project. Use `--read-only` for stores that
must not be maintained, such as the personal global layer at work.

Update JSON contains only changed fields. IDs and creation times stay stable;
the expected revision protects against concurrent overwrites. Set `outdated`
to `true` to retire a fact without deleting it. Searches omit retired facts
unless `--include-outdated` is supplied. Optional fields are `tags`,
`verified_at` (UTC timestamp) and `commit_sha`. Unknown provenance stays null.

Search returns summaries and short excerpts, with `--limit` (default 10,
maximum 100), `--offset` and `next_offset` for pagination. `--tag` filters tags;
`get` reads the full entry. There is no storage quota or automatic semantic
rewriting of facts.

Search matches word prefixes and combines the terms with AND. Search and get
open the database read-only: they do not register or rename projects. A missing
remote does not discard the identity already attached to the local path.

`sync` imports active `global/` and `projects/` facts, ignoring backup folders.
It preserves the Markdown body, source path, code, tables and wiki links;
legacy headers gain IDs and revisions on the first CLI sync, allowing identity
to survive a database rebuild. It does not split facts or infer historical
verification dates. Repeated syncs are idempotent. Existing project slugs
attach to a normalized Git remote when
the project is opened, falling back to its path when no remote is available.
Old folders are not guessed or merged automatically.

SQLite writes refresh affected Markdown facts and indexes for fallback use.
Without Node, edit those same files and indexes, preserving any IDs and
revision metadata. Run sync when Node returns. A divergence between SQL and
Markdown reports `MIRROR_CONFLICT` instead of overwriting either side. Avoid
editing Markdown concurrently with tool writes. If SQL commits but a mirror
refresh fails, the CLI reports `SQLITE_COMMITTED_MIRROR_PENDING`; inspect the
files and rerun sync after resolving the cause. Never reset a database to
silence such an error.

Malformed or conflicting facts are skipped individually and listed by path in
the JSON `errors` returned by sync. Unrelated inserts/updates can proceed and
include those diagnostics in `warnings`; a write targeting a skipped fact is
rejected. Failed exports are also isolated; `mirror_pending: true` means the
written fact is saved in SQLite but its Markdown fact or index needs a retry.
Database corruption and other fatal SQLite errors still stop the operation.
Inspect diagnostics even when the command exits successfully.

Frontmatter supports plain or quoted scalar metadata, inline tag lists and
YAML block tag lists. Descriptions such as `[WIP] chantier` stay plain text.
Unsupported complex YAML is reported for the affected file rather than
interpreted loosely or allowed to block unrelated facts.

Backups use SQLite's backup API and stay in a `backups/` folder next to the
database (`<root>/backups/` by default). Stores and backups are local data; do
not commit them or copy a live database file without its transaction state.
The personal store is already gitignored.

### Shared professional store

A store synchronized between workstations (Teams/OneDrive) keeps Markdown as
the only shared data, and each workstation keeps its own SQLite cache:

    node scripts/memory.mjs sync --root /shared/memory --layout pro --db /local/pro.sqlite3 --project /absolute/project

- `--db` places the database outside the store; `--layout pro` requires it and
  refuses a path inside the shared root. Backups follow the database.
- Layers: `global/`, `users/<identity>/` (last segment of the home folder,
  lowercased; other users' folders are never read), `projects/<project>/` and
  `projects/<group>/<project>/`. A project folder is named after the remote
  repository, otherwise the root folder, never the clone path. Two folders with
  the same project name are reported as `PROJECT_NAME_CONFLICT`.
- Insert `"scope": "user"` writes to `users/<identity>/`; search and get read
  that folder with the global layer.
- A newer revision written by another workstation is imported as is; only a
  change on both sides is a conflict. A clean fact whose file disappeared from
  the store leaves the cache (`removed` in the sync result).
- A OneDrive conflict copy (`<fact>-<WORKSTATION>.md`, `MEMORY-<WORKSTATION>.md`)
  is reported as `SYNC_CONFLICT_COPY` and blocks writes to its original until
  the copy is merged and deleted.
- Search and get read the local cache: sync at session start to see
  colleagues' changes.

## Add a rule

1. Write the rule in a new file under `rules/common/`.
2. Add a line for it in `rules/index.md`, and a `{{INCLUDE:common/<file>.md}}`
   line in `templates/AGENTS.template.md` and `templates/GEMINI.template.md`.
3. Re-run the installer (`install-config.cmd` or `./install-config.sh`) with
   the same options as before, then `--verify`.

## Release

The version lives in the `VERSION` file, the single source of truth.

1. Bump it on a branch: `scripts/bump-version.sh X.Y.Z`, and move the
   `Unreleased` entries of `CHANGELOG.md` under the new version.
2. Merge the pull request into `main`.

On that push, the `02 · Tag Sync` workflow runs CI as a gate and, if tag
`vX.Y.Z` does not exist yet, creates it and publishes a GitHub Release with
notes generated by [git-cliff](https://git-cliff.org/) from the commits since
the previous tag. A merge that leaves `VERSION` unchanged releases nothing.

## Layout

    rules/common/     the rules themselves, the single source of truth
    rules/index.md    a map of the repository, deliberately NOT loaded as a rule
    templates/        one template per provider, with {{AGENTS_DIR}} and {{INCLUDE:}}
    scripts/          version maintenance and the shared memory CLI
    memory/           the agents' memory store, local to the machine (gitignored)
    tests/            the installer's test suite

Rules for a professional context are not in this repository: set
`AI_INTERNAL_RULES` to an absolute path outside it, holding at least an
`index.md`. See `rules/common/internal-context.md`.

## License

MIT — see [LICENSE](LICENSE).

Sections 1–4 of `rules/common/coding-behavior.md` are adapted from
[andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills)
by Jiayuan Zhang, published under the MIT License.
