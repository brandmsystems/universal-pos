# Restaurant module

Restaurant-only code: the screens of sections the registry gives only to a kitchen workflow
(`orders`, `kitchens`). Layout, created as files arrive (git keeps no empty folders):
`admin/` (manager screens), `pos/`, `components/`, `pages/`, `hooks/`, `services/`, `types/`.

Today: `admin/OpenOrders.tsx` (open orders), `admin/KitchensStep.tsx` (kitchen stations).
Everything else the restaurant runs is shared with General retail and stays in `features/`.
