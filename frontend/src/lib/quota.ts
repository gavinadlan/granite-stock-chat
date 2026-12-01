import type { QuotaStatus } from '@stockai/shared';

/** "12 of 30 messages left today", or the honest "limit reached" line. The quota day resets at 00:00 WIB. */
export function quotaHint(quota: QuotaStatus): string {
  const left = Math.max(0, quota.limit - quota.used);
  return left === 0
    ? `Daily limit of ${quota.limit} messages reached · resets 00:00 WIB`
    : `${left} of ${quota.limit} messages left today`;
}
