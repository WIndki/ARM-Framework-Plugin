type NumberOptions = Intl.NumberFormatOptions;
type DateOptions = Intl.DateTimeFormatOptions;
const numbers = new Map<string, Intl.NumberFormat>();
const dates = new Map<string, Intl.DateTimeFormat>();

export function formatNumber(
  value: number,
  locale: string,
  options: NumberOptions = {},
): string {
  const key = locale + JSON.stringify(options);
  let formatter = numbers.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    numbers.set(key, formatter);
  }
  return formatter.format(value);
}

export function formatDate(
  value: Date | number | string,
  locale: string,
  options: DateOptions = {},
): string {
  const key = locale + JSON.stringify(options);
  let formatter = dates.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    dates.set(key, formatter);
  }
  return formatter.format(value instanceof Date ? value : new Date(value));
}
