import type { EngineContext, ReadOnlyContext } from "./context";
import type { CardEntity, PlayerId } from "./state";
import type {
  ActionDef,
  ChoiceDef,
  EventKey,
  QueryKey,
  StateSliceKey,
  VisualEventRedactor,
  ZoneDef,
} from "./tokens";

export type HookTiming = "before" | "after";

/**
 * Return value for `before` hooks:
 * - `void` / `undefined`: keep payload unchanged and continue
 * - `{ cancel: true }`: cancel the event so `applyFn` and `after` hooks do not run
 * - `{ payload }`: replace the event payload for subsequent hooks and `applyFn`
 */
export type BeforeHookResult<TPayload> =
  | void
  | { cancel: true }
  | { payload: TPayload };

export interface HookDef<TPayload = any> {
  event: EventKey<TPayload>;
  timing: HookTiming;
  /** Lower priority runs earlier. Defaults to 0. */
  priority?: number;
  when?: (ctx: ReadOnlyContext, payload: TPayload) => boolean;
  run: (
    ctx: EngineContext,
    payload: TPayload,
  ) => BeforeHookResult<TPayload> | void;
}

export interface QueryModifierDef<TInput = any, TValue = any> {
  query: QueryKey<TInput, TValue>;
  /** Lower priority runs earlier (e.g. base -> equipment -> aura -> weather -> clamp). Defaults to 0. */
  priority?: number;
  when?: (ctx: ReadOnlyContext, input: TInput, value: TValue) => boolean;
  apply: (ctx: ReadOnlyContext, input: TInput, value: TValue) => TValue;
}

export interface SbaDef {
  id: string;
  /** Lower priority runs earlier. Defaults to 0. */
  priority?: number;
  /**
   * Checks and applies a state-based action.
   * Return `true` if state was mutated so the SBA loop will run another pass.
   */
  run: (ctx: EngineContext) => boolean;
}

export interface PhaseDef {
  id: string;
  onEnter?: (ctx: EngineContext) => void;
  onExit?: (ctx: EngineContext) => void;
}

export type ContinuationHandler = (ctx: EngineContext, payload: unknown) => void;

/**
 * Card-scoped event hook evaluated only while an entity with that `cardId`
 * resolves (via `getEntityZone`) to one of `activeInZones`.
 * By default, only root entities (`location.kind === "zone"`) match; attached
 * entities only match when their `location.role` is listed in `activeAttachmentRoles`.
 */
export interface CardHookBehavior<TPayload = any> {
  kind: "hook";
  event: EventKey<TPayload>;
  timing: HookTiming;
  /** Zone `definitionId`s in which this card's behavior is active. */
  activeInZones: string[];
  /**
   * Optional attachment roles (`location.kind === "attached"`) in which this
   * behavior is also active (e.g. `["equipment"]`, `["garrison", "occupant"]`).
   * Omit to match root entities only (automatically excluding `stacked_under`, etc.).
   */
  activeAttachmentRoles?: string[];
  priority?: number;
  when?: (
    ctx: ReadOnlyContext,
    self: CardEntity,
    payload: TPayload,
  ) => boolean;
  run: (
    ctx: EngineContext,
    self: CardEntity,
    payload: TPayload,
  ) => BeforeHookResult<TPayload> | void;
}

/**
 * Card-scoped query modifier evaluated only while an entity with that `cardId`
 * resolves (via `getEntityZone`) to one of `activeInZones`.
 * By default, only root entities (`location.kind === "zone"`) match; attached
 * entities only match when their `location.role` is listed in `activeAttachmentRoles`.
 */
export interface CardQueryBehavior<TInput = any, TValue = any> {
  kind: "query";
  query: QueryKey<TInput, TValue>;
  /** Zone `definitionId`s in which this card's modifier is active. */
  activeInZones: string[];
  /**
   * Optional attachment roles (`location.kind === "attached"`) in which this
   * modifier is also active (e.g. `["equipment"]`, `["garrison", "occupant"]`).
   * Omit to match root entities only (automatically excluding `stacked_under`, etc.).
   */
  activeAttachmentRoles?: string[];
  priority?: number;
  when?: (
    ctx: ReadOnlyContext,
    self: CardEntity,
    input: TInput,
    value: TValue,
  ) => boolean;
  apply: (
    ctx: ReadOnlyContext,
    self: CardEntity,
    input: TInput,
    value: TValue,
  ) => TValue;
}

export type CardBehavior = CardHookBehavior<any> | CardQueryBehavior<any, any>;

/**
 * Minimal card metadata required by the core engine.
 * Games can pass their full CardDefinition objects directly as CardSpec.
 */
export interface CardSpec {
  id: string;
  name?: string;
  unique?: boolean;
  behaviors?: CardBehavior[];
  [key: string]: unknown;
}

/** Deck entry provided when creating a match. */
export interface DeckCardInput {
  cardId: string;
  meta?: Record<string, unknown>;
}

/** Player setup input provided when creating a match. */
export interface MatchPlayerInput {
  id: PlayerId;
  name: string;
  /** Optional per-player starting deck; omit for games using only shared decks. */
  deck?: Array<string | DeckCardInput>;
  meta?: Record<string, unknown>;
}

/** Match creation options passed to `engine.createMatch(...)`. */
export interface MatchSetupOptions {
  matchId: string;
  players: MatchPlayerInput[];
  /**
   * Optional map of global zone `definitionId` -> card list to populate during `createMatch`.
   * Example: `{ shared_deck: [...] }` or `{ market_deck: [...], event_deck: [...] }`.
   * Cards populated here are created with `ownerId: null` and `controllerId: null`.
   */
  sharedDecks?: Record<string, Array<string | DeckCardInput>>;
  /**
   * Whether to deterministically shuffle populated shared decks during `createMatch`.
   * Pass a boolean for all shared decks, or a map of `definitionId -> boolean` for per-deck control.
   * Defaults to `true`.
   */
  shuffleSharedDecks?: boolean | Record<string, boolean>;
  seed?: number;
  /** Optional extra game-specific setup options readable by plugins in `onMatchStart`. */
  options?: Record<string, unknown>;
}

/**
 * Plugin definition bundling zones, state slices, phases, actions, choices,
 * event hooks, query modifiers, state-based actions, and visual event redactors.
 */
export interface EnginePlugin {
  id: string;
  zones?: ZoneDef[];
  slices?: StateSliceKey<any>[];
  phases?: PhaseDef[];
  actions?: ActionDef<any>[];
  choices?: ChoiceDef<any, any>[];
  hooks?: HookDef<any>[];
  queries?: QueryModifierDef<any, any>[];
  stateBasedActions?: SbaDef[];
  visualEventRedactors?: Record<string, VisualEventRedactor<any>>;
  continuations?: Record<string, ContinuationHandler>;
  onMatchStart?: (ctx: EngineContext, setup: MatchSetupOptions) => void;
}

/** Declares an engine plugin. */
export function definePlugin(def: EnginePlugin): EnginePlugin {
  return def;
}
