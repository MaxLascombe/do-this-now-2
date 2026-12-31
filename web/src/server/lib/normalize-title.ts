// Case- and whitespace-insensitive key, so "Buy milk", "buy  milk" and
// "buy milk " count as one title (emoji cache, time breakdown).
export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ')
}
