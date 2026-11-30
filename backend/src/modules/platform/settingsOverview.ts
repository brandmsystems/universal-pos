import type pg from 'pg';
import { ACCESS_TOKEN_SECONDS, REFRESH_TOKEN_SECONDS } from '../authentication/session.js';
import { PLATFORM_PASSWORD_MIN_LENGTH } from '../authentication/platformAuth.js';
import { lockoutSeconds } from '../authentication/deviceAuth.js';
import { MAX_SESSION_MINUTES } from './impersonation.js';
import { ladderThresholds, type LadderThresholds } from './ladder.js';
import { FEED_DAYS } from './notificationFeed.js';

/**
 * What the Super Admin's Platform settings page shows: the policies the platform runs under, READ from the
 * code and settings that enforce them, so the page cannot disagree with the platform.
 *
 * ###########################################################################
 * READ ONLY ON PURPOSE.
 *
 * A token lifetime, a lockout curve or a password floor is a constant in the code that enforces it; a page
 * that "edited" one would either do nothing or create a second source of truth that could weaken a guard.
 * The values that ARE settings (the suspension-ladder days, the countries offered) are changed where they
 * already are changed (Countries; the ladder is a database setting). What the platform does NOT have is
 * listed as such, so a missing control is read as "not built" and never as "forgotten".
 * ###########################################################################
 */

export interface SettingsOverview {
  readonly security: {
    readonly accessTokenMinutes: number;
    readonly refreshTokenHours: number;
    readonly passwordMinLength: number;
    readonly passwordHash: string;
    /** Sign-in refusals before a lock starts, and the lock each further refusal earns. */
    readonly lockout: { readonly freeAttempts: number; readonly examples: readonly { readonly attempt: number; readonly seconds: number }[]; readonly maxSeconds: number };
    readonly impersonationMaxMinutes: number;
    readonly sessionsEndAtNextRequest: boolean;
  };
  readonly suspensionLadder: LadderThresholds;
  readonly notifications: { readonly windowDays: number; readonly sources: readonly string[] };
  /** Controls a reader might look for and that the platform does not have. */
  readonly notAvailable: readonly { readonly name: string; readonly reason: string }[];
}

export async function settingsOverview(client: pg.ClientBase): Promise<SettingsOverview> {
  const ladder = await ladderThresholds(client);
  // The curve is the enforcing function's own output, sampled, never restated.
  const examples = [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) => ({ attempt, seconds: lockoutSeconds(attempt) }));
  const first = examples.find((e) => e.seconds > 0);
  return {
    security: {
      accessTokenMinutes: ACCESS_TOKEN_SECONDS / 60,
      refreshTokenHours: REFRESH_TOKEN_SECONDS / 3600,
      passwordMinLength: PLATFORM_PASSWORD_MIN_LENGTH,
      passwordHash: 'argon2id',
      lockout: {
        freeAttempts: (first?.attempt ?? 1) - 1,
        examples: examples.filter((e) => e.seconds > 0),
        maxSeconds: Math.max(...examples.map((e) => e.seconds), lockoutSeconds(1000)),
      },
      impersonationMaxMinutes: MAX_SESSION_MINUTES,
      sessionsEndAtNextRequest: true,
    },
    suspensionLadder: ladder,
    notifications: {
      windowDays: FEED_DAYS,
      sources: ['New and restricted businesses', 'Subscriptions ending, past due or expired', 'Failed payments and overdue invoices',
        'Failed background jobs', 'Locked accounts and repeated failed sign-ins', 'Changes to platform accounts'],
    },
    notAvailable: [
      { name: 'Multi-factor authentication', reason: 'Not built. Planned with the security phase (Phase 7); no platform account has a second factor today.' },
      { name: 'Sign-in rate limiting beyond the lockout', reason: 'Not built. A per-account lockout exists (above); a request-rate limit is planned with the security phase.' },
      { name: 'Platform branding and contact details', reason: 'Not configurable. The console carries the product\'s own name and look; no setting stores them.' },
      { name: 'Editing a security policy here', reason: 'By design. These values are enforced by the platform\'s code; a page that edited them could only weaken a guard.' },
      { name: 'In-console email or SMS sending', reason: 'Not built. The platform has no outbound channel; notifications are shown in the console only.' },
    ],
  };
}
