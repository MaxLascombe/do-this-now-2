import { historyRowTime } from '@dtn/shared/history-time'
import type { HistoryEntry } from '@dtn/shared/schema'

// Per-row credit = ceil(max(planned, actual)). Ceil keeps the aggregate consistent with the rounded timeFrame the frontend sees.
// Shared with History's "counted" column so the two always agree.
export function rowCreditMinutes(row: HistoryEntry): number {
  return historyRowTime(row).countedMinutes
}
