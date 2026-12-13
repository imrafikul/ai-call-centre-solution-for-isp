import type { CampaignSchedule } from '../../shared/types.ts';

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const DEFAULT_CAMPAIGN_SCHEDULE: CampaignSchedule = {
  enabled: false,
  startTime: '16:00',
  endTime: '20:00',
  timezone: 'Asia/Dhaka',
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  holidays: [],
  autoStartOnUpload: false,
};

export function sanitizeTimeHHMM(raw: unknown, fallback: string): string {
  const str = typeof raw === 'string' ? raw.trim() : '';
  const match = str.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (
    !Number.isInteger(h) ||
    !Number.isInteger(m) ||
    h < 0 ||
    h > 23 ||
    m < 0 ||
    m > 59
  ) {
    return fallback;
  }
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function sanitizeTimezone(raw: unknown, fallback = 'Asia/Dhaka'): string {
  const tz = typeof raw === 'string' ? raw.trim() : '';
  if (!tz || tz.length > 64) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return fallback;
  }
}

export function sanitizeHolidayDates(
  input: unknown,
  fallback: string[] = []
): string[] {
  if (!Array.isArray(input)) return fallback;
  const clean = new Set<string>();
  for (const item of input) {
    if (clean.size >= 60) break;
    const str = typeof item === 'string' ? item.trim() : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
      clean.add(str);
    }
  }
  return Array.from(clean).sort();
}

export function sanitizeCampaignSchedule(
  input: Partial<CampaignSchedule> | undefined,
  fallback: CampaignSchedule = DEFAULT_CAMPAIGN_SCHEDULE
): CampaignSchedule {
  if (!input || typeof input !== 'object') {
    return {
      ...fallback,
      daysOfWeek: [...fallback.daysOfWeek],
      holidays: [...(fallback.holidays || [])],
    };
  }
  const rawDays = Array.isArray(input.daysOfWeek)
    ? Array.from(
        new Set(
          input.daysOfWeek
            .map((d) => Number(d))
            .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
        )
      ).sort((a, b) => a - b)
    : fallback.daysOfWeek;

  return {
    enabled:
      typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled,
    startTime: sanitizeTimeHHMM(input.startTime, fallback.startTime),
    endTime: sanitizeTimeHHMM(input.endTime, fallback.endTime),
    timezone: sanitizeTimezone(input.timezone, fallback.timezone),
    daysOfWeek: rawDays.length > 0 ? rawDays : [0, 1, 2, 3, 4, 5, 6],
    holidays: sanitizeHolidayDates(input.holidays, fallback.holidays || []),
    autoStartOnUpload:
      typeof input.autoStartOnUpload === 'boolean'
        ? input.autoStartOnUpload
        : fallback.autoStartOnUpload,
  };
}

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function formatTime12h(hhmm: string): string {
  const [rawH, rawM] = hhmm.split(':').map(Number);
  const h = Number.isFinite(rawH) ? rawH : 0;
  const m = Number.isFinite(rawM) ? rawM : 0;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function getZonedClockParts(
  timezone: string,
  now: Date = new Date()
): {
  dayOfWeek: number;
  minutesOfDay: number;
  dateISO: string;
  formattedTime: string;
} {
  const safeTz = sanitizeTimezone(timezone);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const weekdayStr = parts.find((p) => p.type === 'weekday')?.value || 'Sun';
  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  const hourNum = Number(parts.find((p) => p.type === 'hour')?.value || '0') % 24;
  const minNum = Number(parts.find((p) => p.type === 'minute')?.value || '0');

  return {
    dayOfWeek: WEEKDAY_MAP[weekdayStr] ?? 0,
    minutesOfDay: hourNum * 60 + minNum,
    dateISO: `${year}-${month}-${day}`,
    formattedTime: formatTime12h(
      `${String(hourNum).padStart(2, '0')}:${String(minNum).padStart(2, '0')}`
    ),
  };
}

export function isHolidayDate(
  schedule: CampaignSchedule,
  dateISO: string
): boolean {
  return Array.isArray(schedule.holidays) && schedule.holidays.includes(dateISO);
}

export function isWithinCallingWindow(
  schedule: CampaignSchedule,
  now: Date = new Date()
): boolean {
  const { dayOfWeek, minutesOfDay, dateISO } = getZonedClockParts(
    schedule.timezone,
    now
  );

  // Even if daily clock window is disabled, honor explicit holiday skip dates
  if (isHolidayDate(schedule, dateISO)) {
    return false;
  }

  if (!schedule.enabled) return true;

  const startMin = parseMinutes(schedule.startTime);
  const endMin = parseMinutes(schedule.endTime);

  if (startMin === endMin) {
    return schedule.daysOfWeek.includes(dayOfWeek);
  }

  if (startMin < endMin) {
    return (
      schedule.daysOfWeek.includes(dayOfWeek) &&
      minutesOfDay >= startMin &&
      minutesOfDay < endMin
    );
  }

  // Overnight window (e.g. 21:00 -> 02:00)
  if (minutesOfDay >= startMin) {
    return schedule.daysOfWeek.includes(dayOfWeek);
  }
  if (minutesOfDay < endMin) {
    const yesterday = (dayOfWeek + 6) % 7;
    return schedule.daysOfWeek.includes(yesterday);
  }
  return false;
}

export function describeNextCallingWindow(
  schedule: CampaignSchedule,
  now: Date = new Date()
): string {
  const { dayOfWeek, minutesOfDay, dateISO } = getZonedClockParts(
    schedule.timezone,
    now
  );
  const startMin = parseMinutes(schedule.startTime);
  const startLabel = formatTime12h(schedule.startTime);

  if (
    !isHolidayDate(schedule, dateISO) &&
    schedule.daysOfWeek.includes(dayOfWeek) &&
    minutesOfDay < startMin
  ) {
    return `Today at ${startLabel}`;
  }

  for (let offset = 1; offset <= 14; offset++) {
    const future = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
    const futureParts = getZonedClockParts(schedule.timezone, future);
    if (
      !isHolidayDate(schedule, futureParts.dateISO) &&
      schedule.daysOfWeek.includes(futureParts.dayOfWeek)
    ) {
      if (offset === 1) return `Tomorrow at ${startLabel}`;
      return `${DAY_NAMES[futureParts.dayOfWeek]} (${futureParts.dateISO}) at ${startLabel}`;
    }
  }

  return `Next window at ${startLabel}`;
}

export function buildHoldReasonMessage(
  schedule: CampaignSchedule,
  pendingCount: number,
  now: Date = new Date()
): string {
  const { dateISO } = getZonedClockParts(schedule.timezone, now);
  const nextStr = describeNextCallingWindow(schedule, now);
  if (isHolidayDate(schedule, dateISO)) {
    return `On hold for Holiday (${dateISO}). ${pendingCount} pending contact${pendingCount === 1 ? '' : 's'} will auto-resume ${nextStr}.`;
  }
  const windowStr = `${formatTime12h(schedule.startTime)} – ${formatTime12h(schedule.endTime)} (${schedule.timezone})`;
  return `On hold outside schedule ${windowStr}. ${pendingCount} pending contact${pendingCount === 1 ? '' : 's'} will auto-resume ${nextStr}.`;
}
