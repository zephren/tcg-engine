import { definePlugin, type EnginePlugin } from "../../types/plugin";
import {
  CONCEDE_ACTION,
  END_TURN_ACTION,
  SUBMIT_MULLIGAN_ACTION,
} from "./actions";
import { DISCARD_TO_HAND_LIMIT_CHOICE } from "./choices";
import {
  BASE_STATE_SLICE,
  CARD_DISCARDED_EVENT,
  CARD_DISCARDED_VISUAL_EVENT,
  CARD_DRAWN_EVENT,
  CARD_DRAWN_VISUAL_EVENT,
  DECK_OUT_EVENT,
  DECK_ZONE,
  GRAVEYARD_ZONE,
  HAND_ZONE,
  PLAYER_ELIMINATED_EVENT,
  TURN_END_EVENT,
  TURN_START_EVENT,
  discardCard,
  drawCard,
  eliminatePlayer,
  isPlayerEliminated,
  isUniqueCardInPlay,
  type BasePluginConfig,
  type BasePluginState,
  type ResolvedBasePluginConfig,
} from "./slices";

/**
 * Creates the generic `base` card-game plugin providing standard zones
 * (`deck`, `hand`, `graveyard`), turn/phase progression (`mulligan -> start -> action -> end -> game_over`),
 * partial mulligan, draw + deck-out, end-of-turn hand limit discard, and concede.
 */
