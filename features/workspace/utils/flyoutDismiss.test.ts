import { describe, expect, it } from 'bun:test';
import { shouldCloseFlyout } from './flyoutDismiss';

describe('shouldCloseFlyout', () => {
  const flyout = { contains: (n: unknown) => n === 'inside' } as unknown as Node;
  const trigger = { contains: (n: unknown) => n === 'trigger' } as unknown as Node;

  it('keeps open when clicking flyout', () => {
    expect(shouldCloseFlyout('inside' as unknown as Node, flyout, trigger)).toBe(false);
  });

  it('keeps open when clicking trigger (allows toggle to close)', () => {
    expect(shouldCloseFlyout('trigger' as unknown as Node, flyout, trigger)).toBe(false);
  });

  it('closes when clicking elsewhere', () => {
    expect(shouldCloseFlyout('outside' as unknown as Node, flyout, trigger)).toBe(true);
  });
});
