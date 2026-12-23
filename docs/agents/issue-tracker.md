# Issue tracker: local files

Issues and specs for this repo live as local Markdown files. No GitHub Issues, `gh` CLI, or network access is used.

## Conventions

- **Ticket location**: `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). One ticket per file, never a single combined file.
- **Ticket shape**: title, **What to build**, **Blocked by**, **Status**, and acceptance-criteria checkboxes. Use the local ticket template.
- **Blocking**: each ticket's **Blocked by** line names blocking tickets by number and title, or "None (can start immediately)". A ticket is unblocked when every blocker is complete.
- **Status**: use the triage status strings from `docs/agents/triage-labels.md`. When all acceptance criteria are checked, set **Status:** `done`.
- **Create a ticket**: write a new file under `.scratch/<feature-slug>/issues/`, creating parent directories as needed.
- **Read a ticket**: read the matching file directly.
- **List tickets**: list files under `.scratch/<feature-slug>/issues/`.
- **Frontier**: tickets with `Status: ready-for-agent` whose **Blocked by** is "None" or whose blockers all have `Status: done`.
- **Complete/close**: check all acceptance criteria and set **Status:** `done`.
- **Comment/update**: edit the ticket file directly.

## When a skill says "publish to the issue tracker"

Write one ticket file per ticket under `.scratch/<feature-slug>/issues/<NN>-<slug>.md`.

## When a skill says "fetch the relevant ticket"

Read it from `.scratch/<feature-slug>/issues/`.

## Wayfinding operations

Used by `/wayfinder`. The **map** is `.scratch/<feature-slug>/map.md`, holding Notes / Decisions so far / Fog. Child tickets are files under `.scratch/<feature-slug>/issues/`. Once resolved, record the decision in the map and set the ticket's **Status** to `done`.
