# Do This Now as a Claude connector (remote MCP)

The web app serves a remote MCP server at **`https://dothisnow.maxlascombe.com/api/mcp`**. With it, Claude (claude.ai on the web, desktop and phone, and Claude Code) can read and act on your tasks. Claude signs in with your Do This Now account through Clerk OAuth, so the connector sees the same tasks as the app.

## Tools

| Tool | Kind | What it does |
| --- | --- | --- |
| `what_to_do_now` | read | The task you're focused on, plus your ranked Top Tasks; a task snoozed far more than usual is marked `stuck: true` |
| `list_tasks` | read | All tasks, with optional search over titles and subtasks |
| `get_task` | read | Full details of one task |
| `get_stats` | read | Streaks, minutes done, heatmap, on-time rate, snooze stats |
| `get_history` | read | Tasks completed on a given day |
| `get_time_breakdown` | read | Minutes per task over a date range (last 90 days by default), with share of total, snoozes and trend, and the same time per goal |
| `get_progress_today` | read | Today's minutes done and to do, streak, lives |
| `create_task` | write | Add a task (due today unless a date is given) |
| `update_task` | write | Change a task's fields, such as its due date |
| `complete_task` | write | Mark done; a repeating task moves to its next occurrence |
| `snooze_task` | write | Hide a task for an hour |
| `unsnooze_task` | write | Bring a snoozed task back |
| `list_goals` | read | Your goals, without archived ones unless asked |
| `create_goal` | write | Add a goal |
| `update_goal` | write | Rename, archive or restore a goal |
| `set_task_goals` | write | Link up to 200 tasks, finished ones included, to goals in one call |

Read tools carry `readOnlyHint`, so Claude can run them without asking first. There's no delete tool.

Tags were removed from the app. Tool inputs no longer list `tags` (`create_task`, `update_task`) or `tag` (`list_tasks`), but a call that still passes them is accepted and the field is ignored, so older prompts keep working. Outputs no longer carry `tags`.

Tools that depend on "today" take an optional `timeZone` (an IANA name such as `Europe/Paris`). Without it they use `MCP_DEFAULT_TIME_ZONE` from the environment, or UTC.

### Goals

A task's `goal` is one value, in every tool that reads or writes it: a goal id, `"upkeep"` (necessary, but not work on any goal), or `"unclassified"` (nobody has decided yet). `create_task` and `update_task` take it, and `list_tasks` can return only the unclassified tasks (`unclassifiedOnly`).

Claude proposes, you approve: the tool descriptions tell Claude to show its proposed link for each task and save only the ones you agree to. Goals themselves are yours to name. They can be archived but not deleted, so past time keeps its name.

`set_task_goals` also accepts tasks that no longer exist (finished one-offs, deleted tasks), by the `finishedTaskId` that `get_time_breakdown` returns. Linking one covers every finished task with the same title. If any goal id is wrong, nothing is saved; unknown task ids come back in `notFound`.

### `get_time_breakdown`

Takes optional `startDate` and `endDate` (inclusive), `limit` (default 50 tasks) and `timeZone`. Each day starts at midnight in that time zone, with the offset that applied on that day, so a range can cross a clock change.

- **Tasks** are sorted by tracked minutes. Each has its share of all tracked time, a running cumulative share, and a trend against the same number of days just before the range. `totals` covers every task, and `omittedByLimit` says what the limit left out.
- **Grouping**: a renamed task stays one row under its latest title. Tasks with the same title (ignoring case and extra spaces) are one row, so a deleted and recreated task is counted together.
- **Goals**: `goals` has minutes, share and change per goal, plus `upkeep` and `unclassified`. Active goals are listed even at zero. Time counts toward each task's current goal, including completions from before it was linked, so linking a task today makes its whole history useful. A task that no longer exists takes the goal of a current task with the same title if there is one, else the goal it had when it was last done or was given since. `goalTimeRule` says this in the result.
- **Time that may be off**: `nearZeroCompletions` counts completions with under 30 seconds tracked. `estimatedCompletions` counts those from before time tracking began (mid-May 2026), which use the planned time.
- **Snoozes** include snoozes of a single subtask, because the log doesn't tell the two apart, and snoozes that were undone. Logging began on 12 May 2026. Snoozes of tasks that no longer exist, including completed one-offs, are only counted in `totals.unattributedSnoozes`; those tasks show `snoozes: null`.
- `notes` spells out whichever of these limits apply to the range.

