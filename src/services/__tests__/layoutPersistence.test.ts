import { describe, expect, it } from 'vitest';
import { canPersistTreeLayout, isLayoutExpired, layoutStorageKey } from '../layoutPersistence';

describe('canPersistTreeLayout', () => {
  it('does not persist automatic positions before the saved layout is applied', () => {
    expect(canPersistTreeLayout(false, 6, 'user-1')).toBe(false);
  });

  it('does not persist when the signed-in user is unknown', () => {
    expect(canPersistTreeLayout(true, 6, null)).toBe(false);
  });

  it('persists a hydrated tree for a known user', () => {
    expect(canPersistTreeLayout(true, 6, 'user-1')).toBe(true);
  });

  it('does not persist an empty tree', () => {
    expect(canPersistTreeLayout(true, 0, 'user-1')).toBe(false);
  });
});

describe('layout storage identity', () => {
  it('keeps each account in its own browser slot', () => {
    expect(layoutStorageKey('user-1')).not.toBe(layoutStorageKey('user-2'));
  });

  it('treats a copy older than 30 days as expired', () => {
    const now = Date.parse('2026-10-30T00:00:00Z');
    expect(isLayoutExpired('2026-09-01T00:00:00Z', now)).toBe(true);
    expect(isLayoutExpired('2026-10-20T00:00:00Z', now)).toBe(false);
  });
});
