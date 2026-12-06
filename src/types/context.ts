import type { CardSpec } from "./plugin";
import type {
  CardEntity,
  ContinuationStep,
  EngineState,
  InstanceId,
  PlayerId,
  ReadableEngineState,
  ZoneId,
  ZoneState,
} from "./state";
import type {
  ComponentKey,
  EventKey,
  QueryKey,
  StateSliceKey,
  VisualEventKey,
} from "./tokens";

export interface ResolvedEntityZone {
  zoneId: ZoneId;
  definitionId: string;
  ownerId: PlayerId | null;
  slotIndex?: number;
}

export interface MoveEntityOptions {
  slotIndex?: number;
  position?: "top" | "bottom" | number;
  /**
   * Explicitly updates `entity.controllerId` during the move/detach (including `null` for neutral zones).
   * Takes precedence over `syncControllerToZoneOwner`.
   */
  controllerId?: PlayerId | null;
  /**
   * When `true` and `controllerId` is not explicitly provided, sets `entity.controllerId = targetZone.ownerId`
   * (including `null` when moving into a global zone). Defaults to `false`.
   */
  syncControllerToZoneOwner?: boolean;
}

export interface CreateEntityParams {
  cardId: string;
  ownerId: PlayerId | null;
  controllerId?: PlayerId | null;
  zoneId: ZoneId;
  slotIndex?: number;
  position?: "top" | "bottom" | number;
  meta?: Record<string, unknown>;
}

export type EmitResult<TPayload> =
  | { cancelled: true }
  | { cancelled: false; payload: TPayload };

/**
 * Read-only context available inside query modifiers, action/choice validators,
 * hook `when` predicates, and legal-action enumerators.
 */
export interface ReadOnlyContext {
  readonly state: ReadableEngineState;
  readonly activePlayerId: PlayerId;

  getCardSpec: (cardId: string) => CardSpec | undefined;
  getSlice: <T>(slice: StateSliceKey<T>) => T;
  getEntity: (entityId: InstanceId) => CardEntity | undefined;
  getComponent: <T>(
    entityId: InstanceId,
    comp: ComponentKey<T>,
  ) => T | undefined;
  getZone: (zoneId: ZoneId) => ZoneState | undefined;
  getPlayerZone: (
    playerId: PlayerId,
    definitionId: string,
  ) => ZoneState | undefined;
  getGlobalZone: (definitionId: string) => ZoneState | undefined;
  getEntityZone: (entityId: InstanceId) => ResolvedEntityZone | null;
  getRootEntity: (entityId: InstanceId) => CardEntity | undefined;
  getAttachedEntities: (parentId: InstanceId, role?: string) => CardEntity[];
  getAttachmentSubtree: (rootId: InstanceId) => CardEntity[];

  query: <TInput, TValue>(
    queryKey: QueryKey<TInput, TValue>,
    input: TInput,
    baseValue: TValue,
  ) => TValue;
}

/**
 * Mutable execution context available inside action `execute`, choice `resolve`,
 * hooks, phase callbacks, continuations, SBAs, and `onMatchStart`.
 */
export interface EngineContext extends ReadOnlyContext {
  readonly state: EngineState;

  setSlice: <T>(slice: StateSliceKey<T>, value: T) => void;
  updateSlice: <T>(slice: StateSliceKey<T>, updater: (current: T) => T) => T;
  setComponent: <T>(
    entityId: InstanceId,
    comp: ComponentKey<T>,
    value: T,
  ) => void;
  deleteComponent: <T>(entityId: InstanceId, comp: ComponentKey<T>) => void;
  setEntityController: (
    entityId: InstanceId,
    controllerId: PlayerId | null,
  ) => void;

  createEntity: (params: CreateEntityParams) => CardEntity;
  moveEntity: (
    entityId: InstanceId,
    targetZoneId: ZoneId,
    options?: MoveEntityOptions,
  ) => void;
  attachEntity: (
    entityId: InstanceId,
    parentId: InstanceId,
    role: string,
  ) => void;
  detachEntity: (
    entityId: InstanceId,
    targetZoneId: ZoneId,
    options?: MoveEntityOptions,
  ) => void;

  /**
   * Synchronous event emit:
   * 1. Runs `before` hooks synchronously (may modify payload or cancel).
   * 2. If not cancelled, invokes `applyFn(finalPayload)` immediately.
   * 3. Pushes an `after_event` continuation step onto `state.continuationQueue`.
   */
  emit: <TPayload>(
    eventKey: EventKey<TPayload>,
    payload: TPayload,
    applyFn?: (finalPayload: TPayload) => void,
  ) => EmitResult<TPayload>;

  /** Appends a visual animation event (skipped when `state.simulationMode` is true). */
  emitVisual: <TPayload>(
    visualEventKey: VisualEventKey<TPayload>,
    payload: TPayload,
  ) => void;

  /** Pauses pipeline execution until the target player resolves the pending choice. */
  requestChoice: <TPayload>(
    type: string,
    playerId: PlayerId,
    payload: TPayload,
  ) => void;

  /** Enqueues a continuation step to run in FIFO order after current steps. */
  enqueueContinuation: (step: ContinuationStep) => void;

  /** Appends an entry to the match log (skipped when `state.simulationMode` is true). */
  log: (message: string, playerId?: PlayerId | null) => void;

  /** Marks the match as finished with one or more winners (or `[]` for a draw) and transitions phase to `game_over`. */
  setWinners: (winners: PlayerId[], reason: string) => void;

  /** Advances the deterministic state PRNG and returns a float in [0, 1). */
  nextRandom: () => number;

  /** Deterministically shuffles an array in-place using the state PRNG and returns it. */
  shuffle: <T>(items: T[]) => T[];
}
