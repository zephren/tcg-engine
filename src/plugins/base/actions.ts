import { z } from "zod";
import type { InstanceId } from "../../types/state";
import { defineAction } from "../../types/tokens";
import {
  BASE_STATE_SLICE,
  eliminatePlayer,
  isPlayerEliminated,
} from "./slices";

export interface SubmitMulliganPayload {
  replaceIds: InstanceId[];
}

const submitMulliganSchema = z.object({
  replaceIds: z.array(z.string().min(1)),
});

/**
 * Partial mulligan action:
 * 1. Set aside chosen cards from opening hand.
 * 2. Draw exact replacement count from deck before returning set-aside cards.
 * 3. Return set-aside cards to deck and shuffle once.
 * 4. Once all players have submitted, automatically transition to Turn 1's `start` phase.
 */
export const SUBMIT_MULLIGAN_ACTION = defineAction<SubmitMulliganPayload>(
  "submit_mulligan",
  {
    schema: submitMulliganSchema,
    validate: (ctx, playerId, payload) => {
      if (ctx.state.phase !== "mulligan") {
        return "Mulligan is only allowed during the mulligan phase";
      }
      if (isPlayerEliminated(ctx, playerId)) {
        return "Eliminated players cannot submit a mulligan";
      }
      const baseState = ctx.getSlice(BASE_STATE_SLICE);
      if (baseState.mulliganCompleted[playerId]) {
        return "You have already submitted your mulligan";
      }
      const hand = ctx.getPlayerZone(playerId, "hand");
      if (!hand) return "Player hand zone not found";

      const seen = new Set<InstanceId>();
      for (const id of payload.replaceIds) {
        if (seen.has(id)) {
          return `Duplicate card "${id}" in mulligan selection`;
        }
        seen.add(id);
        if (!hand.entityIds.includes(id)) {
          return `Card "${id}" is not in your hand`;
        }
      }
      return null;
    },
    execute: (ctx, playerId, payload) => {
      const baseState = ctx.getSlice(BASE_STATE_SLICE);
      const hand = ctx.getPlayerZone(playerId, "hand")!;
      const deck = ctx.getPlayerZone(playerId, "deck")!;

      const countToReplace = payload.replaceIds.length;
      if (countToReplace > 0) {
        // 1. Remove set-aside cards from hand without placing them into deck yet.
        const replaceSet = new Set(payload.replaceIds);
        hand.entityIds = hand.entityIds.filter((id) => !replaceSet.has(id));

        // 2. Draw exact replacements from top of deck before returning set-aside cards.
        const drawCount = Math.min(countToReplace, deck.entityIds.length);
        for (let i = 0; i < drawCount; i += 1) {
          const topId = deck.entityIds[0];
          ctx.moveEntity(topId, hand.id);
        }

        // 3. Return set-aside cards to deck and perform a single deterministic shuffle.
        for (const id of payload.replaceIds) {
          ctx.moveEntity(id, deck.id);
        }
        ctx.shuffle(deck.entityIds);
      }

      baseState.mulliganCompleted[playerId] = true;
      ctx.log(
        `${playerId} completed mulligan (replaced ${countToReplace} card(s)).`,
        playerId,
      );

      // Transition automatically to Turn 1 Start Phase once every active player has submitted.
      const allDone = ctx.state.turnOrder
        .filter((id) => !baseState.eliminatedPlayerIds.includes(id))
        .every((id) => baseState.mulliganCompleted[id]);
      if (allDone) {
        ctx.enqueueContinuation({
          kind: "phase_step",
          payload: { targetPhase: "start" },
        });
      }
    },
    getLegalActions: (ctx, playerId) => {
      if (ctx.state.phase !== "mulligan") return [];
      if (isPlayerEliminated(ctx, playerId)) return [];
      const baseState = ctx.getSlice(BASE_STATE_SLICE);
      if (baseState.mulliganCompleted[playerId]) return [];
      // Keep-all is always a legal baseline mulligan choice for bots/UI.
      return [{ replaceIds: [] }];
    },
  },
);

/**
 * Ends the active player's Action Phase and enters the End Phase.
 */
export const END_TURN_ACTION = defineAction<Record<string, never> | undefined>(
  "end_turn",
  {
    validate: (ctx, playerId) => {
      if (ctx.state.phase !== "action") {
        return "Can only end turn during the action phase";
      }
      if (ctx.activePlayerId !== playerId) {
        return "It is not your turn";
      }
      return null;
    },
    execute: (ctx, playerId) => {
      ctx.log(`${playerId} ended their turn.`, playerId);
      ctx.enqueueContinuation({
        kind: "phase_step",
        payload: { targetPhase: "end" },
      });
    },
    getLegalActions: (ctx, playerId) => {
      if (ctx.state.phase !== "action" || ctx.activePlayerId !== playerId) {
        return [];
      }
      return [{}];
    },
  },
);

/**
 * Concedes the match for `playerId`, eliminating them (and awarding victory when 1 active player remains).
 * Allowed at any point prior to `game_over` (including while a choice is pending).
 */
export const CONCEDE_ACTION = defineAction<Record<string, never> | undefined>(
  "concede",
  {
    validate: (ctx, playerId) => {
      if (ctx.state.winners !== null) {
        return "Match is already over";
      }
      if (isPlayerEliminated(ctx, playerId)) {
        return "Player has already been eliminated";
      }
      return null;
    },
    execute: (ctx, playerId) => {
      ctx.log(`${playerId} conceded the match.`, playerId);
      eliminatePlayer(ctx, playerId, "concede");
    },
  },
);
