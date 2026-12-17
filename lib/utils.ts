import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Resolve CSS custom properties (including HSL triplets) for canvas/SVG/Three.js APIs. */
export function resolveCssColor(value: string): string {
  if (typeof window === 'undefined') return value;
  const read = (name: string) =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const toColor = (resolved: string) => {
    const parts = resolved.split(/\s+/);
    if (/^\d+(\.\d+)?$/.test(parts[0] ?? '') && parts.length >= 3) {
      return `hsl(${parts[0]}, ${parts[1]}, ${parts[2]})`;
    }
    return resolved;
  };
  value = value.replace(/hsl\(\s*var\((--[^)]+)\)\s*\)/g, (match, name: string) => {
    const resolved = read(name);
    return resolved ? toColor(resolved) : match;
  });
  return value.replace(/var\((--[^)]+)\)/g, (match, name: string) => {
    const resolved = read(name);
    return resolved ? toColor(resolved) : match;
  });
}