## One-time setup (Clerk dashboard)

Do these on the **production** instance, and on the **development** instance if you want to test locally:

1. **Configure → OAuth applications → Client onboarding**: turn on **Publish CIMD support** (Client ID Metadata Documents, the current MCP way for clients to register) and, for older clients such as some MCP Inspector versions, **Publish DCR support** (dynamic client registration, which Clerk marks deprecated). With both off, Claude can't register as an OAuth client and connecting fails.
2. **Add the MCP server to the instance in the Clerk dashboard** (its MCP servers section), with the endpoint URL as its resource: `https://dothisnow.maxlascombe.com/api/mcp` on production, `http://localhost:3100/api/mcp` on development. Until an MCP server is added, Clerk issues tokens with no `aud` claim. The endpoint rejects those tokens with a 401, and the dev server logs `Clerk warning: an OAuth token was rejected because its aud claim is missing`.
3. Check that the same page lists the `profile` and `email` scopes. The endpoint requires both, the same as Clerk's MCP examples.
4. Optional: set **`MCP_DEFAULT_TIME_ZONE`** in Vercel (Production), for example `Europe/London`.
5. Optional: if the app answers on more than one domain, set **`MCP_RESOURCE_URLS`** to the exact endpoint URLs, comma-separated. By default the endpoint uses the origin of the request.

The endpoint uses the Clerk keys the app already has (`VITE_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`). It needs no new secrets. Clerk's MCP activity reporting is turned off (`reporting: false`).

## Add it in claude.ai (web, desktop, mobile)

1. Go to **Settings → Connectors → Add custom connector**.
2. Name: `Do This Now`. URL: `https://dothisnow.maxlascombe.com/api/mcp`. Leave the advanced OAuth fields empty, because CIMD or DCR handles them.
3. Click **Connect**, sign in to Do This Now in the Clerk window, and approve.
4. In a chat, turn the connector on from the tools menu. A connector added on the web also shows up in the desktop and mobile apps.

## Add it in Claude Code

```bash
claude mcp add --transport http do-this-now https://dothisnow.maxlascombe.com/api/mcp
```

Then run `/mcp` in Claude Code, pick `do-this-now`, and choose **Authenticate** to sign in through the browser.

## How it works

- `web/src/routes/api/mcp.ts` is the endpoint. It's stateless Streamable HTTP built with `createMcpHandler` from `@modelcontextprotocol/server`, so it runs on Vercel functions with no sessions. It serves both the 2026-07-28 protocol and the 2025-era protocols.
- `clerkInstrumentHandler` from `@clerk/mcp-tools/fetch` verifies the bearer token with Clerk (`acceptsToken: 'oauth_token'`, audience = the endpoint URL). If the token is missing or invalid, it answers with a `401` and a `WWW-Authenticate` challenge that points at the protected-resource metadata.
- `/.well-known/oauth-protected-resource/api/mcp` serves the RFC 9728 metadata, which names the Clerk instance as the authorization server. `/.well-known/oauth-authorization-server` passes through Clerk's RFC 8414 metadata for older clients.
- The tools (`web/src/server/mcp/tools.ts`) call the same server library as the REST API, with the token's Clerk `userId`.

## Testing locally

```bash
pnpm --filter web exec vite dev --port 3100 --host 0.0.0.0
npx @modelcontextprotocol/inspector
```

In the Inspector, choose transport **Streamable HTTP** and URL `http://localhost:3100/api/mcp`. Then **Open Auth Settings → Quick OAuth Flow** and sign in with a development-instance account. This needs CIMD or DCR turned on for the development instance.
