import type { InstanceId, PlayerId, ZoneId } from "./state";

/**
 * Structured, game-agnostic telemetry entries optionally recorded during
 * `engine.dispatch(state, playerId, rawAction, { trace: true })`.
 * All fields are pure JSON (`structuredClone`-safe).
 */
export type TraceEntry =
  | {
      kind: "action";
      turn: number;
      phase: string;
      playerId: PlayerId;
      actionType: string;
      payload: unknown;
    }
  | {
      kind: "choice";
      turn: number;
      phase: string;
      playerId: PlayerId;
      choiceType: string;
      choicePayload: unknown;
      response: unknown;
    }
  | {
      kind: "event";
      turn: number;
      phase: string;
      eventId: string;
      payload: unknown;
      cancelled: boolean;
      modified: boolean;
    }
  | {
      kind: "move";
      turn: number;
      phase: string;
      entityId: InstanceId;
      cardId: string;
      ownerId: PlayerId | null;
      controllerId: PlayerId | null;
      fromZoneId: ZoneId | null;
      fromZoneDefId: string | null;
      toZoneId: ZoneId;
      toZoneDefId: string | null;
      slotIndex?: number;
    }
  | {
      kind: "attach";
      turn: number;
      phase: string;
      entityId: InstanceId;
      cardId: string;
      ownerId: PlayerId | null;
      controllerId: PlayerId | null;
      parentId: InstanceId;
      parentCardId: string | null;
      role: string;
    }
  | {
      kind: "detach";
      turn: number;
      phase: string;
      entityId: InstanceId;
      cardId: string;
      ownerId: PlayerId | null;
      controllerId: PlayerId | null;
      fromParentId: InstanceId | null;
      fromRole: string | null;
      toZoneId: ZoneId;
      toZoneDefId: string | null;
    };

/**
 * Optional settings passed to `engine.dispatch`.
 */
export interface DispatchOptions {
  /** When true, returns a `trace` array of all actions, domain events, and zone/attachment moves. */
  trace?: boolean;
}