export function createBasePlugin(config?: BasePluginConfig): EnginePlugin {
  const resolvedConfig: ResolvedBasePluginConfig = {
    openingHandSize: config?.openingHandSize ?? 5,
    maxHandSize: config?.maxHandSize ?? 7,
    enableMulligan: config?.enableMulligan ?? true,
    skipFirstPlayerTurn1Draw: config?.skipFirstPlayerTurn1Draw ?? true,
    deckOutLoses: config?.deckOutLoses ?? true,
  };

  return definePlugin({
    id: "base",
    zones: [DECK_ZONE, HAND_ZONE, GRAVEYARD_ZONE],
    slices: [BASE_STATE_SLICE],
    actions: [SUBMIT_MULLIGAN_ACTION, END_TURN_ACTION, CONCEDE_ACTION],
    choices: [DISCARD_TO_HAND_LIMIT_CHOICE],
    visualEventRedactors: {
      [CARD_DRAWN_VISUAL_EVENT.id]: CARD_DRAWN_VISUAL_EVENT.redact!,
    },
    phases: [
      { id: "mulligan" },
      {
        id: "start",
        onEnter: (ctx) => {
          const activePlayerId = ctx.activePlayerId;
          // 1. Emit TURN_START_EVENT so feature plugins (weather, mana, structures)
          //    run in priority order before the draw step.
          ctx.emit(TURN_START_EVENT, {
            playerId: activePlayerId,
            turnNumber: ctx.state.turnNumber,
          });
          // 2. Schedule the start-phase draw and transition to Action Phase after
          //    all start-of-turn triggers (and any paused choices) have resolved.
          ctx.enqueueContinuation({
            kind: "plugin_callback",
            pluginId: "base",
            handlerId: "start_phase_draw",
            payload: { playerId: activePlayerId },
          });
        },
      },
      { id: "action" },
      {
        id: "end",
        onEnter: (ctx) => {
          const activePlayerId = ctx.activePlayerId;
          // 1. Emit TURN_END_EVENT for end-of-turn triggers and Split Rule cleanup.
          ctx.emit(TURN_END_EVENT, {
            playerId: activePlayerId,
            turnNumber: ctx.state.turnNumber,
          });
          // 2. Enforce max hand size (pausing with `discard_to_hand_limit` if needed).
          ctx.enqueueContinuation({
            kind: "plugin_callback",
            pluginId: "base",
            handlerId: "end_phase_hand_limit",
            payload: { playerId: activePlayerId },
          });
          // 3. Pass turn to the next player and begin their Start Phase.
          ctx.enqueueContinuation({
            kind: "plugin_callback",
            pluginId: "base",
            handlerId: "pass_turn",
            payload: {},
          });
        },
      },
      { id: "game_over" },
    ],
    continuations: {
      start_phase_draw: (ctx) => {
        const baseState = ctx.getSlice(BASE_STATE_SLICE);
        const activePlayerId = ctx.activePlayerId;
        const shouldSkip =
          baseState.config.skipFirstPlayerTurn1Draw &&
          ctx.state.turnNumber === 1 &&
          ctx.state.activePlayerIndex === 0;

        if (!shouldSkip) {
          drawCard(ctx, activePlayerId, "turn_draw");
        }

        if (
          ctx.state.winners === null &&
          !baseState.eliminatedPlayerIds.includes(activePlayerId)
        ) {
          ctx.enqueueContinuation({
            kind: "phase_step",
            payload: { targetPhase: "action" },
          });
        }
      },
      end_phase_hand_limit: (ctx) => {
        const baseState = ctx.getSlice(BASE_STATE_SLICE);
        const activePlayerId = ctx.activePlayerId;
        const hand = ctx.getPlayerZone(activePlayerId, "hand");
        if (!hand) return;

        const excess = hand.entityIds.length - baseState.config.maxHandSize;
        if (excess > 0) {
          ctx.requestChoice("discard_to_hand_limit", activePlayerId, {
            count: excess,
          });
        }
      },
      pass_turn: (ctx) => {
        const baseState = ctx.getSlice(BASE_STATE_SLICE);
        const total = ctx.state.turnOrder.length;
        // Advance to the next non-eliminated player in turn order.
        for (let offset = 1; offset <= total; offset += 1) {
          const nextIndex = (ctx.state.activePlayerIndex + offset) % total;
          const candidateId = ctx.state.turnOrder[nextIndex];
          if (!baseState.eliminatedPlayerIds.includes(candidateId)) {
            ctx.state.activePlayerIndex = nextIndex;
            ctx.state.turnNumber += 1;
            ctx.enqueueContinuation({
              kind: "phase_step",
              payload: { targetPhase: "start" },
            });
            return;
          }
        }
      },
    },
    stateBasedActions: [
      {
        id: "base:deck_out_check",
        priority: -100,
        run: (ctx) => {
          const baseState = ctx.getSlice(BASE_STATE_SLICE);
          if (
            baseState.config.deckOutLoses &&
            baseState.deckOutPlayerId !== null &&
            ctx.state.winners === null &&
            !baseState.eliminatedPlayerIds.includes(baseState.deckOutPlayerId)
          ) {
            const deckOutPlayerId = baseState.deckOutPlayerId;
            baseState.deckOutPlayerId = null;
            eliminatePlayer(ctx, deckOutPlayerId, "deck_out");
            return true;
          }
          return false;
        },
      },
    ],
    onMatchStart: (ctx) => {
      const baseState = ctx.getSlice(BASE_STATE_SLICE);
      baseState.config = { ...resolvedConfig };

      // Deal opening hands from each player's shuffled deck.
      for (const playerId of ctx.state.turnOrder) {
        const deck = ctx.getPlayerZone(playerId, "deck");
        const hand = ctx.getPlayerZone(playerId, "hand");
        if (!deck || !hand) continue;
        const drawCount = Math.min(
          resolvedConfig.openingHandSize,
          deck.entityIds.length,
        );
        for (let i = 0; i < drawCount; i += 1) {
          ctx.moveEntity(deck.entityIds[0], hand.id);
        }
      }

      if (resolvedConfig.enableMulligan) {
        ctx.state.phase = "mulligan";
      } else {
        for (const playerId of ctx.state.turnOrder) {
          baseState.mulliganCompleted[playerId] = true;
        }
        ctx.enqueueContinuation({
          kind: "phase_step",
          payload: { targetPhase: "start" },
        });
      }
    },
  });
}

export {
  BASE_STATE_SLICE,
  CARD_DISCARDED_EVENT,
  CARD_DISCARDED_VISUAL_EVENT,
  CARD_DRAWN_EVENT,
  CARD_DRAWN_VISUAL_EVENT,
  CONCEDE_ACTION,
  DECK_OUT_EVENT,
  DECK_ZONE,
  DISCARD_TO_HAND_LIMIT_CHOICE,
  END_TURN_ACTION,
  GRAVEYARD_ZONE,
  HAND_ZONE,
  PLAYER_ELIMINATED_EVENT,
  SUBMIT_MULLIGAN_ACTION,
  TURN_END_EVENT,
  TURN_START_EVENT,
  discardCard,
  drawCard,
  eliminatePlayer,
  isPlayerEliminated,
  isUniqueCardInPlay,
  type BasePluginConfig,
  type BasePluginState,
  type ResolvedBasePluginConfig,
};
