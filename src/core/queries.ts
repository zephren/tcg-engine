import type { ReadOnlyContext } from "../types/context";
import type {
  CardQueryBehavior,
  CardSpec,
  QueryModifierDef,
} from "../types/plugin";
import type { CardEntity, ReadableEngineState } from "../types/state";
import type { QueryKey } from "../types/tokens";
import { getEntityZone } from "./zones";

const MAX_QUERY_DEPTH = 16;

/**
 * Thrown when a derived query triggers itself recursively or exceeds the
 * maximum nesting depth, preventing infinite recursion from buggy auras.
 */
export class QueryCycleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryCycleError";
  }
}

export interface IndexedCardQueryBehavior {
  cardId: string;
  behavior: CardQueryBehavior<any, any>;
}

export interface QueryRegistry {
  pluginModifiersByQuery: Map<string, QueryModifierDef<any, any>[]>;
  cardModifiersByQuery: Map<string, IndexedCardQueryBehavior[]>;
}

/**
 * Builds a lookup index of plugin and card query modifiers keyed by `QueryKey.id`.
 */
export function buildQueryRegistry(
  pluginModifiers: QueryModifierDef<any, any>[],
  cardSpecs: Map<string, CardSpec>,
): QueryRegistry {
  const pluginModifiersByQuery = new Map<string, QueryModifierDef<any, any>[]>();
  for (const mod of pluginModifiers) {
    const list = pluginModifiersByQuery.get(mod.query.id) ?? [];
    list.push(mod);
    pluginModifiersByQuery.set(mod.query.id, list);
  }

  const cardModifiersByQuery = new Map<string, IndexedCardQueryBehavior[]>();
  for (const spec of cardSpecs.values()) {
    if (!spec.behaviors) continue;
    for (const behavior of spec.behaviors) {
      if (behavior.kind !== "query") continue;
      const list = cardModifiersByQuery.get(behavior.query.id) ?? [];
      list.push({ cardId: spec.id, behavior });
      cardModifiersByQuery.set(behavior.query.id, list);
    }
  }

  return { pluginModifiersByQuery, cardModifiersByQuery };
}

/**
 * Builds a deterministic stack signature for cycle detection on `(queryId, input)`.
 */
function buildQuerySignature(queryId: string, input: unknown): string {
  try {
    return `${queryId}:${JSON.stringify(input)}`;
  } catch {
    return queryId;
  }
}

interface CandidateModifier {
  priority: number;
  order: number;
  apply: (ctx: ReadOnlyContext, input: unknown, value: unknown) => unknown;
}

/**
 * Executes a derived query across all matching plugin modifiers and active card
 * behaviors in ascending priority order, protected by a cycle & depth guard.
 */
export function runDerivedQuery<TInput, TValue>(
  state: ReadableEngineState,
  registry: QueryRegistry,
  createCtx: (activeStack: Set<string>, depth: number) => ReadOnlyContext,
  queryKey: QueryKey<TInput, TValue>,
  input: TInput,
  baseValue: TValue,
  activeStack: Set<string> = new Set(),
  depth: number = 0,
): TValue {
  if (depth >= MAX_QUERY_DEPTH) {
    throw new QueryCycleError(
      `Query "${queryKey.id}" exceeded max nesting depth (${MAX_QUERY_DEPTH})`,
    );
  }

  const signature = buildQuerySignature(queryKey.id, input);
  if (activeStack.has(signature)) {
    throw new QueryCycleError(
      `Circular query detected for "${signature}"`,
    );
  }

  const nextStack = new Set(activeStack);
  nextStack.add(signature);
  const ctx = createCtx(nextStack, depth + 1);

  const candidates: CandidateModifier[] = [];
  let order = 0;

  // 1. Plugin-registered modifiers for this query.
  const pluginMods = registry.pluginModifiersByQuery.get(queryKey.id) ?? [];
  for (const mod of pluginMods) {
    candidates.push({
      priority: mod.priority ?? 0,
      order: order++,
      apply: (c, inp, val) => {
        if (mod.when && !mod.when(c, inp, val)) return val;
        return mod.apply(c, inp, val);
      },
    });
  }

  // 2. Active card-scoped query behaviors for entities in their `activeInZones`.
  const cardMods = registry.cardModifiersByQuery.get(queryKey.id) ?? [];
  if (cardMods.length > 0) {
    const behaviorsByCardId = new Map<string, CardQueryBehavior<any, any>[]>();
    for (const entry of cardMods) {
      const list = behaviorsByCardId.get(entry.cardId) ?? [];
      list.push(entry.behavior);
      behaviorsByCardId.set(entry.cardId, list);
    }

    const entities: CardEntity[] = Object.values(state.entities);
    for (const entity of entities) {
      const behaviors = behaviorsByCardId.get(entity.cardId);
      if (!behaviors) continue;
      const resolvedZone = getEntityZone(state, entity.instanceId);
      if (!resolvedZone) continue;

      for (const behavior of behaviors) {
        if (
          entity.location.kind === "attached" &&
          !behavior.activeAttachmentRoles?.includes(entity.location.role)
        ) {
          continue;
        }
        if (!behavior.activeInZones.includes(resolvedZone.definitionId)) {
          continue;
        }
        candidates.push({
          priority: behavior.priority ?? 0,
          order: order++,
          apply: (c, inp, val) => {
            if (behavior.when && !behavior.when(c, entity, inp, val)) {
              return val;
            }
            return behavior.apply(c, entity, inp, val);
          },
        });
      }
    }
  }

  candidates.sort((a, b) => a.priority - b.priority || a.order - b.order);

  let current: unknown = baseValue;
  for (const candidate of candidates) {
    current = candidate.apply(ctx, input, current);
  }

  return current as TValue;
}
