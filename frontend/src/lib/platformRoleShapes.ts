/* Pure data: no component, no import. The sync test imports this file in Node. */

/** What a restaurant row's buttons may do for a role (drawing only; the server holds the keys). */
export interface RestaurantPermissions {
  readonly create: boolean;
  readonly edit: boolean;
  readonly toggleStatus: boolean;
  readonly changeSubscription: boolean;
  /** A new address (slug). Super Admin only; the server holds the key. */
  readonly rename: boolean;
  /** A restaurant's staff and their PINs (`platform.tenant.staff`): Sales person and Super Admin. */
  readonly manageStaff: boolean;
  /**
   * Its country and currency, before its first bill (`platform.tenant.country`):
   * Super Admin, and a Sales person only while a Super Admin allows it -- the
   * modal reads that setting and says so; the server decides.
   */
  readonly changeCountry: boolean;
}

/**
 * ###########################################################################
 * WHAT EACH ROLE IS SHOWN. A CLIENT COPY OF `src/modules/authz/platformRoles.ts`, AND
 * IT DECIDES DRAWING ONLY.
 *
 * The client cannot import `src/` (the bundle gate), so the few keys that decide
 * which screens and buttons exist are restated here (this file, so a test can read it:
 * `backend/tests/authz/platformRoleShapes.test.ts` holds it to `platformRoles.ts`). Every one of them is
 * enforced again at the server against the token's role, so a drift here draws
 * a button that answers "your role is not allowed" -- it never writes. An
 * unknown role gets the most restricted shape, not the most generous.
 * ###########################################################################
 */
export interface RoleShape {
  readonly home: 'estate' | 'sales';
  readonly staff: boolean;
  readonly billing: boolean;
  readonly publishPlans: boolean;
  /** The Audit logs screen (`platform.audit.view`). */
  readonly audit: boolean;
  /** The Analytics screen (`platform.analytics.view`). */
  readonly analytics: boolean;
  /** The Platform settings page (`platform.settings.view`), read only. */
  readonly settings: boolean;
  /** The notification bell and page (`platform.self.view`; the server filters the feed to what the role may read). */
  readonly notifications: boolean;
  /** The Subscriptions screen (`platform.subscription.view`). */
  readonly subscriptions: boolean;
  /** The Business categories screen (`platform.settings.view`). */
  readonly categories: boolean;
  /** Changing a category (`platform.settings.edit`): Super Admin only. */
  readonly editCategories: boolean;
  readonly restaurants: RestaurantPermissions;
}

export const NOTHING: RestaurantPermissions = {
  create: false, edit: false, toggleStatus: false, changeSubscription: false, rename: false, manageStaff: false,
  changeCountry: false,
};

export const ROLE_SHAPES: Readonly<Record<string, RoleShape>> = {
  super_admin: {
    home: 'estate', staff: true, billing: true, publishPlans: true, audit: true, analytics: true, notifications: true, settings: true, subscriptions: true, categories: true, editCategories: true,
    restaurants: { create: true, edit: true, toggleStatus: true, changeSubscription: true, rename: true, manageStaff: true, changeCountry: true },
  },
  sales: {
    home: 'sales', staff: false, billing: false, publishPlans: false, audit: false, analytics: false, notifications: false, settings: false, subscriptions: false, categories: false, editCategories: false,
    restaurants: { create: true, edit: true, toggleStatus: false, changeSubscription: true, rename: false, manageStaff: true, changeCountry: true },
  },
  support: {
    home: 'estate', staff: false, billing: true, publishPlans: false, audit: true, analytics: true, notifications: true, settings: true, subscriptions: true, categories: true, editCategories: false,
    restaurants: { ...NOTHING, edit: true },
  },
  billing: {
    home: 'estate', staff: false, billing: true, publishPlans: true, audit: true, analytics: true, notifications: true, settings: true, subscriptions: true, categories: true, editCategories: false,
    restaurants: { ...NOTHING, toggleStatus: true, changeSubscription: true },
  },
  read_only: {
    home: 'estate', staff: false, billing: true, publishPlans: false, audit: false, analytics: true, notifications: true, settings: true, subscriptions: true, categories: true, editCategories: false, restaurants: NOTHING,
  },
};

export const RESTRICTED: RoleShape = {
  home: 'estate', staff: false, billing: false, publishPlans: false, audit: false, analytics: false, notifications: false, settings: false, subscriptions: false, categories: false, editCategories: false, restaurants: NOTHING,
};
