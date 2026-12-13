// One sample per completion: a repeating-fixed Done's N sibling rows collapse to one.
export function medianSnoozesPerCompletion(
  rows: Array<{
    id: string
    taskId: string | null
    completedAt: Date
    taskSnapshot: { snoozeCount?: number }
  }>,
): number | null {
  const samples = new Map<string, number>()
  for (const row of rows) {
    const n = row.taskSnapshot.snoozeCount
    if (typeof n !== 'number') continue
    samples.set(`${row.taskId ?? row.id}@${row.completedAt.getTime()}`, n)
  }
  const sorted = [...samples.values()].sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2
}
