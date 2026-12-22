/** A lookup table that only knows its own entries. What is looked up often
 *  comes from outside (a category, a label, a kind in a file), and in a plain
 *  object names like "constructor" find what every object has. */
export const table = <T extends object>(entries: T): T => Object.assign(Object.create(null) as T, entries);
