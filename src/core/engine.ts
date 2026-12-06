import { getActivePlayerId } from "../helpers/players";
import type { EngineContext, ReadOnlyContext } from "../types/context";
import type {
  CardSpec,
  ContinuationHandler,
  EnginePlugin,
  HookDef,
  MatchSetupOptions,
  PhaseDef,
  QueryModifierDef,
  SbaDef,
} from "../types/plugin";
import type {
  ClientEngineState,
  DispatchResult,
  EngineState,
  LegalAction,
  PlayerId,
  RawAction,
  ReadableEngineState,
  ZoneState,
} from "../types/state";
import type {
  ActionDef,
  ChoiceDef,
  QueryKey,
  StateSliceKey,
  VisualEventRedactor,
  ZoneDef,
} from "../types/tokens";
import type { DispatchOptions, TraceEntry } from "../types/trace";
import {
  deleteComponent,
  getAttachedEntities,
  getAttachmentSubtree,
  getComponent,
  getEntity,
  getRootEntity,
  setComponent,
  setEntityController,
} from "./entities";
import {
  buildPipelineRegistry,
  drainPipeline,
  runSyncEmit,
} from "./pipeline";
import { buildQueryRegistry, runDerivedQuery } from "./queries";
import {
  cloneForSimulation,
  redactState,
  type RedactOptions,
} from "./redaction";
import { nextMulberry32, normalizeSeed, shuffleArray } from "./rng";
import {
  attachEntity,
  createEntityInZone,
  createZonesFromDef,
  detachEntity,
  getEntityZone,
  getGlobalZone,
  getPlayerZone,
  moveEntity,
} from "./zones";

const DEFAULT_VISUAL_EVENT_CAP = 60;
const DEFAULT_DECK_ZONE_DEF_ID = "deck";

export interface CreateEngineConfig {
  plugins: EnginePlugin[];
  cards?: CardSpec[];
  /** Initial phase set when a match is created (defaults to first registered phase or "start"). */
  initialPhase?: string;
  /** Maximum number of rolling visual events retained in `state.visualEvents`. Defaults to 60. */
  visualEventCap?: number;
  /** Optional zone definitionId where player decks are populated during `createMatch`. Defaults to "deck". */
  deckZoneId?: string;
  /** Actions allowed even while a `pendingChoice` is active (defaults to `["concede"]`). */
  choiceBypassActions?: string[];
}

export interface CompiledEngine {
  createMatch: (setup: MatchSetupOptions) => EngineState;
  dispatch: (
    state: EngineState,
    playerId: PlayerId,
    rawAction: unknown,
    options?: DispatchOptions,
  ) => DispatchResult;
  getLegalActions: (state: ReadableEngineState, playerId: PlayerId) => LegalAction[];
  query: <TInput, TValue>(
    state: ReadableEngineState,
    queryKey: QueryKey<TInput, TValue>,
    input: TInput,
    baseValue: TValue,
  ) => TValue;
  redact: (
    state: EngineState,
    viewerId: PlayerId | null,
    options?: RedactOptions,
  ) => ClientEngineState;
  cloneForSimulation: (
    state: EngineState,
    actingPlayerId: PlayerId,
    seed?: number,
  ) => EngineState;
  getCardSpec: (cardId: string) => CardSpec | undefined;
}

/**
 * Compiles plugins and card definitions into an immutable, deterministic card engine.
 */
