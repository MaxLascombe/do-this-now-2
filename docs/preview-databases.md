# Preview deployments with their own database

This is optional. With nothing configured, previews behave exactly as before.

Previews are only built for `main` and `preview/<name>` branches (see
[previews.md](./previews.md)), so this applies to those.

## Why

Vercel preview deployments share production's `DATABASE_URL`: one env var
covers Production, Preview and Development. The build only runs
`drizzle-kit migrate` on production builds (`web/scripts/migrate-on-build.sh`).
So a PR that adds a column breaks its own preview. For example, PR #460 adds
`tasks.repeat_until` in migration 0023, and its preview fails with
`column "repeat_until" does not exist`: the new code queries a production
schema that doesn't have the column yet.

Running the migration on previews isn't safe while they share production's
database: it would apply an unmerged PR's schema to production.

The fix is to give each preview its own database. Neon's Vercel integration can
create a copy-on-write Neon branch for every preview deployment and inject that
branch's `DATABASE_URL` into it. Once that's in place, the build can migrate
the branch safely.

## How the build decides

`pnpm build` (in `web/`) runs `scripts/migrate-on-build.sh` and then `vite build`:

| `VERCEL_ENV`           | `MIGRATE_ON_PREVIEW` | Migrations             |
| ---------------------- | -------------------- | ---------------------- |
| `production`           | any                  | run (unchanged)        |
| `preview`              | `1`                  | run, on the preview DB |
| `preview`              | unset / anything else | skipped               |
| unset / `development`  | any                  | skipped                |

It logs one `[migrate-on-build] ...` line saying which case applied. It never
prints the URL. A failed migration fails the build, as on production.

**Only set `MIGRATE_ON_PREVIEW=1` after Preview has its own `DATABASE_URL`.**

## Setup

1. **Install the Neon integration.** Vercel → the project → Integrations (or
   Storage) → Neon. Connect it to the existing Neon project that holds the
   production database. Don't create a new database.
2. **Enable preview branching.** In the integration's settings, turn on creating
   a branch for each Preview deployment. Neon branches from the project's
   default branch (production) by default.
3. **Check Preview's `DATABASE_URL`.** Vercel → Settings → Environment
   Variables. Today there's one `DATABASE_URL` that targets Production, Preview
   and Development. Preview must get its value from the integration instead:
   - Edit the shared `DATABASE_URL` and untick **Preview**, so it covers
     Production (and Development if you want) only.
   - Let the integration provide Preview's `DATABASE_URL`. It sets it per
     deployment, for that deployment's branch.
   - If a shared value still targets Preview, previews keep talking to
     production. Don't do step 5 until this is fixed.
4. **Turn on automatic deletion of obsolete branches** in the integration's
   settings. Without it, each preview's branch stays around after the PR closes
   and counts towards your plan's branch limit.
5. **Set `MIGRATE_ON_PREVIEW=1`** in Vercel → Settings → Environment Variables,
   ticking **Preview only**. Never tick Production or Development.
6. **Redeploy a preview.** Env changes only apply to new deployments.
   Redeploy the latest preview of a PR (or push a commit to it).

## Verify

- **Build log** of the new preview shows
  `[migrate-on-build] running migrations: VERCEL_ENV=preview and MIGRATE_ON_PREVIEW=1`,
  then drizzle's migration output.
- **A migration PR's preview loads.** Open the preview of a PR that adds a
  migration (e.g. #460) and sign in. There's no `column ... does not exist` error.
- **Production is untouched.** In the Neon console, open the production branch
  and check `drizzle.__drizzle_migrations`: the PR's migration isn't there,
  and the table (e.g. `tasks`) doesn't have the new column. It shows up only
  on the preview's branch (named after the git branch or deployment).
- **A non-migration preview** also works. Its build still runs `migrate`,
  which finds nothing new.

## Turn it off

- Delete `MIGRATE_ON_PREVIEW` from Preview (or set it to anything other than
  `1`). Builds go back to skipping migrations on preview.
- Do this **first** if you're going to point Preview back at the shared
  `DATABASE_URL` or remove the Neon integration. Otherwise the next preview
  build migrates production.
- To remove branching entirely, turn off preview branching in the integration
  (or uninstall it), then make the shared `DATABASE_URL` target Preview again.

## Caveats

- **Branches are copies of real production data.** Every preview reads
  (and writes) a snapshot of real users' tasks. Treat preview URLs as
  production-sensitive. Anyone who can open the preview and sign in sees
  their own copied data. Writes stay on the branch and never reach production.
- **Neon plan limits.** Each preview deployment's branch counts towards the
  plan's branch limit (and compute hours while it's active). Automatic
  deletion (step 4) keeps this in check. If the limit is hit, new previews
  fail to get a branch. Delete old branches in the Neon console.
- **The branch snapshot is taken when the branch is created.** Later
  production changes don't show up in an existing preview's branch.
- **Migrations must work on a copy of production.** That's a feature: a
  migration that fails on real data now fails the preview build instead of
  the production one.

### Clerk on previews

Previews use their own `VITE_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`
(the Preview-scoped values; see [clerk-production.md](./clerk-production.md)).
A Clerk production instance only works on its own domain, so previews use the
dev instance. In a different Clerk instance, the same person has a different
`user_...` id. All app data is keyed by that id, so a branch copied from
production **shows no tasks** when you sign in on a preview.

Options:

- **Remap on the branch.** `web/scripts/remap-clerk-user.ts` moves every row a
  user owns (tasks, history, stats, settings, devices) from one id to another
  in one transaction. Run it against the preview's **branch**, never production:
  1. Find the branch's connection string: Neon console → the preview branch →
     Connection details (or Vercel → the deployment → its `DATABASE_URL`).
  2. Get the ids: production instance → Users (the old id) and dev instance →
     Users (the preview id). Sign in on the preview once first so the dev user
     exists, and don't create tasks there yet: the script refuses if the
     preview user already has tasks or history.
  3. From `web/`, with `DATABASE_URL` set to the branch's string for this
     command only:
     `DATABASE_URL='<branch url>' npx tsx scripts/remap-clerk-user.ts <prod_user_id> <dev_user_id>`
     (dry run, prints row counts), then the same with `--apply`.
     Passing it inline overrides `.env`, because `dotenv` doesn't override
     variables already set.
  4. Refresh the preview.

  The remap only lives on that branch, so it has to be redone for each new
  preview branch.
- **Use production's Clerk instance on previews.** Then ids match and copied
  data shows up as-is. But a Clerk production instance only accepts its own
  domain, so this works only if previews are served under it (e.g. a custom
  preview domain on `dothisnow.maxlascombe.com`). It isn't the case today.
- **Accept an empty account.** For many PRs, signing in with a fresh dev user
  and creating a few tasks is enough. The preview still has the schema.
