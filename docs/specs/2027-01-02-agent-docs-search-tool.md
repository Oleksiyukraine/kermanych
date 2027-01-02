# Session agents search the documentation index

- **Date:** 2027-01-02
- **Branch:** `feature/add-agent-docs-search-tool`
- **Origin:** delegated by the session «Зроби загальний аналіз функціоналу.». The second half of the
  owner's decision of 2026-12-31, «refresh on demand first, a search for session agents later»; the first is
  [`2026-12-31-docs-index-on-demand-refresh.md`](./2026-12-31-docs-index-on-demand-refresh.md).

## Goal

The agent of a session gets `search_documentation` on the `kermanych` MCP server it already has: a search of
the cloud index of a project's documentation. Until now only the chat «Проєктна документація» and the Slack
bot read that index, and an agent searched documents with `rg`, in the repositories it has at hand.

## Context

- `searchProjectDocs` (`packages/cloud/src/doc-rag.ts`) searches through the function `docs-rag` under the
  caller's own access and counts the search.
- `DocIndexService.refreshForSearch` compares the index with the checkout and refreshes it in the background,
  at most once in 10 minutes. In a project without an index it builds the first one.
- The `folder` and `path` of a fragment are relative to `project.localRepoPath`, which can be a subfolder of
  the git repository. A session's worktree starts at the root of the repository.

## Decisions

Decided in the task:

1. **One tool, no second «give me the whole section».** The files are in the worktree or in a read-only copy.
2. **Excerpts of up to 1500 characters, 6 by default, 12 at most.**
3. **An agent's search never builds the first index.** A person does, with a question or «Переіндексувати».
   An index that exists is refreshed by the same rules as for the chat.
4. **An agent's search is counted like a person's,** so a Pull refreshes the index again where agents search.
5. **`repository` is any project of the session's workspace** bound on this machine with published folders.
   The cloud checks the access.
6. **The name is `search_documentation`:** `search_project_docs` is docs-harness's, `search_docs` Supabase's.
7. **Listed where `report_finding` is, except to a «Ревізор»:** not to a «Синергія» prototype, a
   «Тестування» run or a «Ревізор», and only when there is a project to search. `tools/list` asks no cloud.
8. **Paths start at the root of the git repository.**

Made here:

9. **The answer says where its paths start,** and names the project's folder when it is not the root. Research,
   «Розслідування» and «Перенесення фічі» sessions work in the checkout itself, so they start in that folder,
   where a path from the root does not open as it is.
10. **When the index could not be compared with the checkout, the answer says so** and still searches.
    Otherwise «nothing matches» would look like an answer about the current documents.
11. **A session whose own project publishes nothing still has the tool** when another project of the workspace
    does. `repository` stays optional in the schema; its description asks to name one, and a call without it is
    refused with the names.
12. **A checkout git cannot read is an error before the search,** not a search with paths that may be wrong.

## Changes

- `apps/api/src/docs/docs-tools.ts`: the tool's definition and `DocsToolsPort`.
- `apps/api/src/docs/doc-search.service.ts`: `DocSearchService`, which decides who gets the tool, runs the
  call and writes the answer.
- `BrowserMcpService.useDocsTools`, the tool in `tools/list` and `tools/call`.
- `DocIndexService.refreshForSearch(projectId, { buildFirst })`; the default, `true`, is the old behaviour.
- `WorktreeService.repoPrefix`: where a folder sits in its git repository.

No change to `docs-rag`, migrations, the chat, Slack or the system prompt.

## Verification

- `pnpm --filter @kermanych/api typecheck`: clean.
- `doc-search.spec.ts` (19 tests; real MCP service, registry, index service and git, a mocked cloud): who is
  listed the tool and who is refused it by name, the names offered, paths of a project in a subfolder (with a
  space, and in Cyrillic), another repository, bounds of the arguments, the cut, full-text only, no index
  (nothing built or searched), the lag with and without a hold, a failed comparison, no sign-in, and the access
  token kept out of an error.
- `doc-index.spec.ts` passes with its expectations untouched, as do the specs of the MCP service, findings,
  triage, delegation, review, «Тестування», «Тестувальник» and «Синергія».
- Live: the whole api (Nest) with an empty registry of its own over a local Supabase with every migration, the
  real `docs-rag`, and the tool called over HTTP with a session's bearer. The index rows were written by a
  script, without embeddings, because there is no Voyage key here.
  - A clone of this repository bound to its `kermanych/` folder: the excerpt came as
    `kermanych/docs/agents/project-docs.md:1-43`, and that path opened from the session's worktree.
  - Another repository was searched by name. A project without an index answered with its folder; no index rows
    appeared and the search was not counted. The two searches before it were counted, one in each project.
  - A new file gave «1 file behind … an update is already running»; the same from another branch gave no lag.
  - Signed out: an error with the reason.

Not verified: a search by meaning and a finished refresh, since both need Voyage (the started refresh ended with
`voyage_unavailable`); the hosted database; a turn of a real model choosing the tool.

## After the merge

Until the maintainer applies `20261231105500_project_doc_search_usage.sql` to the hosted database, agents'
searches work but are not counted, like all others.

## Documentation impact

`kermanych/README.md`: «Documentation index» (the third reader, who gets the tool, refresh and count) and the
list of the `kermanych` server's tools.
