/**
 * Whether the database can hold a text and give it back unchanged: no NUL, and no half of a
 * surrogate pair. (`/u` reads a whole pair as one character, so only a stray half matches.)
 */
export const storableText = (value: string) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value)
