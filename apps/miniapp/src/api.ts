export interface SessionUser {
  id: string;
  email: string | null;
  role: string;
  emailVerified: string | null;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresInSeconds?: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const REFRESH_KEY = 'loveverse.refreshToken';

/**
 * Authenticated API client for the M3 auth system.
 * Access token stays in memory; refresh token in sessionStorage
 * (cleared when the Mini App session ends). On 401 it rotates the
 * refresh token once, then surfaces a session-expired error.
 */
export class ApiClient {
  private accessToken: string | null = null;

  constructor(
    private readonly baseUrl: string,
    // Arrow wrapper: bare `fetch` loses its window binding when stored
    // and called as this.fetchFn() ("Illegal invocation" in browsers).
    private readonly fetchFn: typeof fetch = (input, init) => fetch(input, init),
    private readonly storage: Pick<
      Storage,
      'getItem' | 'setItem' | 'removeItem'
    > | null = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          'content-type': 'application/json',
          ...(this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {}),
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new ApiError(0, 'network');
    }
    if (res.status === 401 && retry && this.storage?.getItem(REFRESH_KEY)) {
      const refreshed = await this.refresh().catch(() => false);
      if (refreshed) return this.request<T>(path, init, false);
    }
    const body = (await res.json().catch(() => ({}))) as { message?: string | string[] };
    if (!res.ok) {
      const message = Array.isArray(body.message) ? body.message[0] : body.message;
      throw new ApiError(res.status, message ?? `HTTP ${res.status}`);
    }
    return body as T;
  }

  private storeTokens(tokens: Tokens): void {
    this.accessToken = tokens.accessToken;
    this.storage?.setItem(REFRESH_KEY, tokens.refreshToken);
  }

  /** Sign in with Telegram initData (verified server-side). */
  async telegramLogin(initData: string, dateOfBirth?: string): Promise<SessionUser> {
    const res = await this.request<{ user: SessionUser; tokens: Tokens }>('/auth/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData, ...(dateOfBirth ? { dateOfBirth } : {}) }),
    });
    this.storeTokens(res.tokens);
    return res.user;
  }

  async refresh(): Promise<boolean> {
    const refreshToken = this.storage?.getItem(REFRESH_KEY);
    if (!refreshToken) return false;
    const res = await this.request<{ tokens: Tokens }>(
      '/auth/refresh',
      { method: 'POST', body: JSON.stringify({ refreshToken }) },
      false,
    );
    this.storeTokens(res.tokens);
    return true;
  }

  async me(): Promise<SessionUser> {
    const res = await this.request<{ user: SessionUser }>('/auth/me');
    return res.user;
  }

  async logout(): Promise<void> {
    const refreshToken = this.storage?.getItem(REFRESH_KEY);
    this.accessToken = null;
    this.storage?.removeItem(REFRESH_KEY);
    if (refreshToken) {
      await this.request('/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refreshToken }),
      }).catch(() => undefined);
    }
  }

  get hasSession(): boolean {
    return Boolean(this.accessToken || this.storage?.getItem(REFRESH_KEY));
  }
}

export const apiBaseUrl = (): string => (import.meta.env?.VITE_API_URL as string | undefined) ?? '';
