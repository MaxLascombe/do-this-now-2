# Preview deployments are opt-in

Vercel only builds `main` (production) and branches named `preview/<anything>`.
Every other branch and PR gets **no Vercel deployment at all**, so it doesn't
count toward the plan's deployment limits.

This is set in the root `vercel.json`:

```json
"git": {
  "deploymentEnabled": {
    "main": true,
    "preview/**": true,
    "*": false,
    "**": false
  }
}
```

Vercel matches each branch against every key (minimatch globs). If any matching
key is `true`, the branch deploys. So `main` and `preview/...` deploy, and
everything else is caught by `*` / `**` and doesn't. `*` alone wouldn't be
enough: it doesn't match a `/`, so `claude/foo` would still deploy. `**` covers
those.

## How to get a preview

Push the commit you want to see to a branch that starts with `preview/`:

```sh
# from the branch you're working on
git push origin HEAD:preview/<name>
```

- Vercel builds it and comments the preview URL on the commit (and on a PR if
  one is open from that branch).
- Push again to the same `preview/<name>` branch to rebuild it.
- Delete it when you're done: `git push origin --delete preview/<name>`.
  Neon's integration then cleans up that preview's database branch (if
  automatic deletion is on, see [preview-databases.md](./preview-databases.md)).

Alternatively, open the PR from a `preview/<name>` branch from the start. Its
preview then rebuilds on every push, like before.

Other ways to get a one-off preview, without a branch:

- Vercel dashboard → the project → Deployments → **Create Deployment**, pick
  the branch or commit. Manual deployments aren't affected by
  `deploymentEnabled`.
- `vercel deploy` from a checkout with the Vercel CLI (needs a logged-in CLI).

## Claude side sessions

- **Don't push to `preview/` by default.** Push to your usual `claude/...`
  branch. No preview is built, and that's intended.
- **Only when the user asks for a preview** (or the task can't be checked
  without one, and you've told them), push the same commit to
  `preview/<topic>` with `git push origin HEAD:preview/<topic>`. Tell the user
  the branch name; the URL shows up in the Vercel comment on the commit/PR.
- Delete the `preview/` branch once the user is done with it.

## Previews with their own database

Everything in [preview-databases.md](./preview-databases.md) still applies to
the previews that are built: `MIGRATE_ON_PREVIEW=1` and the Neon branch per
preview work the same way. They're just created for fewer branches.

## The Vercel check on PRs

A PR from a non-`preview/` branch has no Vercel status at all. CI
(`typecheck + test + build`) still runs on every PR and is what should gate
merges. If branch protection on `main` requires a status named `Vercel`, PRs
without a preview would wait forever: remove `Vercel` from the required checks
(GitHub → Settings → Branches / Rules → `main`) and keep `typecheck + test +
build`.

## Why this and not an Ignored Build Step

An Ignored Build Step (`ignoreCommand`) runs after Vercel has already created
the deployment: it only cancels the build. The canceled deployment still shows
up in the list, and Vercel's docs don't promise it's left out of the
deployment counts (community reports say it isn't). `git.deploymentEnabled: false`
stops Vercel from creating the deployment in the first place, which is what
saves the quota.
