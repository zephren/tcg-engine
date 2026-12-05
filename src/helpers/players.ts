import type { PlayerId, ReadableEngineState } from "../types/state";

/**
 * Returns the PlayerId whose turn is currently active.
 */
export function getActivePlayerId(state: ReadableEngineState): PlayerId {
  return state.turnOrder[state.activePlayerIndex];
}

/**
 * Returns the next PlayerId in turn order (wrapping around after the last player).
 */
export function getNextPlayerId(
  state: ReadableEngineState,
  fromPlayerId?: PlayerId,
): PlayerId {
  const index =
    fromPlayerId === undefined
      ? state.activePlayerIndex
      : state.turnOrder.indexOf(fromPlayerId);
  const nextIndex = (index + 1) % state.turnOrder.length;
  return state.turnOrder[nextIndex];
}

/**
 * Returns all other PlayerIds in `turnOrder` excluding `playerId`.
 */
export function getOtherPlayerIds(
  state: ReadableEngineState,
  playerId: PlayerId,
): PlayerId[] {
  return state.turnOrder.filter((id) => id !== playerId);
}

/**
 * 2-player convenience helper returning the other player in `turnOrder`.
 * Throws if `turnOrder` does not have at least 2 players or `playerId` is not found.
 */
export function getOpponentId(
  state: ReadableEngineState,
  playerId: PlayerId,
): PlayerId {
  const opponent = state.turnOrder.find((id) => id !== playerId);
  if (!opponent) {
    throw new Error(`No opponent found for player "${playerId}"`);
  }
  return opponent;
}
