import type { EngineContext, ReadOnlyContext } from "../../types/context";
import type { InstanceId, PlayerId } from "../../types/state";
import {
  defineEvent,
  defineStateSlice,
  defineVisualEvent,
  defineZone,
} from "../../types/tokens";

export interface BasePluginConfig {
  /** Number of cards dealt to each player at match start. Defaults to 5. */
  openingHandSize?: number;
  /** Maximum cards allowed in hand at end of turn before forced discard. Defaults to 7. */
  maxHandSize?: number;
  /** Whether matches begin in the partial mulligan phase. Defaults to true. */
  enableMulligan?: boolean;
  /** Whether the first player skips their draw step on Turn 1. Defaults to true. */
  skipFirstPlayerTurn1Draw?: boolean;
  /** Whether attempting to draw from an empty deck immediately loses the match. Defaults to true. */
  deckOutLoses?: boolean;
}

export interface ResolvedBasePluginConfig {
  openingHandSize: number;
  maxHandSize: number;
  enableMulligan: boolean;
  skipFirstPlayerTurn1Draw: boolean;
  deckOutLoses: boolean;
}

export interface BasePluginState {
  config: ResolvedBasePluginConfig;
  mulliganCompleted: Record<PlayerId, boolean>;
  /** Players eliminated from the match (e.g. via concede or deck-out). */
  eliminatedPlayerIds: PlayerId[];
  /** Set when a player attempts to draw from an empty deck. */
  deckOutPlayerId: PlayerId | null;
}

export const BASE_STATE_SLICE = defineStateSlice<BasePluginState>(
  "base",
  (players) => ({
    config: {
      openingHandSize: 5,
      maxHandSize: 7,
      enableMulligan: true,
      skipFirstPlayerTurn1Draw: true,
      deckOutLoses: true,
    },
    mulliganCompleted: Object.fromEntries(players.map((p) => [p, false])),
    eliminatedPlayerIds: [],
    deckOutPlayerId: null,
  }),
);

// Standard per-player card game zones.
export const DECK_ZONE = defineZone({
  id: "deck",
  scope: "perPlayer",
  kind: "ordered",
  visibility: "hidden",
});

export const HAND_ZONE = defineZone({
  id: "hand",
  scope: "perPlayer",
  kind: "ordered",
  visibility: "owner",
});

export const GRAVEYARD_ZONE = defineZone({
  id: "graveyard",
  scope: "perPlayer",
  kind: "ordered",
  visibility: "public",
});

// Core lifecycle domain events.
export const TURN_START_EVENT = defineEvent<{
  playerId: PlayerId;
  turnNumber: number;
}>("base:turn_start");

export const TURN_END_EVENT = defineEvent<{
  playerId: PlayerId;
  turnNumber: number;
}>("base:turn_end");

export const CARD_DRAWN_EVENT = defineEvent<{
  playerId: PlayerId;
  entityId: InstanceId;
  cardId: string;
  reason?: string;
}>("base:card_drawn");

export const CARD_DISCARDED_EVENT = defineEvent<{
  playerId: PlayerId;
  entityId: InstanceId;
  cardId: string;
  reason?: string;
}>("base:card_discarded");

export const DECK_OUT_EVENT = defineEvent<{
  playerId: PlayerId;
  reason?: string;
}>("base:deck_out");

export const PLAYER_ELIMINATED_EVENT = defineEvent<{
  playerId: PlayerId;
  reason: string;
}>("base:player_eliminated");

// Client-facing visual events with automatic redaction for opponent draws.
export const CARD_DRAWN_VISUAL_EVENT = defineVisualEvent<{
  playerId: PlayerId;
  entityId: InstanceId;
  cardId: string;
  reason?: string;
}>("base:card_drawn", (payload, viewerId, _state, options) => {
  if (viewerId === payload.playerId || options?.revealAllHands) {
    return payload;
  }
  return {
    playerId: payload.playerId,
    ...(payload.reason ? { reason: payload.reason } : {}),
  };
});

export const CARD_DISCARDED_VISUAL_EVENT = defineVisualEvent<{
  playerId: PlayerId;
  entityId: InstanceId;
  cardId: string;
  reason?: string;
}>("base:card_discarded");

/**
 * Returns whether `playerId` has been eliminated from the match.
 */
export function isPlayerEliminated(
  ctx: ReadOnlyContext,
  playerId: PlayerId,
): boolean {
  const baseState = ctx.getSlice(BASE_STATE_SLICE);
  return baseState.eliminatedPlayerIds.includes(playerId);
}

/**
 * Eliminates `playerId` from the match.
 * If 1 active player remains, declares them the winner; if 0 remain, ends in a draw (`[]`).
 * Otherwise advances play if the eliminated player was blocking mulligan or currently active.
 */
