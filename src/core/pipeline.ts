import type { EmitResult, EngineContext } from "../types/context";
import type {
  BeforeHookResult,
  CardHookBehavior,
  CardSpec,
  ContinuationHandler,
  HookDef,
  HookTiming,
  PhaseDef,
  SbaDef,
} from "../types/plugin";
import type { CardEntity, EngineState } from "../types/state";
import type { EventKey } from "../types/tokens";
import type { TraceEntry } from "../types/trace";
import { getEntityZone } from "./zones";

const MAX_PIPELINE_ITERATIONS = 200;

export interface IndexedCardHookBehavior {
  cardId: string;
  behavior: CardHookBehavior<any>;
}

export interface PipelineRegistry {
  hooksByEvent: Map<string, HookDef<any>[]>;
  cardHooksByEvent: Map<string, IndexedCardHookBehavior[]>;
  phases: Map<string, PhaseDef>;
  sbas: SbaDef[];
  continuations: Map<string, ContinuationHandler>;
}

/**
 * Builds lookup tables for event hooks, card behaviors, phases, SBAs, and continuations.
 */
export function buildPipelineRegistry(params: {
  hooks: HookDef<any>[];
  cardSpecs: Map<string, CardSpec>;
  phases: PhaseDef[];
  sbas: SbaDef[];
  continuations: Map<string, ContinuationHandler>;
}): PipelineRegistry {
  const hooksByEvent = new Map<string, HookDef<any>[]>();
  for (const hook of params.hooks) {
    const key = `${hook.timing}:${hook.event.id}`;
    const list = hooksByEvent.get(key) ?? [];
    list.push(hook);
    hooksByEvent.set(key, list);
  }

  const cardHooksByEvent = new Map<string, IndexedCardHookBehavior[]>();
  for (const spec of params.cardSpecs.values()) {
    if (!spec.behaviors) continue;
    for (const behavior of spec.behaviors) {
      if (behavior.kind !== "hook") continue;
      const key = `${behavior.timing}:${behavior.event.id}`;
      const list = cardHooksByEvent.get(key) ?? [];
      list.push({ cardId: spec.id, behavior });
      cardHooksByEvent.set(key, list);
    }
  }

  const phases = new Map<string, PhaseDef>();
  for (const phase of params.phases) {
    phases.set(phase.id, phase);
  }

  const sbas = [...params.sbas].sort(
    (a, b) => (a.priority ?? 0) - (b.priority ?? 0),
  );

  return {
    hooksByEvent,
    cardHooksByEvent,
    phases,
    sbas,
    continuations: params.continuations,
  };
}

interface CandidateHook {
  key: string;
  priority: number;
  order: number;
  run: (ctx: EngineContext, payload: unknown) => BeforeHookResult<unknown> | void;
}

/**
 * Checks whether an entity's attachment state allows `behavior` to activate:
 * root entities (`location.kind === "zone"`) always qualify, whereas attached
 * entities only qualify when their `location.role` is opted into via `activeAttachmentRoles`.
 */
function isBehaviorAttachmentActive(
  entity: CardEntity,
  behavior: { activeAttachmentRoles?: string[] },
): boolean {
  if (entity.location.kind === "zone") return true;
  return Boolean(behavior.activeAttachmentRoles?.includes(entity.location.role));
}

/**
 * Collects all matching plugin hooks and active card behaviors for `(timing, eventId)`
 * sorted by ascending priority (preserving registration order on ties).
 */