export function createEngine(config: CreateEngineConfig): CompiledEngine {
  const visualEventCap = config.visualEventCap ?? DEFAULT_VISUAL_EVENT_CAP;
  const deckZoneDefId = config.deckZoneId ?? DEFAULT_DECK_ZONE_DEF_ID;
  const choiceBypassActions = new Set(
    config.choiceBypassActions ?? ["concede"],
  );

  const cardSpecs = new Map<string, CardSpec>();
  for (const card of config.cards ?? []) {
    cardSpecs.set(card.id, card);
  }

  const zoneDefs: ZoneDef[] = [];
  const slices: StateSliceKey<any>[] = [];
  const phases: PhaseDef[] = [];
  const actions = new Map<string, ActionDef<any>>();
  const choices = new Map<string, ChoiceDef<any, any>>();
  const hooks: HookDef<any>[] = [];
  const queryModifiers: QueryModifierDef<any, any>[] = [];
  const sbas: SbaDef[] = [];
  const redactors = new Map<string, VisualEventRedactor<any>>();
  const continuations = new Map<string, ContinuationHandler>();

  for (const plugin of config.plugins) {
    if (plugin.zones) zoneDefs.push(...plugin.zones);
    if (plugin.slices) slices.push(...plugin.slices);
    if (plugin.phases) phases.push(...plugin.phases);
    if (plugin.actions) {
      for (const action of plugin.actions) {
        actions.set(action.type, action);
      }
    }
    if (plugin.choices) {
      for (const choice of plugin.choices) {
        choices.set(choice.type, choice);
      }
    }
    if (plugin.hooks) hooks.push(...plugin.hooks);
    if (plugin.queries) queryModifiers.push(...plugin.queries);
    if (plugin.stateBasedActions) sbas.push(...plugin.stateBasedActions);
    if (plugin.visualEventRedactors) {
      for (const [eventType, redactor] of Object.entries(
        plugin.visualEventRedactors,
      )) {
        redactors.set(eventType, redactor);
      }
    }
    if (plugin.continuations) {
      for (const [handlerId, handler] of Object.entries(plugin.continuations)) {
        continuations.set(`${plugin.id}:${handlerId}`, handler);
        continuations.set(handlerId, handler);
      }
    }
  }

  const queryRegistry = buildQueryRegistry(queryModifiers, cardSpecs);
  const pipelineRegistry = buildPipelineRegistry({
    hooks,
    cardSpecs,
    phases,
    sbas,
    continuations,
  });

  const initialPhase =
    config.initialPhase ?? phases[0]?.id ?? "start";

  function createReadOnlyContext(
    state: ReadableEngineState,
    activeStack: Set<string> = new Set(),
    depth: number = 0,
  ): ReadOnlyContext {
    return {
      get state() {
        return state;
      },
      get activePlayerId() {
        return getActivePlayerId(state);
      },
      getCardSpec: (cardId) => cardSpecs.get(cardId),
      getSlice: <T>(slice: StateSliceKey<T>): T => {
        return state.plugins[slice.id] as T;
      },
      getEntity: (entityId) => getEntity(state, entityId),
      getComponent: (entityId, comp) => getComponent(state, entityId, comp),
      getZone: (zoneId) => state.zones[zoneId] as ZoneState | undefined,
      getPlayerZone: (playerId, defId) =>
        getPlayerZone(state, playerId, defId),
      getGlobalZone: (defId) => getGlobalZone(state, defId),
      getEntityZone: (entityId) => getEntityZone(state, entityId),
      getRootEntity: (entityId) => getRootEntity(state, entityId),
      getAttachedEntities: (parentId, role) =>
        getAttachedEntities(state, parentId, role),
      getAttachmentSubtree: (rootId) => getAttachmentSubtree(state, rootId),
      query: (queryKey, input, baseValue) =>
        runDerivedQuery(
          state,
          queryRegistry,
          (nextStack, nextDepth) =>
            createReadOnlyContext(state, nextStack, nextDepth),
          queryKey,
          input,
          baseValue,
          activeStack,
          depth,
        ),
    };
  }

  function createEngineContext(
    state: EngineState,
    trace?: TraceEntry[],
  ): EngineContext {
    const ro = createReadOnlyContext(state);
    const ctx: EngineContext = {
      ...ro,
      get state() {
        return state;
      },
      get activePlayerId() {
        return getActivePlayerId(state);
      },
      setSlice: (slice, value) => {
        state.plugins[slice.id] = value;
      },
      updateSlice: (slice, updater) => {
        const current = state.plugins[slice.id] as ReturnType<typeof updater>;
        const next = updater(current);
        state.plugins[slice.id] = next;
        return next;
      },
      setComponent: (entityId, comp, value) =>
        setComponent(state, entityId, comp, value),
      deleteComponent: (entityId, comp) => deleteComponent(state, entityId, comp),
      setEntityController: (entityId, controllerId) =>
        setEntityController(state, entityId, controllerId),
      createEntity: (params) => createEntityInZone(state, params),
      moveEntity: (entityId, targetZoneId, options) => {
        if (!trace) {
          moveEntity(state, entityId, targetZoneId, options);
          return;
        }
        const beforeEntity = state.entities[entityId];
        const fromZone = beforeEntity
          ? getEntityZone(state, entityId)
          : undefined;
        moveEntity(state, entityId, targetZoneId, options);
        const afterEntity = state.entities[entityId];
        const toZone = state.zones[targetZoneId];
        if (afterEntity) {
          trace.push({
            kind: "move",
            turn: state.turnNumber,
            phase: state.phase,
            entityId,
            cardId: afterEntity.cardId,
            ownerId: afterEntity.ownerId,
            controllerId: afterEntity.controllerId,
            fromZoneId: fromZone?.zoneId ?? null,
            fromZoneDefId: fromZone?.definitionId ?? null,
            toZoneId: targetZoneId,
            toZoneDefId: toZone?.definitionId ?? null,
            ...(options?.slotIndex !== undefined
              ? { slotIndex: options.slotIndex }
              : {}),
          });
        }
      },
      attachEntity: (entityId, parentId, role) => {
        attachEntity(state, entityId, parentId, role);
        if (trace) {
          const entity = state.entities[entityId];
          const parent = state.entities[parentId];
          if (entity) {
            trace.push({
              kind: "attach",
              turn: state.turnNumber,
              phase: state.phase,
              entityId,
              cardId: entity.cardId,
              ownerId: entity.ownerId,
              controllerId: entity.controllerId,
              parentId,
              parentCardId: parent?.cardId ?? null,
              role,
            });
          }
        }
      },
      detachEntity: (entityId, targetZoneId, options) => {
        if (!trace) {
          detachEntity(state, entityId, targetZoneId, options);
          return;
        }
        const beforeEntity = state.entities[entityId];
        const fromParentId =
          beforeEntity?.location.kind === "attached"
            ? beforeEntity.location.parentId
            : null;
        const fromRole =
          beforeEntity?.location.kind === "attached"
            ? beforeEntity.location.role
            : null;
        detachEntity(state, entityId, targetZoneId, options);
        const afterEntity = state.entities[entityId];
        const toZone = state.zones[targetZoneId];
        if (afterEntity) {
          trace.push({
            kind: "detach",
            turn: state.turnNumber,
            phase: state.phase,
            entityId,
            cardId: afterEntity.cardId,
            ownerId: afterEntity.ownerId,
            controllerId: afterEntity.controllerId,
            fromParentId,
            fromRole,
            toZoneId: targetZoneId,
            toZoneDefId: toZone?.definitionId ?? null,
          });
        }
      },
      emit: (eventKey, payload, applyFn) =>
        runSyncEmit(ctx, pipelineRegistry, eventKey, payload, applyFn, trace),
      emitVisual: (visualEventKey, payload) => {
        // Skip visual history overhead during bot simulations.
        if (state.simulationMode) return;
        const id = state.nextVisualEventId;
        state.nextVisualEventId += 1;
        state.visualEvents.push({
          id,
          type: visualEventKey.id,
          payload,
        });
        if (state.visualEvents.length > visualEventCap) {
          state.visualEvents.splice(0, state.visualEvents.length - visualEventCap);
        }
        if (visualEventKey.redact && !redactors.has(visualEventKey.id)) {
          redactors.set(visualEventKey.id, visualEventKey.redact);
        }
      },
      requestChoice: (type, playerId, payload) => {
        const choiceId = `choice_${state.nextVisualEventId}_${state.turnNumber}`;
        state.nextVisualEventId += 1;
        state.pendingChoice = {
          id: choiceId,
          type,
          playerId,
          payload,
        };
      },
      enqueueContinuation: (step) => {
        state.continuationQueue.push(step);
      },
      log: (message, playerId = null) => {
        if (state.simulationMode) return;
        state.log.push({
          turn: state.turnNumber,
          playerId,
          message,
        });
      },
      setWinners: (winners, reason) => {
        if (state.winners !== null) return;
        state.winners = [...winners];
        state.winReason = reason;
        state.phase = "game_over";
        state.pendingChoice = null;
        state.continuationQueue = [];
      },
      nextRandom: () => {
        const step = nextMulberry32(state.rngState);
        state.rngState = step.nextState;
        return step.value;
      },
      shuffle: <T>(items: T[]): T[] => {
        const result = shuffleArray(items, state.rngState);
        state.rngState = result.nextState;
        return result.items;
      },
    };

    return ctx;
  }

  function createMatch(setup: MatchSetupOptions): EngineState {
    if (setup.players.length === 0) {
      throw new Error("createMatch requires at least 1 player");
    }

    const turnOrder = setup.players.map((p) => p.id);
    const playersRecord: EngineState["players"] = {};
    for (const p of setup.players) {
      playersRecord[p.id] = {
        id: p.id,
        name: p.name,
        ...(p.meta ? { meta: structuredClone(p.meta) } : {}),
      };
    }

    const zonesRecord: Record<string, ZoneState> = {};
    for (const def of zoneDefs) {
      for (const zone of createZonesFromDef(def, turnOrder)) {
        zonesRecord[zone.id] = zone;
      }
    }

    const pluginsRecord: Record<string, unknown> = {};
    for (const slice of slices) {
      pluginsRecord[slice.id] = slice.createInitialState(turnOrder);
    }

    const state: EngineState = {
      matchId: setup.matchId,
      turnNumber: 1,
      turnOrder,
      activePlayerIndex: 0,
      phase: initialPhase,
      winners: null,
      winReason: null,
      rngState: normalizeSeed(setup.seed ?? Date.now()),
      players: playersRecord,
      zones: zonesRecord,
      entities: {},
      plugins: pluginsRecord,
      pendingChoice: null,
      continuationQueue: [],
      nextVisualEventId: 1,
      nextInstanceId: 1,
      visualEvents: [],
      log: [],
    };

    const ctx = createEngineContext(state);

    // Populate player decks if a deck zone was declared by a plugin and the player provided cards.
    for (const player of setup.players) {
      if (!player.deck || player.deck.length === 0) continue;
      const deckZone = ctx.getPlayerZone(player.id, deckZoneDefId);
      if (!deckZone) continue;

      for (const entry of player.deck) {
        const cardId = typeof entry === "string" ? entry : entry.cardId;
        const meta = typeof entry === "string" ? undefined : entry.meta;
        ctx.createEntity({
          cardId,
          ownerId: player.id,
          zoneId: deckZone.id,
          meta,
        });
      }

      // Deterministically shuffle each player's starting deck.
      ctx.shuffle(deckZone.entityIds);
    }

    // Populate any configured global shared decks with neutral ownership/control.
    if (setup.sharedDecks) {
      for (const [zoneDefId, cards] of Object.entries(setup.sharedDecks)) {
        const globalZone = ctx.getGlobalZone(zoneDefId);
        if (!globalZone) {
          throw new Error(
            `sharedDecks references unknown global zone "${zoneDefId}" (register a zone with scope: "global" and id: "${zoneDefId}")`,
          );
        }
        if (globalZone.kind !== "ordered") {
          throw new Error(
            `sharedDecks zone "${zoneDefId}" must have kind "ordered" (found "${globalZone.kind}")`,
          );
        }

        for (const entry of cards) {
          const cardId = typeof entry === "string" ? entry : entry.cardId;
          const meta = typeof entry === "string" ? undefined : entry.meta;
          ctx.createEntity({
            cardId,
            ownerId: null,
            controllerId: null,
            zoneId: globalZone.id,
            meta,
          });
        }

        const shouldShuffle =
          typeof setup.shuffleSharedDecks === "boolean"
            ? setup.shuffleSharedDecks
            : (setup.shuffleSharedDecks?.[zoneDefId] ?? true);

        if (shouldShuffle) {
          ctx.shuffle(globalZone.entityIds);
        }
      }
    }

    // Run plugin match-start hooks in registration order.
    for (const plugin of config.plugins) {
      if (plugin.onMatchStart) {
        plugin.onMatchStart(ctx, setup);
      }
    }

    drainPipeline(ctx, pipelineRegistry);
    return state;
  }

  function dispatch(
    inputState: EngineState,
    playerId: PlayerId,
    rawAction: unknown,
    options?: DispatchOptions,
  ): DispatchResult {
    if (!rawAction || typeof rawAction !== "object") {
      return {
        ok: false,
        state: inputState,
        error: "Action must be an object with a string `type`",
      };
    }

    const parsedRaw = rawAction as RawAction;
    if (typeof parsedRaw.type !== "string" || parsedRaw.type.length === 0) {
      return {
        ok: false,
        state: inputState,
        error: "Action `type` must be a non-empty string",
      };
    }

    if (inputState.winners !== null) {
      return {
        ok: false,
        state: inputState,
        error: "Match is already over",
      };
    }

    if (!inputState.players[playerId]) {
      return {
        ok: false,
        state: inputState,
        error: `Unknown player "${playerId}"`,
      };
    }

    const draft = structuredClone(inputState);
    const trace: TraceEntry[] | undefined = options?.trace ? [] : undefined;
    const ctx = createEngineContext(draft, trace);

    // Choice gate: while a pendingChoice is set, only `resolve_choice` or bypass actions (e.g. `concede`) are allowed.
    if (draft.pendingChoice !== null) {
      if (parsedRaw.type === "resolve_choice") {
        const pending = draft.pendingChoice;
        if (pending.playerId !== playerId) {
          return {
            ok: false,
            state: inputState,
            error: "Waiting for another player to resolve a pending choice",
          };
        }

        const choiceDef = choices.get(pending.type);
        if (!choiceDef) {
          return {
            ok: false,
            state: inputState,
            error: `Unregistered choice type "${pending.type}"`,
          };
        }

        // Accept either `{ choiceId?, response }` or raw response directly.
        const rawPayload = parsedRaw.payload;
        let responseInput: unknown = rawPayload;
        if (
          rawPayload &&
          typeof rawPayload === "object" &&
          "response" in rawPayload
        ) {
          const envelope = rawPayload as {
            choiceId?: string;
            response: unknown;
          };
          if (envelope.choiceId && envelope.choiceId !== pending.id) {
            return {
              ok: false,
              state: inputState,
              error: `Stale choiceId "${envelope.choiceId}"`,
            };
          }
          responseInput = envelope.response;
        }

        let validatedResponse = responseInput;
        if (choiceDef.schema) {
          const result = choiceDef.schema.safeParse(responseInput);
          if (!result.success) {
            return {
              ok: false,
              state: inputState,
              error: `Invalid choice response payload for "${pending.type}"`,
            };
          }
          validatedResponse = result.data;
        }

        const validationError = choiceDef.validate(
          ctx,
          playerId,
          pending.payload,
          validatedResponse,
        );
        if (validationError !== null) {
          return {
            ok: false,
            state: inputState,
            error: validationError,
          };
        }

        // Clear pending choice before invoking resolve so resolve can request a follow-up choice.
        draft.pendingChoice = null;
        if (trace) {
          trace.push({
            kind: "choice",
            turn: draft.turnNumber,
            phase: draft.phase,
            playerId,
            choiceType: pending.type,
            choicePayload: structuredClone(pending.payload),
            response: structuredClone(validatedResponse),
          });
        }
        choiceDef.resolve(ctx, playerId, pending.payload, validatedResponse);
        drainPipeline(ctx, pipelineRegistry);
        return trace
          ? { ok: true, state: draft, trace }
          : { ok: true, state: draft };
      }

      if (!choiceBypassActions.has(parsedRaw.type)) {
        return {
          ok: false,
          state: inputState,
          error: `Must resolve pending choice "${draft.pendingChoice.type}" before taking action "${parsedRaw.type}"`,
        };
      }
    }

    const actionDef = actions.get(parsedRaw.type);
    if (!actionDef) {
      return {
        ok: false,
        state: inputState,
        error: `Unknown action type "${parsedRaw.type}"`,
      };
    }

    let validatedPayload: unknown = parsedRaw.payload;
    if (actionDef.schema) {
      const result = actionDef.schema.safeParse(parsedRaw.payload);
      if (!result.success) {
        return {
          ok: false,
          state: inputState,
          error: `Invalid action payload for "${actionDef.type}"`,
        };
      }
      validatedPayload = result.data;
    }

    const validationError = actionDef.validate(ctx, playerId, validatedPayload);
    if (validationError !== null) {
      return {
        ok: false,
        state: inputState,
        error: validationError,
      };
    }

    if (trace) {
      trace.push({
        kind: "action",
        turn: draft.turnNumber,
        phase: draft.phase,
        playerId,
        actionType: actionDef.type,
        payload: structuredClone(validatedPayload),
      });
    }
    actionDef.execute(ctx, playerId, validatedPayload);
    drainPipeline(ctx, pipelineRegistry);

    return trace
      ? { ok: true, state: draft, trace }
      : { ok: true, state: draft };
  }

  function getLegalActions(
    state: ReadableEngineState,
    playerId: PlayerId,
  ): LegalAction[] {
    if (state.winners !== null || !state.players[playerId]) {
      return [];
    }

    const roCtx = createReadOnlyContext(state);

    if (state.pendingChoice !== null) {
      const pending = state.pendingChoice;
      if (pending.playerId !== playerId) {
        return [];
      }
      const choiceDef = choices.get(pending.type);
      if (!choiceDef?.getLegalResponses) {
        return [];
      }
      return choiceDef
        .getLegalResponses(roCtx, playerId, pending.payload)
        .map((response) => ({
          type: "resolve_choice",
          payload: { choiceId: pending.id, response },
        }));
    }

    const legal: LegalAction[] = [];
    for (const actionDef of actions.values()) {
      if (!actionDef.getLegalActions) continue;
      const payloads = actionDef.getLegalActions(roCtx, playerId);
      for (const payload of payloads) {
        legal.push({ type: actionDef.type, payload });
      }
    }

    return legal;
  }

  return {
    createMatch,
    dispatch,
    getLegalActions,
    query: (state, queryKey, input, baseValue) =>
      runDerivedQuery(
        state,
        queryRegistry,
        (nextStack, nextDepth) =>
          createReadOnlyContext(state, nextStack, nextDepth),
        queryKey,
        input,
        baseValue,
      ),
    redact: (state, viewerId, options) =>
      redactState(state, viewerId, redactors, options),
    cloneForSimulation: (state, actingPlayerId, seed) =>
      cloneForSimulation(state, actingPlayerId, seed),
    getCardSpec: (cardId) => cardSpecs.get(cardId),
  };
}
