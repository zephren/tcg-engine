import { z } from "zod";
import type { InstanceId } from "../../types/state";
import { defineChoice } from "../../types/tokens";
import { discardCard } from "./slices";

export interface DiscardToHandLimitPayload {
  count: number;
}

export interface DiscardToHandLimitResponse {
  entityIds: InstanceId[];
}

const discardResponseSchema = z.object({
  entityIds: z.array(z.string().min(1)),
});

/**
 * Generates up to `limit` combinations of size `k` from `items` so bot enumeration
 * remains bounded even if a player has many cards over the hand limit.
 */
function generateCombinations(
  items: InstanceId[],
  k: number,
  limit: number = 64,
): InstanceId[][] {
  const results: InstanceId[][] = [];
  const current: InstanceId[] = [];

  function backtrack(start: number): void {
    if (results.length >= limit) return;
    if (current.length === k) {
      results.push([...current]);
      return;
    }
    for (let i = start; i <= items.length - (k - current.length); i += 1) {
      current.push(items[i]);
      backtrack(i + 1);
      current.pop();
      if (results.length >= limit) return;
    }
  }

  backtrack(0);
  return results;
}

/**
 * Mandatory end-of-turn choice requiring the active player to discard down
 * to `maxHandSize`.
 */
export const DISCARD_TO_HAND_LIMIT_CHOICE = defineChoice<
  DiscardToHandLimitPayload,
  DiscardToHandLimitResponse
>("discard_to_hand_limit", {
  schema: discardResponseSchema,
  validate: (ctx, playerId, choicePayload, response) => {
    const hand = ctx.getPlayerZone(playerId, "hand");
    if (!hand) return "Player hand zone not found";

    if (response.entityIds.length !== choicePayload.count) {
      return `Must discard exactly ${choicePayload.count} card(s)`;
    }

    const seen = new Set<InstanceId>();
    for (const id of response.entityIds) {
      if (seen.has(id)) {
        return `Duplicate card "${id}" in discard selection`;
      }
      seen.add(id);
      if (!hand.entityIds.includes(id)) {
        return `Card "${id}" is not in your hand`;
      }
    }

    return null;
  },
  resolve: (ctx, playerId, _choicePayload, response) => {
    for (const entityId of response.entityIds) {
      discardCard(ctx, playerId, entityId, "hand_limit");
    }
  },
  getLegalResponses: (ctx, playerId, choicePayload) => {
    const hand = ctx.getPlayerZone(playerId, "hand");
    if (!hand || choicePayload.count <= 0) return [];
    return generateCombinations(hand.entityIds, choicePayload.count).map(
      (entityIds) => ({ entityIds }),
    );
  },
});