function collectMatchingHooks(
  state: EngineState,
  registry: PipelineRegistry,
  timing: HookTiming,
  eventId: string,
): CandidateHook[] {
  const key = `${timing}:${eventId}`;
  const candidates: CandidateHook[] = [];
  let order = 0;

  const pluginHooks = registry.hooksByEvent.get(key) ?? [];
  for (let idx = 0; idx < pluginHooks.length; idx += 1) {
    const hook = pluginHooks[idx];
    candidates.push({
      key: `plugin:${idx}`,
      priority: hook.priority ?? 0,
      order: order++,
      run: (ctx, payload) => {
        if (hook.when && !hook.when(ctx, payload)) return undefined;
        return hook.run(ctx, payload);
      },
    });
  }

  const cardHooks = registry.cardHooksByEvent.get(key) ?? [];
  if (cardHooks.length > 0) {
    const behaviorsByCardId = new Map<string, CardHookBehavior<any>[]>();
    for (const entry of cardHooks) {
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

      for (let bIdx = 0; bIdx < behaviors.length; bIdx += 1) {
        const behavior = behaviors[bIdx];
        if (
          !isBehaviorAttachmentActive(entity, behavior) ||
          !behavior.activeInZones.includes(resolvedZone.definitionId)
        ) {
          continue;
        }
        candidates.push({
          key: `card:${entity.instanceId}:${bIdx}`,
          priority: behavior.priority ?? 0,
          order: order++,
          run: (ctx, payload) => {
            // Re-verify entity still exists and is still in an active zone/attachment role
            // in case an earlier hook moved, attached, or destroyed it.
            const liveEntity = ctx.getEntity(entity.instanceId);
            if (!liveEntity || !isBehaviorAttachmentActive(liveEntity, behavior)) {
              return undefined;
            }
            const liveZone = getEntityZone(ctx.state, liveEntity.instanceId);
            if (!liveZone || !behavior.activeInZones.includes(liveZone.definitionId)) {
              return undefined;
            }
            if (behavior.when && !behavior.when(ctx, liveEntity, payload)) {
              return undefined;
            }
            return behavior.run(ctx, liveEntity, payload);
          },
        });
      }
    }
  }

  candidates.sort((a, b) => a.priority - b.priority || a.order - b.order);
  return candidates;
}

/**
 * Runs a synchronous event emission:
 * 1. Executes matching `before` hooks in priority order (can modify payload or cancel).
 * 2. If not cancelled, runs `applyFn(finalPayload)` immediately.
 * 3. Enqueues an `after_event` continuation step so `after` triggers run in FIFO order.
 */
export function runSyncEmit<TPayload>(
  ctx: EngineContext,
  registry: PipelineRegistry,
  eventKey: EventKey<TPayload>,
  payload: TPayload,
  applyFn?: (finalPayload: TPayload) => void,
  trace?: TraceEntry[],
): EmitResult<TPayload> {
  const beforeHooks = collectMatchingHooks(
    ctx.state,
    registry,
    "before",
    eventKey.id,
  );

  let currentPayload: TPayload = payload;
  let modified = false;
  for (const hook of beforeHooks) {
    const result = hook.run(ctx, currentPayload);
    if (result && "cancel" in result && result.cancel) {
      if (trace) {
        trace.push({
          kind: "event",
          turn: ctx.state.turnNumber,
          phase: ctx.state.phase,
          eventId: eventKey.id,
          payload: structuredClone(currentPayload),
          cancelled: true,
          modified,
        });
      }
      return { cancelled: true };
    }
    if (result && "payload" in result) {
      currentPayload = result.payload as TPayload;
      modified = true;
    }
  }

  if (trace) {
    trace.push({
      kind: "event",
      turn: ctx.state.turnNumber,
      phase: ctx.state.phase,
      eventId: eventKey.id,
      payload: structuredClone(currentPayload),
      cancelled: false,
      modified,
    });
  }

  if (applyFn) {
    applyFn(currentPayload);
  }

  ctx.state.continuationQueue.push({
    kind: "after_event",
    payload: {
      eventId: eventKey.id,
      payload: currentPayload,
      firedKeys: [],
    },
  });

  return { cancelled: false, payload: currentPayload };
}

interface AfterEventStepPayload {
  eventId: string;
  payload: unknown;
  firedKeys?: string[];
  minPriority?: number;
}

interface PhaseStepPayload {
  targetPhase: string;
}

/**
 * Transitions the match to `targetPhase`, running `onExit` on the old phase
 * and `onEnter` on the new phase.
 */
