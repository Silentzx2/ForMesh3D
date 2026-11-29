export function shouldCloseFlyout(target: Node | null, flyout: Node | null, trigger: Node | null): boolean {
  if (!target) return false;
  if (flyout?.contains(target)) return false;
  if (trigger?.contains(target)) return false;
  return true;
}
