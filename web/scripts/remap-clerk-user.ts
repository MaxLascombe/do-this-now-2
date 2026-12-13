import 'dotenv/config'

import { db } from '../src/db'
import { countUserRows, remapUserId } from '../src/server/lib/remap-user'

// Usage (from web/): npx tsx scripts/remap-clerk-user.ts <old_user_id> <new_user_id> [--apply]
async function main() {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const [fromId, toId] = args.filter((a) => !a.startsWith('--'))
  if (!fromId || !toId) {
    console.error(
      'Usage: remap-clerk-user.ts <old_user_id> <new_user_id> [--apply]',
    )
    process.exit(1)
  }

  console.log(`Rows owned by ${fromId}:`, await countUserRows(db, fromId))
  console.log(`Rows owned by ${toId}:`, await countUserRows(db, toId))
  if (!apply) {
    console.log('Dry run. Re-run with --apply to move the data.')
    return
  }

  const moved = await db.transaction((tx) => remapUserId(tx, fromId, toId))
  console.log('Moved:', moved)
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error((e as Error).message)
    process.exit(1)
  },
)
