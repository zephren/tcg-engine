import type { TraceEntry } from "./trace";

/**
 * Serializable core state types for the game-agnostic card engine.
 * All structures here must remain pure JSON (`structuredClone`-safe).
 */

export type PlayerId = string;
export type InstanceId = string;
export type ZoneId = string;

/**
 * Strict location invariant: an entity is EITHER a root entity inside a ZoneState
 * OR attached to a parent entity — never both.
 * Moving a root entity never requires recursively syncing descendants;
 * helpers (`getEntityZone`, `getRootEntity`, `getAttachmentSubtree`) walk `parentId`.
 */
export type EntityLocation =
  | { kind: "zone"; zoneId: ZoneId; slotIndex?: number }
  | { kind: "attached"; parentId: InstanceId; role: string };

export interface CardEntity {
  instanceId: InstanceId;
  cardId: string;
  /** Owning player, or `null` for neutral/shared cards (e.g., from a shared deck). */
  ownerId: PlayerId | null;
  /** Controlling player, or `null` while in a neutral/global zone (e.g., shared deck/discard). */
  controllerId: PlayerId | null;
  location: EntityLocation;
  /** Static collectible/visual metadata copied from deck list (e.g. holoShader, variant). */
  meta?: Record<string, unknown>;
  /** Plugin-namespaced mutable state on this entity (e.g. damage, hasActed, durationCounters). */
  components: Record<string, unknown>;
}

export type ZoneKind = "ordered" | "slotted" | "single";
export type ZoneVisibility = "public" | "owner" | "hidden";

export interface ZoneState {
  id: ZoneId;
  definitionId: string;
  /** null for shared/global zones (e.g. center, weather). */
  ownerId: PlayerId | null;
  kind: ZoneKind;
  visibility: ZoneVisibility;
  /** Root (unattached) entity IDs for "ordered" and "single" zones. */
  entityIds: InstanceId[];
  /** Root (unattached) entity IDs per slot for "slotted" zones (fixed length, 0..N per slot). */
  slots?: InstanceId[][];
}

export interface PendingChoice {
  id: string;
  type: string;
  playerId: PlayerId;
  payload: unknown;
}

export interface ContinuationStep {
  kind: "after_event" | "phase_step" | "plugin_callback";
  pluginId?: string;
  handlerId?: string;
  payload: unknown;
}

export interface VisualEvent {
  id: number;
  type: string;
  payload: unknown;
}

export interface MatchLogEntry {
  turn: number;
  playerId: PlayerId | null;
  message: string;
}

export interface PlayerInfo {
  id: PlayerId;
  name: string;
  meta?: Record<string, unknown>;
}

export interface EngineState {
  matchId: string;
  turnNumber: number;
  turnOrder: PlayerId[];
  activePlayerIndex: number;
  phase: string;
  /** `null` while in progress, `[]` on a draw, or one/more winning PlayerIds. */
  winners: PlayerId[] | null;
  winReason: string | null;
  rngState: number;
  /** When true (bot simulations), skips appending to `visualEvents` and `log`. */
  simulationMode?: boolean;
  players: Record<PlayerId, PlayerInfo>;
  zones: Record<ZoneId, ZoneState>;
  entities: Record<InstanceId, CardEntity>;
  plugins: Record<string, unknown>;
  pendingChoice: PendingChoice | null;
  continuationQueue: ContinuationStep[];
  nextVisualEventId: number;
  nextInstanceId: number;
  /** Bounded rolling window (default cap: 60) of UI animation events. */
  visualEvents: VisualEvent[];
  log: MatchLogEntry[];
}

/**
 * Redacted zone representation sent to clients.
 * Hidden zones omit `entityIds` / `slots` while preserving `count`.
 */
export interface ClientZoneState {
  id: ZoneId;
  definitionId: string;
  ownerId: PlayerId | null;
  kind: ZoneKind;
  visibility: ZoneVisibility;
  count: number;
  entityIds?: InstanceId[];
  slots?: InstanceId[][];
}

/**
 * Redacted client snapshot of EngineState with hidden information and
 * internal execution fields (`rngState`, `continuationQueue`, `simulationMode`) stripped.
 */
export interface ClientEngineState {
  matchId: string;
  turnNumber: number;
  turnOrder: PlayerId[];
  activePlayerIndex: number;
  phase: string;
  /** `null` while in progress, `[]` on a draw, or one/more winning PlayerIds. */
  winners: PlayerId[] | null;
  winReason: string | null;
  players: Record<PlayerId, PlayerInfo>;
  zones: Record<ZoneId, ClientZoneState>;
  entities: Record<InstanceId, CardEntity>;
  plugins: Record<string, unknown>;
  pendingChoice: PendingChoice | null;
  nextVisualEventId: number;
  nextInstanceId: number;
  visualEvents: VisualEvent[];
  log: MatchLogEntry[];
}

/** Shared read-only shape accepted by derived queries on both authoritative and client state. */
export type ReadableEngineState = EngineState | ClientEngineState;

/** Untrusted action shape received from HTTP/UI/bot callers. */
export interface RawAction {
  type: string;
  payload?: unknown;
}

/** Enumerated legal action returned by `engine.getLegalActions`. */
export interface LegalAction {
  type: string;
  payload: unknown;
}

/** Result returned by `engine.dispatch`. Caller state is never mutated. */
export type DispatchResult =
  | { ok: true; state: EngineState; trace?: TraceEntry[] }
  | { ok: false; state: EngineState; error: string };
