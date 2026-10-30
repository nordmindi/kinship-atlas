/**
 * The tree mounts with algorithm positions, then applies the saved layout.
 * Persisting before that apply finishes, or before the signed-in user is
 * known, replaces that user's arrangement.
 */
export function canPersistTreeLayout(
  hasHydratedSavedLayout: boolean,
  nodeCount: number,
  userId: string | null,
): boolean {
  return hasHydratedSavedLayout && nodeCount > 0 && Boolean(userId);
}

export function layoutStorageKey(userId: string): string {
  return `kinship-atlas-family-tree-layout:${userId}`;
}

const LAYOUT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function isLayoutExpired(lastUpdated: string, now = Date.now()): boolean {
  const updated = new Date(lastUpdated).getTime();
  if (Number.isNaN(updated)) return true;
  return now - updated > LAYOUT_MAX_AGE_MS;
}
