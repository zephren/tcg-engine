import { getOpponentId } from "../../helpers/players";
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
 * Draws the top card from `playerId`'s deck into their hand.
 * Emits `CARD_DRAWN_EVENT` and `CARD_DRAWN_VISUAL_EVENT`.
 * If the deck is empty, emits `DECK_OUT_EVENT` and triggers immediate deck-out loss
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
        const opponentId = getOpponentId(ctx.state, finalPayload.playerId);
        ctx.log(
          `${finalPayload.playerId} attempted to draw from an empty deck and lost by deck-out.`,
          finalPayload.playerId,
        );
        ctx.setWinner(opponentId, "deck_out");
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
  const graveyard = ctx.getPlayerZone(entity.ownerId, "graveyard");
  if (!graveyard) {
    throw new Error(`Missing graveyard zone for player "${entity.ownerId}"`);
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
