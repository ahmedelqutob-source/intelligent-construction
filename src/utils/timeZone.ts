import type { PlatformState } from '../types/pmo.ts';

export interface TimeZoneOption {
  value: string;
  label: string;
}

const CURATED_TIMEZONE_OPTIONS: TimeZoneOption[] = [
  { value: 'Asia/Riyadh', label: 'Riyadh (AST · UTC+3)' },
  { value: 'Asia/Dubai', label: 'Dubai / Abu Dhabi (GST · UTC+4)' },
  { value: 'Asia/Qatar', label: 'Doha (AST · UTC+3)' },
  { value: 'Asia/Kuwait', label: 'Kuwait (AST · UTC+3)' },
  { value: 'Asia/Bahrain', label: 'Manama (AST · UTC+3)' },
  { value: 'Asia/Muscat', label: 'Muscat (GST · UTC+4)' },
  { value: 'Asia/Amman', label: 'Amman (UTC+3)' },
  { value: 'Africa/Cairo', label: 'Cairo (EET · UTC+2/+3)' },
  { value: 'Europe/London', label: 'London (GMT/BST)' },
  { value: 'Europe/Paris', label: 'Paris / Berlin (CET/CEST)' },
  { value: 'Europe/Istanbul', label: 'Istanbul (TRT · UTC+3)' },
  { value: 'America/New_York', label: 'New York (ET)' },
  { value: 'America/Chicago', label: 'Chicago (CT)' },
  { value: 'America/Denver', label: 'Denver (MT)' },
  { value: 'America/Los_Angeles', label: 'Los Angeles (PT)' },
  { value: 'America/Toronto', label: 'Toronto (ET)' },
  { value: 'Asia/Karachi', label: 'Karachi (PKT · UTC+5)' },
  { value: 'Asia/Kolkata', label: 'Mumbai / Delhi (IST · UTC+5:30)' },
  { value: 'Asia/Singapore', label: 'Singapore (SGT · UTC+8)' },
  { value: 'Asia/Hong_Kong', label: 'Hong Kong (HKT · UTC+8)' },
  { value: 'Asia/Tokyo', label: 'Tokyo (JST · UTC+9)' },
  { value: 'Australia/Sydney', label: 'Sydney (AET)' },
  { value: 'UTC', label: 'UTC (Coordinated Universal Time)' },
];

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function detectBrowserTimeZone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (isValidTimeZone(resolved)) return resolved;
  } catch {
    // Ignore Intl errors in restricted runtimes
  }
  return 'UTC';
}

export function resolveEffectiveTimeZone(
  state?: Pick<PlatformState, 'timeZone' | 'timeZoneMode'> | null
): string {
  if (state?.timeZoneMode === 'manual' && isValidTimeZone(state.timeZone)) {
    return state.timeZone;
  }
  if (isValidTimeZone(state?.timeZone)) {
    return state.timeZone;
  }
  return detectBrowserTimeZone();
}

function getDateParts(
  date: Date,
  timeZone: string
): { year: string; month: string; day: string; hour: string; minute: string; second: string } {
  const safeTz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const byType = new Map(parts.map((p) => [p.type, p.value]));
  return {
    year: byType.get('year') || String(date.getUTCFullYear()),
    month: byType.get('month') || String(date.getUTCMonth() + 1).padStart(2, '0'),
    day: byType.get('day') || String(date.getUTCDate()).padStart(2, '0'),
    hour: byType.get('hour') || String(date.getUTCHours()).padStart(2, '0'),
    minute: byType.get('minute') || String(date.getUTCMinutes()).padStart(2, '0'),
    second: byType.get('second') || String(date.getUTCSeconds()).padStart(2, '0'),
  };
}

export function formatClockTime(date: Date, timeZone: string): string {
  const p = getDateParts(date, timeZone);
  return `${p.hour}:${p.minute}`;
}

export function formatClockWithSeconds(date: Date, timeZone: string): string {
  const p = getDateParts(date, timeZone);
  return `${p.hour}:${p.minute}:${p.second}`;
}

export function formatDateTimeInTimeZone(date: Date, timeZone: string): string {
  const p = getDateParts(date, timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export function getShortTimeZoneLabel(date: Date, timeZone: string): string {
  const safeTz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      timeZoneName: 'short',
    }).formatToParts(date);
    return parts.find((p) => p.type === 'timeZoneName')?.value || safeTz;
  } catch {
    return safeTz;
  }
}

export function formatScheduledDisplay(raw: string | undefined, timeZone: string): string {
  if (!raw) return '';
  if (raw.includes('T')) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return `${formatDateTimeInTimeZone(parsed, timeZone)} ${getShortTimeZoneLabel(parsed, timeZone)}`;
    }
  }
  return raw;
}

export function getTimeZoneOptions(detectedTz: string): TimeZoneOption[] {
  const hasDetected = CURATED_TIMEZONE_OPTIONS.some((opt) => opt.value === detectedTz);
  if (hasDetected || !isValidTimeZone(detectedTz)) {
    return CURATED_TIMEZONE_OPTIONS;
  }
  return [{ value: detectedTz, label: `${detectedTz} (Detected)` }, ...CURATED_TIMEZONE_OPTIONS];
}
