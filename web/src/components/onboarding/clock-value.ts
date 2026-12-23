const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A time input's value as HH:MM, or null when it is not a full time yet. */
export function clockValue(value: string): string | null {
  const hhmm = value.slice(0, 5);
  return CLOCK_TIME.test(hhmm) ? hhmm : null;
}
