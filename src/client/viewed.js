/**
 * Which parts of a block have been on screen long enough. Ranges are [top,
 * bottom] in pixels from the top of the block.
 */

/** The part common to all the ranges, or null. */
export function overlap(ranges) {
  const top = Math.max(...ranges.map((r) => r[0]));
  const bottom = Math.min(...ranges.map((r) => r[1]));
  return bottom > top ? [top, bottom] : null;
}

/** Add a range to a sorted list, joining those that touch. */
export function addRange(ranges, range) {
  const merged = [];
  for (const [top, bottom] of [...ranges, range].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && top <= last[1] + 2) last[1] = Math.max(last[1], bottom);
    else merged.push([top, bottom]);
  }
  return merged;
}

export const coversAll = (ranges, height) => ranges.length === 1 && ranges[0][0] <= 2 && ranges[0][1] >= height - 2;
