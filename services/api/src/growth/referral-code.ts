import { Prisma } from '@prisma/client';

/** Prisma client or interactive-transaction client (structural subset). */
export type ReferralDb = Pick<Prisma.TransactionClient, 'referralCode' | 'referralAttribution'>;

/**
 * Referral codes are shared as `ref_<CODE>` (Telegram startapp/start
 * payload) but clients may pass either form. Generated codes are
 * uppercase; accept any case.
 */
export function referralCodeCandidates(raw: string): string[] {
  const trimmed = raw.trim();
  const stripped = trimmed.replace(/^ref_/i, '');
  return [...new Set([trimmed, stripped, stripped.toUpperCase()].filter(Boolean))];
}

export async function findReferralCode(prisma: Pick<ReferralDb, 'referralCode'>, raw: string) {
  const candidates = referralCodeCandidates(raw);
  if (!candidates.length) return null;
  return prisma.referralCode.findFirst({ where: { code: { in: candidates } } });
}

/**
 * Attribute a brand-new user to a referral code. Call ONLY on new-user
 * creation. Unknown codes, self-referral (code owner is the new user)
 * and duplicates (unique referredUserId) are silently ignored so
 * registration never fails because of a referral code.
 */
export async function attributeReferral(
  prisma: ReferralDb,
  newUserId: string,
  rawCode: string | undefined,
  source: string,
): Promise<boolean> {
  if (!rawCode) return false;
  const code = await findReferralCode(prisma, rawCode).catch(() => null);
  if (!code || code.userId === newUserId) return false;
  try {
    await prisma.referralAttribution.create({
      data: { referralCodeId: code.id, referredUserId: newUserId, source },
    });
    return true;
  } catch {
    // P2002 = already attributed (unique referredUserId); any failure
    // here must not fail registration.
    return false;
  }
}
