export type Locale = 'my' | 'en';
export type UserRole = 'USER' | 'MODERATOR' | 'ADMIN' | 'SUPER_ADMIN';
export const SUPPORTED_LOCALES: Locale[] = ['my', 'en'];
export const MIN_AGE = 18;
export function ageFromDob(dob: Date, now = new Date()): number {
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const m = now.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < dob.getUTCDate())) age--;
  return age;
}
export function isAdult(dob: Date, now = new Date()): boolean {
  return ageFromDob(dob, now) >= MIN_AGE;
}
