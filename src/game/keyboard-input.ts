/** Read a number key, including shifted top-row/numpad notes and 0 for 10. */
export function getKeyboardNumber(event: { key: string; code: string; shiftKey: boolean }, size: number): number | null {
  const shifted = event.shiftKey ? /^(?:Digit|Numpad)([0-9])$/.exec(event.code) : null;
  const digit = shifted ? Number(shifted[1]) : /^[0-9]$/.test(event.key) ? Number(event.key) : null;
  if (digit === null) return null;
  const value = digit === 0 ? 10 : digit;
  return Number.isInteger(size) && value <= size && size <= 10 ? value : null;
}
