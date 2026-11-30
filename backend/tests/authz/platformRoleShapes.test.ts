import { describe, expect, it } from 'vitest';
import { PLATFORM_ROLES } from '../../src/modules/authz/platformRoles.js';
import { PLATFORM_PERMISSION_KEYS } from '../../src/modules/authz/platformPermissions.js';
import { RESTRICTED, ROLE_SHAPES, type RoleShape } from '../../../frontend/src/lib/platformRoleShapes.js';
import { assertCheckedSet } from '../helpers/db.js';

/**
 * The console draws screens and buttons from a client copy of each role's permissions
 * (frontend/src/lib/platformRoleShapes.ts). The copy decides DRAWING ONLY -- the server
 * checks every call against the token's role -- but a copy that drifts draws a button that
 * can only answer "not allowed", or hides one the role may use. This holds the copy to the
 * server's own role definitions, so a role or permission change that is not mirrored fails
 * here instead of in front of a user.
 *
 * Two kinds of capability, two rules:
 *   - a WRITE button must be drawn exactly when the role holds the key that authorises it;
 *   - a VIEW entry (a nav item) may be hidden by choice, but never shown without its key.
 */

type Shape = RoleShape;

/** write capabilities: shown <=> the key is held. */
const WRITES: ReadonlyArray<{ label: string; key: string; shown: (s: Shape) => boolean }> = [
  { label: 'create a restaurant', key: 'platform.tenant.provision', shown: (s) => s.restaurants.create },
  { label: 'edit a restaurant', key: 'platform.tenant.edit', shown: (s) => s.restaurants.edit },
  { label: 'switch a restaurant on or off', key: 'platform.tenant.suspend', shown: (s) => s.restaurants.toggleStatus },
  { label: 'change a subscription', key: 'platform.subscription.change', shown: (s) => s.restaurants.changeSubscription },
  { label: 'rename a restaurant address', key: 'platform.tenant.rename', shown: (s) => s.restaurants.rename },
  { label: "manage a restaurant's staff sign-ins", key: 'platform.tenant.staff', shown: (s) => s.restaurants.manageStaff },
  { label: "change a restaurant's country", key: 'platform.tenant.country', shown: (s) => s.restaurants.changeCountry },
  { label: 'publish plan versions', key: 'platform.plan.version', shown: (s) => s.publishPlans },
  { label: 'change a business category', key: 'platform.settings.edit', shown: (s) => s.editCategories },
];

/** view entries: shown => the key is held. */
const VIEWS: ReadonlyArray<{ label: string; key: string; shown: (s: Shape) => boolean }> = [
  { label: 'the Billing screen', key: 'platform.invoice.view', shown: (s) => s.billing },
  { label: 'the Platform staff screen', key: 'platform.user.view', shown: (s) => s.staff },
  { label: 'the Audit logs screen', key: 'platform.audit.view', shown: (s) => s.audit },
  { label: 'the Analytics screen', key: 'platform.analytics.view', shown: (s) => s.analytics },
  { label: 'the Business categories screen', key: 'platform.settings.view', shown: (s) => s.categories },
  { label: 'the Subscriptions screen', key: 'platform.subscription.view', shown: (s) => s.subscriptions },
  { label: 'the Notifications bell and page', key: 'platform.self.view', shown: (s) => s.notifications },
  { label: 'the Platform settings page', key: 'platform.settings.view', shown: (s) => s.settings },
];

const heldBy = (role: string): ReadonlySet<string> =>
  new Set(PLATFORM_ROLES.find((r) => r.key === role)!.permissions as readonly string[]);

