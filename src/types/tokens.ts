import type { EngineContext, ReadOnlyContext } from "./context";
import type { EngineState, PlayerId, ZoneKind, ZoneVisibility } from "./state";

/**
 * Structural schema interface compatible with Zod (`safeParse`) or custom runtime parsers.
 * Used to validate untrusted action/choice payloads at the engine boundary.
 */
export interface PayloadSchema<T> {
  safeParse: (
    input: unknown,
  ) =>
    | { success: true; data: T }
    | { success: false; error?: unknown };
}

/** Typed token identifying a plugin-owned state slice inside `state.plugins[id]`. */
export interface StateSliceKey<T> {
  readonly id: string;
  readonly createInitialState: (players: PlayerId[]) => T;
}

/** Typed token identifying a plugin-owned component inside `entity.components[id]`. */
export interface ComponentKey<T> {
  readonly id: string;
  /** Phantom field preserving the component's value type. */
  readonly __valueType?: T;
}

/** Typed token identifying a derived query in the query pipeline. */
export interface QueryKey<TInput, TValue> {
  readonly id: string;
  /** Phantom fields preserving query input and value types. */
  readonly __inputType?: TInput;
  readonly __valueType?: TValue;
}

/** Typed token identifying a hookable domain event. */
export interface EventKey<TPayload> {
  readonly id: string;
  /** Phantom field preserving event payload type. */
  readonly __payloadType?: TPayload;
}

/** Function that redacts a visual event payload for a specific viewer. */
export type VisualEventRedactor<TPayload = unknown> = (
  payload: TPayload,
  viewerId: PlayerId | null,
  state: EngineState,
  options?: { revealAllHands?: boolean },
) => unknown;

/** Typed token identifying a client-facing visual animation event. */
export interface VisualEventKey<TPayload> {
  readonly id: string;
  readonly redact?: VisualEventRedactor<TPayload>;
  /** Phantom field preserving visual event payload type. */
  readonly __payloadType?: TPayload;
}

/** Declarative zone template registered by a plugin. */
export interface ZoneDef {
  id: string;
  scope: "perPlayer" | "global";
  kind: ZoneKind;
  visibility: ZoneVisibility;
  /** Optional max number of root entities allowed in the zone (or per slot). */
  capacity?: number;
  /** Required for "slotted" zones: number of fixed slots to initialize. */
  slotCount?: number;
}

/** Declarative action definition registered by a plugin. */
export interface ActionDef<TPayload = unknown> {
  type: string;
  schema?: PayloadSchema<TPayload>;
  /** Returns null when legal, or a human-readable error message when illegal. */
  validate: (
    ctx: ReadOnlyContext,
    playerId: PlayerId,
    payload: TPayload,
  ) => string | null;
  execute: (ctx: EngineContext, playerId: PlayerId, payload: TPayload) => void;
  /** Optional enumerator returning all legal payloads for `playerId` in the current state. */
  getLegalActions?: (ctx: ReadOnlyContext, playerId: PlayerId) => TPayload[];
}

/** Declarative pending choice definition registered by a plugin. */
export interface ChoiceDef<TPayload = unknown, TResponse = unknown> {
  type: string;
  schema?: PayloadSchema<TResponse>;
  /** Returns null when the response is valid, or an error string otherwise. */
  validate: (
    ctx: ReadOnlyContext,
    playerId: PlayerId,
    choicePayload: TPayload,
    response: TResponse,
  ) => string | null;
  resolve: (
    ctx: EngineContext,
    playerId: PlayerId,
    choicePayload: TPayload,
    response: TResponse,
  ) => void;
  /** Optional enumerator returning all legal responses for the active choice. */
  getLegalResponses?: (
    ctx: ReadOnlyContext,
    playerId: PlayerId,
    choicePayload: TPayload,
  ) => TResponse[];
}

/** Creates a typed state slice token. */
export function defineStateSlice<T>(
  id: string,
  createInitialState: (players: PlayerId[]) => T,
): StateSliceKey<T> {
  return { id, createInitialState };
}

/** Creates a typed entity component token. */
export function defineComponent<T>(id: string): ComponentKey<T> {
  return { id };
}

/** Creates a typed derived query token. */
export function defineQuery<TInput, TValue>(
  id: string,
): QueryKey<TInput, TValue> {
  return { id };
}

/** Creates a typed domain event token. */
export function defineEvent<TPayload>(id: string): EventKey<TPayload> {
  return { id };
}

/** Creates a typed visual event token with an optional viewer redactor. */
export function defineVisualEvent<TPayload>(
  id: string,
  redact?: VisualEventRedactor<TPayload>,
): VisualEventKey<TPayload> {
  return { id, redact };
}

/** Declares a zone template. */
export function defineZone(def: ZoneDef): ZoneDef {
  return def;
}

/** Declares a typed action definition. */
export function defineAction<TPayload>(
  type: string,
  def: Omit<ActionDef<TPayload>, "type">,
): ActionDef<TPayload> {
  return { type, ...def };
}

/** Declares a typed pending choice definition. */
export function defineChoice<TPayload, TResponse>(
  type: string,
  def: Omit<ChoiceDef<TPayload, TResponse>, "type">,
): ChoiceDef<TPayload, TResponse> {
  return { type, ...def };
}
