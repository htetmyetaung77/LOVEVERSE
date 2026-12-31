/**
 * Swagger UI (/docs) is OFF by default everywhere — including local
 * dev, staging and production on Vercel. It is mounted only when the
 * operator explicitly sets ENABLE_SWAGGER=true (exact value, case-
 * insensitive). Never enable it on a public deployment: the schema
 * enumerates every admin route.
 */
export function isSwaggerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ENABLE_SWAGGER?.trim().toLowerCase() === 'true';
}
