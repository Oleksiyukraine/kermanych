# Documentation index: chunks no longer than the limit, none that is only a heading

- **Date:** 2026-12-31
- **Branch:** `feature/fix-doc-chunker-size-limits`
- **Origin:** delegated by the session «Зроби загальний аналіз функціоналу.».

## Goal

A chunk of the cloud documentation index must be a passage a search can find: not over the chunker's
limit and not empty. The task counted, on 2026-12-31 in `project_doc_chunks` (5 projects, 34,761
chunks), 2,584 chunks over 4000 characters (the longest 40,594) and 1,992 that are one heading line.
These numbers are the task's; they were not queried again here.

## Context

The chunker is `packages/core/src/doc-chunk.ts`; its only caller is `DocIndexService`
(`apps/api/src/docs/doc-index.service.ts`). Before this change:

- the paragraph packer closed a piece on the first blank line after the limit was passed, so a piece
  was over the limit by up to a whole paragraph;
- a paragraph over the limit (a table, a code block, a list) was kept whole on purpose;
- a heading counted as text, so a heading followed by a subheading became a chunk of one line.

The indexer skips a file whose SHA-256 equals `project_doc_index_state.file_hash`, so a better chunker
alone would not reach files already in the index.

## Decisions

1. **The limit stays 4000 characters and is now hard.** A section is split at blank lines, a paragraph
   over the limit between its lines, and only a single line over the limit is cut inside. The pieces of
   such a line share its number and nothing else joins them, so all other spans stay apart.
2. **The first lines of an oversized paragraph join the piece before it when they fit.** A heading and
   the sentence before a table stay with the table's first rows. *Rejected:* always closing the piece
   before an oversized paragraph: it leaves the heading alone, and more short chunks.
3. **A piece that is only the section's heading is dropped,** also when a split would leave one (a
   heading, then a paragraph that fills the limit).
4. **A long line is cut one character earlier where the cut would tear a surrogate pair.** Postgres
   refuses half of a pair in JSON, and the file would never index.
5. **The chunker's version is a prefix of the file hash:** `2:<sha256>`. `file_hash` is free text that
   only the indexer reads, so there is no migration and no change to `docs-rag`. A hash without a prefix
   (everything indexed so far) matches nothing and is indexed again. *Rejected:* a column for the
   version: a migration and a redeploy of the function for the same result.
6. **Headings are not added to the embedded text, and code fences are not balanced in the pieces**
   (decided in the task).

## Consequences

- **The words of a heading without its own text are no longer searched.** Both halves of the search read
  `content` only (the embedding in `docs-rag/index.ts`, the generated `fts` column); `heading_path` is
  only returned with a result. This follows from the task's decision not to add headings to the text.
- **Mixed versions.** An older app stores the hash without a prefix, the new one with it. While both pull
  the same project, each Pull indexes the whole project again with its own chunker. It ends when every
  machine has the new version.
- The first Pull after the update indexes every documentation file of the project, in the usual requests
  of at most 100 chunks. The task estimates at most $0.40 for all projects together.

## Changes

- `packages/core/src/doc-chunk.ts`: the split rules, `DOC_CHUNKER_VERSION`; exported from `index.ts`.
- `apps/api/src/docs/doc-index.service.ts`: the hash carries the version.
- `packages/core/test/doc-chunk.spec.ts`, `apps/api/test/doc-index.spec.ts`: the cases below. The test
  that a lone heading gives a chunk stated the old rule and is replaced.

## Verification

- The new tests ran on the old code first: 9 of 15 failed in `doc-chunk.spec.ts`, 3 of 8 in
  `doc-index.spec.ts`. After the change `vitest run --maxWorkers=4` in `packages/core` passes (816
  tests), and so does `test/doc-index.spec.ts` in `apps/api` (8).
- `pnpm --filter @kermanych/core build` and `pnpm --filter @kermanych/api typecheck`: clean.
- The old and the new chunker over this repository's documents, before this change's own documents
  were written:

  | Document | Chunks | Longest | Over 4000 | One line |
  | --- | --- | --- | --- | --- |
  | `kermanych/README.md` | 111 → 153 | 22,781 → 4,000 | 45 → 0 | 0 → 0 |
  | `docs/specs/2026-10-23-minion-auto-run.md` | 25 → 27 | 9,214 → 3,996 | 5 → 0 | 1 → 0 |
  | `docs/specs/2026-12-05-multi-repo-tasks.md` | 13 → 12 | 5,792 → 3,943 | 1 → 0 | 2 → 0 |
  | `docs/specs/2026-12-22-agent-team-workflow.md` | 20 → 20 | 4,340 → 3,983 | 1 → 0 | 1 → 0 |
  | all 284 files (`docs/`, `kermanych/docs/`, README) | 3,091 → 3,111 | 22,781 → 4,000 | 401 → 0 | 151 → 2 |

  README had been edited for this change when it was measured. In the last row 139 of the 151 were a
  heading alone, and none is now; the 2 left are one line of text. The same run checked that every line
  with text, headings aside, is in a chunk, and that each chunk equals the lines of its span (spaces
  at its end aside).
- **Not verified:** an index of the cloud project. It runs on users' machines after the release.

## Documentation impact

`kermanych/README.md`, «Documentation index»: how a file is split, and that a new chunker version indexes
every file again.
