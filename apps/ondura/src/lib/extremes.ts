// Smallest and largest value of a list of any length. `Math.max(...list)`
// hands every value over as an argument and throws from some ten thousand on.

export function least(list: Iterable<number>, start = Infinity): number {
  let m = start;
  for (const v of list) if (v < m) m = v;
  return m;
}

export function most(list: Iterable<number>, start = -Infinity): number {
  let m = start;
  for (const v of list) if (v > m) m = v;
  return m;
}
