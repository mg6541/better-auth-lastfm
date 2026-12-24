# GitHub Issues

Track issues and specifications in `mg6541/better-auth-lastfm`. Use the
GitHub CLI (`gh`) from the repository root. Before creating the first issue
of a session, run `gh repo view --json nameWithOwner`. If it points elsewhere,
confirm the target with the user before filing anything.

## Working with issues

- To publish a spec or ticket, use `gh issue create --title "..." --body-file -`
  with the body on standard input.
- To fetch a ticket, use `gh issue view <number> --json number,title,body,labels,comments`.
- To list open issues, use `gh issue list --state open --json number,title,body,labels,comments`.
  Add `--label <label>` to filter by triage status.
- To change labels, use `gh issue edit <number>` with `--add-label` or
  `--remove-label`. Use the names in `docs/agents/triage-labels.md`.
- To explain a resolution, use `gh issue comment <number> --body "..."`
  before running `gh issue close <number>`. Post the explanation separately
  so it reaches the thread even if the issue has already closed.

## Sub-issues and dependencies

Use GitHub's native sub-issues to group work and native dependencies to
record blockers. A child can start when all its blockers are closed.

- Link a child with `gh issue edit <parent> --add-sub-issue <child>`.
- Record a blocker with `gh issue edit <child> --add-blocked-by <blocker>`.
- Count open blockers with
  `gh api repos/{owner}/{repo}/issues/<child> --jq .issue_dependencies_summary.blocked_by`.

If the installed CLI lacks these flags, use `gh api`. Look up the numeric
database ID of the child or blocker with
`gh api repos/{owner}/{repo}/issues/<number> --jq .id`.

- For sub-issues, use `gh api --method POST repos/{owner}/{repo}/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`.
- For blockers, use `gh api --method POST repos/{owner}/{repo}/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`.

If the repository lacks either feature, start the child body with
`Part of #<parent>` or `Blocked by: #<number>` as applicable. Add the child
to the parent's task list when native sub-issues are unavailable.

## Pull requests

**PRs as a request surface: no.**

Keep external pull requests out of the issue triage queue. Issues and pull
requests share numbers, so check the resource type before triaging a bare reference.

## Wayfinding

Use one issue labeled `wayfinder:map` for the map. Link its tickets as
sub-issues and label each by type with `wayfinder:research`,
`wayfinder:prototype`, `wayfinder:grilling`, or `wayfinder:task`.

Read the map's sub-issues in order using
`gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues` or use the
map's task list. Choose the first open ticket with no assignee and no open
blockers. Claim it with `gh issue edit <number> --add-assignee @me` before
making other changes. On resolution, comment with the outcome, close the
ticket, and add a summary and link under `## Decisions so far` on the map.
