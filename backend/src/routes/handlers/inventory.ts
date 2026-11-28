import type { FastifyRequest } from 'fastify';
import type { RouteDefinition } from '../../middleware/routeRegistry.js';
import { activeBranch } from '../../modules/businesses/setup.js';
import {
  adjustStock, movementHistory, offeredReasons, stockLevels, trackItem, wasteStock,
} from '../../modules/inventory/stock.js';
import { AdminBranchConflictError } from './admin.js';

/**
 * Stock of sold items, for the manager (module `inventory`). Branch-wise: the branch is the
 * session's own, or the one a branch-less manager names in the query -- never in a body.
 */

type Handler = RouteDefinition['handler'];

function body<T>(request: FastifyRequest): T {
  const raw = request.body;
  return (raw !== null && typeof raw === 'object' ? raw : {}) as T;
}

function param(request: FastifyRequest, name: string): string {
  const value = (request.params as Record<string, unknown>)[name];
  if (typeof value !== 'string') throw new Error(`missing path parameter ${name}`);
  return value;
}

function query(request: FastifyRequest, name: string): string | null {
  const value = (request.query as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function subject(request: FastifyRequest): string {
  const sub = (request.claims ?? {})['sub'];
  if (typeof sub !== 'string') throw new Error('no subject on a verified token');
  return sub;
}

function namedBranch(request: FastifyRequest): string | null {
  const own = (request.claims ?? {})['branch_id'];
  const named = query(request, 'branchId');
  if (typeof own === 'string' && named !== null && named !== own) throw new AdminBranchConflictError();
  return typeof own === 'string' ? own : named;
}

export function inventoryHandlers(): Record<string, Handler> {
  return {
    stockLevels: async (request, _reply, context) => stockLevels(context, {
      branchId: await activeBranch(context, namedBranch(request)),
      lowOnly: query(request, 'low') === '1', search: query(request, 'q'),
    }),
    stockMovements: async (request, _reply, context) => movementHistory(context, {
      branchId: await activeBranch(context, namedBranch(request)),
      itemId: query(request, 'itemId'), limit: Number.parseInt(query(request, 'limit') ?? '50', 10),
    }),
    stockReasons: async () => offeredReasons(),
    stockTrack: async (request, _reply, context) => {
      const input = body<{ openingQty?: unknown; unitCostMinor?: unknown }>(request);
      return trackItem(context, {
        itemId: param(request, 'id'), branchId: await activeBranch(context, namedBranch(request)),
        openingQty: input.openingQty, unitCostMinor: input.unitCostMinor, actorUserId: subject(request),
      });
    },
    stockAdjust: async (request, _reply, context) => {
      const input = body<{ qty?: unknown; reasonKey?: unknown; note?: unknown; requestKey?: unknown }>(request);
      return adjustStock(context, {
        itemId: param(request, 'id'), branchId: await activeBranch(context, namedBranch(request)),
        qty: input.qty, reasonKey: input.reasonKey, note: input.note,
        dedupeKey: typeof input.requestKey === 'string' ? `adj:${input.requestKey}` : null, actorUserId: subject(request),
      });
    },
    stockWaste: async (request, _reply, context) => {
      const input = body<{ qty?: unknown; reasonKey?: unknown; note?: unknown; requestKey?: unknown }>(request);
      return wasteStock(context, {
        itemId: param(request, 'id'), branchId: await activeBranch(context, namedBranch(request)),
        qty: input.qty, reasonKey: input.reasonKey, note: input.note,
        dedupeKey: typeof input.requestKey === 'string' ? `waste:${input.requestKey}` : null, actorUserId: subject(request),
      });
    },
  };
}
