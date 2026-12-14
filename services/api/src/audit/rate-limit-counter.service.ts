import { Injectable } from '@nestjs/common';

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Privacy-safe route key for a request path: query string dropped,
 * uuid / numeric segments collapsed to `:id` so per-user ids never
 * accumulate in (or leak through) the counters.
 */
export function normalizeRoute(url: string | undefined): string {
  if (!url) return 'unknown';
  const path = url.split('?')[0];
  const segments = path
    .split('/')
    .filter(Boolean)
    .map((seg) => (UUID_SEGMENT.test(seg) || /^\d+$/.test(seg) ? ':id' : seg));
  return `/${segments.join('/')}`.slice(0, 200);
}

/**
 * In-memory 429 counter (per process; resets on restart/redeploy —
 * `since` says from when). Fed by StructuredErrorFilter for every
 * 429 response, including throttler rejections. No IPs, user ids or
 * request data are stored — only normalized route paths and counts.
 */
@Injectable()
export class RateLimitCounterService {
  private readonly counts = new Map<string, number>();
  private total = 0;
  private readonly startedAt = new Date();

  record(url: string | undefined): void {
    const route = normalizeRoute(url);
    this.counts.set(route, (this.counts.get(route) ?? 0) + 1);
    this.total += 1;
  }

  snapshot() {
    return {
      total429: this.total,
      byRoute: [...this.counts.entries()]
        .map(([route, count]) => ({ route, count }))
        .sort((a, b) => b.count - a.count || a.route.localeCompare(b.route)),
      since: this.startedAt.toISOString(),
    };
  }
}