export function eliminatePlayer(
  ctx: EngineContext,
  playerId: PlayerId,
  reason: string,
): void {
  const baseState = ctx.getSlice(BASE_STATE_SLICE);
  if (
    ctx.state.winners !== null ||
    baseState.eliminatedPlayerIds.includes(playerId)
  ) {
    return;
  }

  ctx.emit(PLAYER_ELIMINATED_EVENT, { playerId, reason }, (finalPayload) => {
    if (!baseState.eliminatedPlayerIds.includes(finalPayload.playerId)) {
      baseState.eliminatedPlayerIds.push(finalPayload.playerId);
    }

    // Clear any pending choice owned by the eliminated player so the match never deadlocks.
    if (ctx.state.pendingChoice?.playerId === finalPayload.playerId) {
      ctx.state.pendingChoice = null;
    }

    const remaining = ctx.state.turnOrder.filter(
      (id) => !baseState.eliminatedPlayerIds.includes(id),
    );

    if (remaining.length === 1) {
      ctx.setWinners([remaining[0]], finalPayload.reason);
      return;
    }
    if (remaining.length === 0) {
      ctx.setWinners([], finalPayload.reason);
      return;
    }

    // In 3+ player matches, keep mulligan/turn progression moving if the eliminated player was active.
    if (ctx.state.phase === "mulligan") {
      if (ctx.activePlayerId === finalPayload.playerId) {
        const nextIdx = ctx.state.turnOrder.indexOf(remaining[0]);
        if (nextIdx >= 0) {
          ctx.state.activePlayerIndex = nextIdx;
        }
      }
      if (remaining.every((id) => baseState.mulliganCompleted[id])) {
        ctx.enqueueContinuation({
          kind: "phase_step",
          payload: { targetPhase: "start" },
        });
      }
    } else if (ctx.activePlayerId === finalPayload.playerId) {
      ctx.enqueueContinuation({
        kind: "plugin_callback",
        pluginId: "base",
        handlerId: "pass_turn",
        payload: {},
      });
    }
  });
}

/**
 * Draws the top card from `playerId`'s deck into their hand.
 * Emits `CARD_DRAWN_EVENT` and `CARD_DRAWN_VISUAL_EVENT`.
 * If the deck is empty, emits `DECK_OUT_EVENT` and eliminates the player
 * when `deckOutLoses` is enabled.
 */
export function drawCard(
  ctx: EngineContext,
  playerId: PlayerId,
  reason?: string,
): InstanceId | null {
  const deck = ctx.getPlayerZone(playerId, "deck");
  const hand = ctx.getPlayerZone(playerId, "hand");
  if (!deck || !hand) {
    throw new Error(`Missing deck or hand zone for player "${playerId}"`);
  }

  if (deck.entityIds.length === 0) {
    const baseState = ctx.getSlice(BASE_STATE_SLICE);
    ctx.emit(DECK_OUT_EVENT, { playerId, reason }, (finalPayload) => {
      baseState.deckOutPlayerId = finalPayload.playerId;
      if (baseState.config.deckOutLoses) {
        ctx.log(
          `${finalPayload.playerId} attempted to draw from an empty deck and was eliminated by deck-out.`,
          finalPayload.playerId,
        );
        eliminatePlayer(ctx, finalPayload.playerId, "deck_out");
      }
    });
    return null;
  }

  const topId = deck.entityIds[0];
  const entity = ctx.getEntity(topId);
  if (!entity) return null;

  let drawnId: InstanceId | null = null;
  ctx.emit(
    CARD_DRAWN_EVENT,
    {
      playerId,
      entityId: topId,
      cardId: entity.cardId,
      reason,
    },
    (finalPayload) => {
      ctx.moveEntity(finalPayload.entityId, hand.id);
      drawnId = finalPayload.entityId;
      ctx.emitVisual(CARD_DRAWN_VISUAL_EVENT, finalPayload);
    },
  );

  return drawnId;
}

/**
 * Discards `entityId` from `playerId`'s hand to its owner's graveyard.
 */
export function discardCard(
  ctx: EngineContext,
  playerId: PlayerId,
  entityId: InstanceId,
  reason?: string,
): boolean {
  const entity = ctx.getEntity(entityId);
  if (!entity) return false;
  const graveyardOwnerId = entity.ownerId ?? playerId;
  const graveyard = ctx.getPlayerZone(graveyardOwnerId, "graveyard");
  if (!graveyard) {
    throw new Error(`Missing graveyard zone for player "${graveyardOwnerId}"`);
  }

  const result = ctx.emit(
    CARD_DISCARDED_EVENT,
    {
      playerId,
      entityId,
      cardId: entity.cardId,
      reason,
    },
    (finalPayload) => {
      ctx.moveEntity(finalPayload.entityId, graveyard.id);
      ctx.emitVisual(CARD_DISCARDED_VISUAL_EVENT, finalPayload);
    },
  );

  return !result.cancelled;
}

/**
 * Checks whether any copy of a `unique` card is already present in any of the
 * specified in-play zone definition IDs.
 */
export function isUniqueCardInPlay(
  ctx: ReadOnlyContext,
  cardId: string,
  playZoneDefinitionIds: string[],
): boolean {
  const spec = ctx.getCardSpec(cardId);
  if (!spec?.unique) return false;

  for (const entity of Object.values(ctx.state.entities)) {
    if (entity.cardId !== cardId) continue;
    const resolved = ctx.getEntityZone(entity.instanceId);
    if (resolved && playZoneDefinitionIds.includes(resolved.definitionId)) {
      return true;
    }
  }
  return false;
}