describe('the console role shapes match the server role definitions', () => {
  it('has a shape for every platform role, and for no role that does not exist', () => {
    const roles = PLATFORM_ROLES.map((r) => r.key as string);
    assertCheckedSet({
      label: 'platform roles', checked: roles, minimum: 5,
      mustInclude: ['super_admin', 'sales', 'support', 'billing', 'read_only'],
    });
    expect(Object.keys(ROLE_SHAPES).sort()).toEqual([...roles].sort());
  });

  it('every key the shapes depend on is a real platform permission (no phantom key)', () => {
    const known = new Set<string>(PLATFORM_PERMISSION_KEYS as readonly string[]);
    const used = [...WRITES, ...VIEWS].map((c) => c.key);
    assertCheckedSet({ label: 'capability keys', checked: used, minimum: 10, mustInclude: ['platform.tenant.provision', 'platform.user.view'] });
    expect(used.filter((key) => !known.has(key)), 'names no real permission').toEqual([]);
  });

  for (const role of PLATFORM_ROLES.map((r) => r.key as string)) {
    it(`${role}: a write button is drawn exactly when the role holds its key`, () => {
      const held = heldBy(role);
      const shape = ROLE_SHAPES[role]!;
      const mismatches = WRITES.filter((c) => c.shown(shape) !== held.has(c.key))
        .map((c) => `${c.label}: drawn=${c.shown(shape)}, key ${c.key} held=${held.has(c.key)}`);
      expect(mismatches).toEqual([]);
    });

    it(`${role}: a view entry is never shown without its key`, () => {
      const held = heldBy(role);
      const shape = ROLE_SHAPES[role]!;
      const over = VIEWS.filter((c) => c.shown(shape) && !held.has(c.key)).map((c) => `${c.label} needs ${c.key}`);
      expect(over).toEqual([]);
    });
  }

  it('the Platform staff screen belongs to the role that can manage users, and to no one else', () => {
    const showing = Object.entries(ROLE_SHAPES).filter(([, shape]) => shape.staff).map(([role]) => role);
    const holding = PLATFORM_ROLES.filter((r) => (r.permissions as readonly string[]).includes('platform.user.view')).map((r) => r.key as string);
    expect(showing).toEqual(holding);
    expect(showing).toEqual(['super_admin']);
  });

  it('the Audit logs screen is drawn for exactly the roles that hold platform.audit.view', () => {
    const showing = Object.entries(ROLE_SHAPES).filter(([, shape]) => shape.audit).map(([role]) => role).sort();
    const holding = PLATFORM_ROLES.filter((r) => (r.permissions as readonly string[]).includes('platform.audit.view'))
      .map((r) => r.key as string).sort();
    expect(holding, 'the roles that hold it today').toEqual(['billing', 'super_admin', 'support']);
    expect(showing).toEqual(holding);
  });

  it('the Analytics screen is drawn for exactly the roles that hold platform.analytics.view, never the Salesperson', () => {
    const showing = Object.entries(ROLE_SHAPES).filter(([, shape]) => shape.analytics).map(([role]) => role).sort();
    const holding = PLATFORM_ROLES.filter((r) => (r.permissions as readonly string[]).includes('platform.analytics.view'))
      .map((r) => r.key as string).sort();
    expect(holding).toEqual(['billing', 'read_only', 'super_admin', 'support']);
    expect(showing).toEqual(holding);
    expect(showing).not.toContain('sales');
  });

  it('an unknown role gets the most restricted shape: every write off, no staff, no billing, no audit, no analytics', () => {
    const everything = [...WRITES.map((c) => c.shown(RESTRICTED)), RESTRICTED.staff, RESTRICTED.billing, RESTRICTED.audit, RESTRICTED.analytics, RESTRICTED.categories, RESTRICTED.editCategories, RESTRICTED.subscriptions, RESTRICTED.notifications, RESTRICTED.settings];
    expect(everything.every((v) => v === false)).toBe(true);
  });

  it('is not vacuous: a shape that drifts from its role is caught', () => {
    // The synthetic violation: a read-only role drawn with a create button.
    const drifted: Shape = { ...ROLE_SHAPES['read_only']!, restaurants: { ...ROLE_SHAPES['read_only']!.restaurants, create: true } };
    const held = heldBy('read_only');
    const mismatches = WRITES.filter((c) => c.shown(drifted) !== held.has(c.key));
    expect(mismatches.map((c) => c.key)).toEqual(['platform.tenant.provision']);
  });
});
