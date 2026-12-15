import { isApiRequest } from '../src/common/web-routing';

describe('website/API shared-prefix routing', () => {
  it('serves trailing-slash website pages as static', () => {
    for (const p of ['/daily-picks/', '/profile/', '/quiz/']) {
      expect(isApiRequest('GET', p, '*/*')).toBe(false);
      expect(isApiRequest('HEAD', p)).toBe(false);
    }
  });

  it('serves Next.js RSC payloads for shared pages as static', () => {
    for (const p of [
      '/daily-picks/index.txt',
      '/profile/__next._tree.txt',
      '/quiz/__next.quiz.__PAGE__.txt',
    ]) {
      expect(isApiRequest('GET', p)).toBe(false);
    }
  });

  it('keeps API calls on the API', () => {
    expect(isApiRequest('GET', '/daily-picks', '*/*')).toBe(true);
    expect(isApiRequest('GET', '/daily-picks', 'application/json', true)).toBe(true);
    expect(isApiRequest('POST', '/daily-picks/abc/action')).toBe(true);
    expect(isApiRequest('GET', '/quiz/questions')).toBe(true);
    expect(isApiRequest('GET', '/quiz/me')).toBe(true);
    expect(isApiRequest('GET', '/profile/me')).toBe(true);
    expect(isApiRequest('POST', '/profile/photo')).toBe(true);
    expect(isApiRequest('GET', '/health')).toBe(true);
    expect(isApiRequest('GET', '/discover')).toBe(true);
  });

  it('browser navigation to slash-less shared page gets the page', () => {
    expect(isApiRequest('GET', '/daily-picks', 'text/html,application/xhtml+xml')).toBe(false);
    expect(isApiRequest('GET', '/profile', 'text/html')).toBe(false);
    expect(isApiRequest('GET', '/quiz', 'text/html')).toBe(false);
    // Authenticated fetch still reaches the API.
    expect(isApiRequest('GET', '/daily-picks', 'text/html', true)).toBe(true);
  });

  it('non-API website paths are static', () => {
    expect(isApiRequest('GET', '/')).toBe(false);
    expect(isApiRequest('GET', '/about/')).toBe(false);
    expect(isApiRequest('GET', '/app/')).toBe(false);
  });
});