export function transitionPhase(
  ctx: EngineContext,
  registry: PipelineRegistry,
  targetPhase: string,
): void {
  const prevPhaseDef = registry.phases.get(ctx.state.phase);
  if (prevPhaseDef?.onExit) {
    prevPhaseDef.onExit(ctx);
  }
  ctx.state.phase = targetPhase;
  const nextPhaseDef = registry.phases.get(targetPhase);
  if (nextPhaseDef?.onEnter) {
    nextPhaseDef.onEnter(ctx);
  }
}

/**
 * Drains `state.continuationQueue` and runs State-Based Actions (SBAs) to a fixed point.
 * Stops immediately if a `pendingChoice` is requested or a `winner` is declared.
 */
export function drainPipeline(
  ctx: EngineContext,
  registry: PipelineRegistry,
): void {
  let iterations = 0;

  while (true) {
    if (ctx.state.pendingChoice !== null || ctx.state.winners !== null) {
      return;
    }

    iterations += 1;
    if (iterations > MAX_PIPELINE_ITERATIONS) {
      throw new Error(
        `Pipeline exceeded max iterations (${MAX_PIPELINE_ITERATIONS}); possible infinite trigger or SBA loop`,
      );
    }

    // 1. Drain next continuation step if available.
    if (ctx.state.continuationQueue.length > 0) {
      const step = ctx.state.continuationQueue.shift()!;

      if (step.kind === "after_event") {
        const data = step.payload as AfterEventStepPayload;
        const firedKeys = new Set<string>(data.firedKeys ?? []);
        let minPriority = data.minPriority ?? Number.NEGATIVE_INFINITY;

        // Re-evaluate matching hooks dynamically after each hook runs so cards that
        // enter an active zone during an earlier priority step (e.g. Forecast sliding
        // into Active Weather at priority 20) can fire at later priority steps (e.g. 40).
        while (true) {
          const afterHooks = collectMatchingHooks(
            ctx.state,
            registry,
            "after",
            data.eventId,
          );
          const nextHook = afterHooks.find(
            (h) => !firedKeys.has(h.key) && h.priority >= minPriority,
          );
          if (!nextHook) break;

          firedKeys.add(nextHook.key);
          minPriority = nextHook.priority;
          nextHook.run(ctx, data.payload);

          if (ctx.state.winners !== null) {
            return;
          }
          if (ctx.state.pendingChoice !== null) {
            // Preserve remaining `after` hooks for this event at the front of the queue
            // so they resume automatically once the player resolves the choice.
            ctx.state.continuationQueue.unshift({
              kind: "after_event",
              payload: {
                eventId: data.eventId,
                payload: data.payload,
                firedKeys: Array.from(firedKeys),
                minPriority,
              },
            });
            return;
          }
        }
      } else if (step.kind === "phase_step") {
        const data = step.payload as PhaseStepPayload;
        transitionPhase(ctx, registry, data.targetPhase);
      } else if (step.kind === "plugin_callback") {
        const key = step.pluginId
          ? `${step.pluginId}:${step.handlerId ?? ""}`
          : (step.handlerId ?? "");
        const handler =
          registry.continuations.get(key) ??
          (step.handlerId ? registry.continuations.get(step.handlerId) : undefined);
        if (!handler) {
          throw new Error(`No continuation handler registered for "${key}"`);
        }
        handler(ctx, step.payload);
      }

      continue;
    }

    // 2. Queue is empty: run all registered SBAs in priority order.
    let sbaMutated = false;
    for (const sba of registry.sbas) {
      if (ctx.state.pendingChoice !== null || ctx.state.winners !== null) {
        return;
      }
      const mutated = sba.run(ctx);
      if (mutated) {
        sbaMutated = true;
      }
    }

    // If an SBA mutated state or enqueued new continuations, repeat until fixed point.
    if (!sbaMutated && ctx.state.continuationQueue.length === 0) {
      return;
    }
  }
}
