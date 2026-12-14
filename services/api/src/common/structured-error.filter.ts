import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { RateLimitCounterService } from '../audit/rate-limit-counter.service';

interface ReqLike {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
}
interface ResLike {
  status(code: number): ResLike;
  json(body: unknown): void;
  setHeader?(name: string, value: string): void;
}

/**
 * Strip anything that looks like a secret or PII from a log string:
 * emails, bearer tokens, JWTs, long hex/base64 blobs, URL query
 * strings and credentials in URLs. Log lines must never contain
 * request bodies, headers, passwords or tokens.
 */
export function sanitizeForLog(value: string): string {
  return value
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[jwt]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1[redacted]@')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[hex]')
    .replace(/\b(password|token|secret|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .slice(0, 500);
}

/** Path only — query strings can carry tokens/PII and are never logged. */
function safePath(url: string | undefined): string {
  if (!url) return '';
  return sanitizeForLog(url.split('?')[0]).slice(0, 200);
}

function requestIdOf(req: ReqLike): string {
  const incoming = req.headers?.['x-request-id'];
  if (typeof incoming === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(incoming)) {
    return incoming;
  }
  return randomUUID();
}

/**
 * Global error handling:
 *  - one structured JSON log line per error (no bodies/headers/secrets/PII)
 *  - response keeps the existing Nest shape ({statusCode, message, ...})
 *    plus `code` when the exception carries one and a `requestId`
 *    (also returned as the x-request-id header) for support/debugging
 *  - unknown errors become a generic 500; internals are never leaked
 */
@Catch()
export class StructuredErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  constructor(@Optional() private readonly rateLimits?: RateLimitCounterService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<ReqLike>();
    const res = ctx.getResponse<ResLike>();
    const requestId = requestIdOf(req);

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: Record<string, unknown> = {
      statusCode: status,
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    };
    let code: string | undefined = 'INTERNAL_ERROR';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      if (typeof response === 'string') {
        body = { statusCode: status, message: response };
        code = undefined;
      } else if (
        status === HttpStatus.NOT_FOUND &&
        response &&
        typeof response === 'object' &&
        typeof (response as Record<string, unknown>).message === 'string' &&
        ((response as Record<string, unknown>).message as string).startsWith('Cannot ')
      ) {
        // Unknown route: Nest echoes the raw URL (query may carry
        // tokens/PII) — return a generic body instead.
        body = { statusCode: status, code: 'NOT_FOUND', message: 'Not found' };
        code = 'NOT_FOUND';
      } else if (response && typeof response === 'object') {
        body = { ...(response as Record<string, unknown>) };
        if (body.statusCode === undefined) body.statusCode = status;
        code = typeof body.code === 'string' ? body.code : undefined;
      }
    }

    // Rate-limit monitoring: count 429s by normalized route only
    // (no IP/user/query data) for GET /admin/rate-limits.
    if (status === HttpStatus.TOO_MANY_REQUESTS) {
      this.rateLimits?.record(req.url);
    }

    // Maintenance 503s are expected admin-controlled responses, not
    // server faults: log at warn without a stack trace.
    const isMaintenance = code === 'MAINTENANCE';
    const logLine = JSON.stringify({
      level: status >= 500 && !isMaintenance ? 'error' : 'warn',
      event: 'http_error',
      timestamp: new Date().toISOString(),
      requestId,
      status,
      ...(code ? { code } : {}),
      method: req.method ?? '',
      path: safePath(req.url),
      errorName: exception instanceof Error ? exception.name : 'UnknownError',
      // Sanitized + truncated; 4xx messages are our own API messages.
      message: sanitizeForLog(exception instanceof Error ? exception.message : String(exception)),
      ...(status >= 500 && !isMaintenance && exception instanceof Error && exception.stack
        ? { stack: sanitizeForLog(exception.stack.split('\n').slice(0, 5).join('\n')) }
        : {}),
    });
    if (status >= 500 && !isMaintenance) this.logger.error(logLine);
    else this.logger.warn(logLine);

    res.setHeader?.('x-request-id', requestId);
    res.status(status).json({ ...body, requestId });
  }
}
