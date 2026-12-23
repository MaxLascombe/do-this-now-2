#!/usr/bin/env node
// PreToolUse hook for the Neon MCP `run_sql` tool.
//
// .claude/settings.json allows run_sql without a prompt. This hook narrows
// that to read-only SQL: a read is let through silently, and anything else
// (writes, DDL, multiple statements, side-effecting functions, or SQL the
// check can't parse with confidence) falls back to a normal permission prompt.
// It errs toward asking: a false "ask" costs one click, a false "allow"
// could cost data.

import { readFileSync } from 'node:fs'

const ask = (reason) => {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: `Not recognised as read-only SQL (${reason}).`,
      },
    }),
  )
  process.exit(0)
}

process.on('uncaughtException', () => ask('the check itself failed'))

let sql
try {
  sql = JSON.parse(readFileSync(0, 'utf8'))?.tool_input?.sql
} catch {
  ask('could not read the tool input')
}
if (typeof sql !== 'string' || !sql.trim()) ask('no SQL given')

// Dollar-quoted bodies can hide anything; don't try to parse them.
if (/\$[A-Za-z_0-9]*\$/.test(sql)) ask('dollar-quoted text')

// Blank out comments, string literals and quoted identifiers so keywords
// inside them neither trigger nor hide a match.
const stripped = sql
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/--[^\n]*/g, ' ')
  .replace(/[Ee]?'(?:[^']|'')*'/g, "''")
  .replace(/"(?:[^"]|"")*"/g, '""')
  .trim()
  .replace(/;\s*$/, '')
  .toLowerCase()

if (stripped.includes(';')) ask('more than one statement')
// A quoted identifier called as a function ("nextval"(...), pg_catalog."x"(...))
// was blanked above, so the function check below can't see its name.
if (/""\s*\(/.test(stripped)) ask('calls a quoted function name')
if (/['"]/.test(stripped.replace(/''|""/g, ''))) ask('unbalanced quotes')

if (!/^(select|with|explain|show|values|table)\b/.test(stripped)) {
  ask('does not start with SELECT, WITH, EXPLAIN, SHOW, VALUES or TABLE')
}

// Anywhere in the statement: data-modifying CTEs, EXPLAIN ANALYZE (which
// executes its statement), SELECT ... INTO (creates a table), row locks.
const writeWord =
  /\b(insert|update|delete|merge|upsert|truncate|drop|alter|create|grant|revoke|copy|call|do|vacuum|analyze|analyse|refresh|reindex|cluster|lock|into|set|reset|comment|import|listen|notify|prepare|execute|discard|checkpoint|security)\b/
const hit = stripped.match(writeWord)
if (hit) ask(`contains "${hit[1].toUpperCase()}"`)

// Functions that change state even inside a SELECT.
const sideEffectFn =
  /\b(nextval|setval|set_config|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_switch_wal|pg_create_\w+|pg_drop_\w+|pg_advisory\w*|pg_try_advisory\w*|pg_sleep\w*|pg_read_\w*file|pg_ls_\w+|pg_stat_reset\w*|pg_promote|pg_file_\w+|lo_\w+|dblink\w*|query_to_xml\w*|cursor_to_xml|table_to_xml\w*|xpath\w*)\s*\(/
const fn = stripped.match(sideEffectFn)
if (fn) ask(`calls ${fn[1]}()`)

// Read-only: no output, and the allow rule in settings.json lets it run.
process.exit(0)
