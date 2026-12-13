export const BST_TIMEZONE = 'Asia/Dhaka';

function toValidDate(input: Date | string | number): Date | null {
  const d = input instanceof Date ? input : new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatBstTime(
  input: Date | string | number,
  includeSeconds = false
): string {
  const d = toValidDate(input);
  if (!d) return '-';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: BST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
    hour12: true,
  }).format(d);
}

export function formatBstDate(input: Date | string | number): string {
  const d = toValidDate(input);
  if (!d) return '-';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: BST_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export function formatBstDateTime(
  input: Date | string | number,
  includeSeconds = false
): string {
  const d = toValidDate(input);
  if (!d) return '-';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: BST_TIMEZONE,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
    hour12: true,
  }).format(d);
}

export function getBstDateKey(input: Date | string | number = new Date()): string {
  const d = toValidDate(input);
  if (!d) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function getBstWeekdayShort(input: Date | string | number): string {
  const d = toValidDate(input);
  if (!d) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: BST_TIMEZONE,
    weekday: 'short',
  }).format(d);
}

export function getBstHeaderClock(now: Date = new Date()): string {
  const datePart = new Intl.DateTimeFormat('en-US', {
    timeZone: BST_TIMEZONE,
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(now);
  const timePart = formatBstTime(now, true);
  return `${datePart} · ${timePart} BST`;
}

export function getBstAiClockContext(now: Date = new Date()): string {
  const datePart = new Intl.DateTimeFormat('en-US', {
    timeZone: BST_TIMEZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);
  const timePart = formatBstTime(now, false);
  return `${datePart}, ${timePart} (Bangladesh Standard Time, BST UTC+6)`;
}
