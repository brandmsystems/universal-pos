# Business modules

Code that only ONE business type uses lives in `business-modules/<type>/`.

- **Shared code stays shared.** A screen that more than one type runs (the till's `NewOrder`, `Desk`,
  payment, printing, Setup, Menu, Tax, Bills ...) lives in `features/`, `components/`, `lib/` or
  `services/`, never in a type's folder. General retail runs the same till with
  `workflow: counter_sale`.
- **A type never imports another type's folder**, and shared code never imports a type's folder:
  a shared screen that needs a type's piece takes it as a prop from the shell (`src/app/<shell>/`).
- No screen branches on a type's name; the registry (`shared/src/constants/businessTypes.ts`) says
  which sections and modules a type has.
- Adding a type: one registry entry, one database CHECK (a test ties both), then its own folder here.

See `universal.pos.md` sections 6, 7 and 15.2.
