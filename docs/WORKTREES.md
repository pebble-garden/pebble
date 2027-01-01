# Working in parallel

Use `git worktree list` to locate the active checkouts. Run `git status -sb`
inside the one you intend to edit. A checkout belongs beside the repository
so another branch's search, test runner and Git status stay independent.

| Local checkout example | Purpose |
| --- | --- |
| `Projects/meet-people` | Primary checkout |
| `Projects/pebble-worktrees/dev` | Integration on `dev` |
| `Projects/pebble-worktrees/design` | Prototype and Pebble UI on `feat/design-system` |

From the primary checkout, use a fresh branch and unused path for new work.

```sh
git fetch origin
git worktree add -b feat/example ../pebble-worktrees/example origin/dev
cd ../pebble-worktrees/example
pnpm install --frozen-lockfile
```

Use Node 22. Keep each checkout's dependencies, local configuration and build
output separate. Run one local stack at a time unless ports and Compose project
names are isolated. Open the desired folder directly in your editor.

Use Conventional Commits, push the named topic branch and review the diff
against its intended base before opening a PR. Check for prerequisite commits
if your base includes other features. Integration runs on `dev`. Changes to
`main` can deploy production. Confirm the intended release first.

Use `git branch --merged origin/dev` to review local cleanup candidates. Check
worktree registration, ownership and pending PRs before retiring a branch.
Move a linked checkout with `git worktree move` from the primary checkout.
