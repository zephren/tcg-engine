import type {
  CardEntity,
  ClientEngineState,
  ClientZoneState,
  EngineState,
  InstanceId,
  PlayerId,
  ZoneState,
} from "../types/state";
import type { VisualEventRedactor } from "../types/tokens";
import { getAttachmentSubtree } from "./entities";
import { nextMulberry32, normalizeSeed } from "./rng";

/** Placeholder cardId used in `cloneForSimulation` for hidden-zone cards (e.g. decks). */
export const UNKNOWN_CARD_ID = "__unknown_card__";

export interface RedactOptions {
  /** When true (e.g. bot-vs-bot spectator mode), reveals all `owner` zones to the viewer. */
  revealAllHands?: boolean;
}

function isZoneVisibleToViewer(
  zone: ZoneState,
  viewerId: PlayerId | null,
  options?: RedactOptions,
): boolean {
  if (zone.visibility === "public") return true;
  if (zone.visibility === "hidden") return false;
  // "owner" visibility
  if (options?.revealAllHands) return true;
  return viewerId !== null && zone.ownerId === viewerId;
}

function getZoneEntityCount(zone: ZoneState): number {
  if (zone.kind === "slotted" && zone.slots) {
    return zone.slots.reduce((sum, slot) => sum + slot.length, 0);
  }
  return zone.entityIds.length;
}

function getZoneRootEntityIds(zone: ZoneState): InstanceId[] {
  if (zone.kind === "slotted" && zone.slots) {
    return zone.slots.flat();
  }
  return zone.entityIds;
}

/**
 * Produces a redacted `ClientEngineState` for `viewerId`:
 * - Omits `entityIds`/`slots` from hidden zones (preserving `count`).
 * - Omits hidden root entities AND their entire attachment subtrees from `entities`.
 * - Runs registered `visualEventRedactors` on `visualEvents`.
 * - Strips internal `rngState`, `continuationQueue`, and `simulationMode`.
 */
export function redactState(
  state: EngineState,
  viewerId: PlayerId | null,
  redactors: Map<string, VisualEventRedactor<any>>,
  options?: RedactOptions,
): ClientEngineState {
  const clientZones: Record<string, ClientZoneState> = {};
  const visibleEntityIds = new Set<InstanceId>();

  for (const [zoneId, zone] of Object.entries(state.zones)) {
    const visible = isZoneVisibleToViewer(zone, viewerId, options);
    const count = getZoneEntityCount(zone);

    if (visible) {
      const rootIds = getZoneRootEntityIds(zone);
      for (const rootId of rootIds) {
        visibleEntityIds.add(rootId);
        for (const descendant of getAttachmentSubtree(state, rootId)) {
          visibleEntityIds.add(descendant.instanceId);
        }
      }

      clientZones[zoneId] = {
        id: zone.id,
        definitionId: zone.definitionId,
        ownerId: zone.ownerId,
        kind: zone.kind,
        visibility: zone.visibility,
        count,
        entityIds: [...zone.entityIds],
        ...(zone.slots ? { slots: zone.slots.map((s) => [...s]) } : {}),
      };
    } else {
      clientZones[zoneId] = {
        id: zone.id,
        definitionId: zone.definitionId,
        ownerId: zone.ownerId,
        kind: zone.kind,
        visibility: zone.visibility,
        count,
      };
    }
  }

  const clientEntities: Record<InstanceId, CardEntity> = {};
  for (const id of visibleEntityIds) {
    const entity = state.entities[id];
    if (entity) {
      clientEntities[id] = structuredClone(entity);
    }
  }

  const clientVisualEvents = state.visualEvents.map((event) => {
    const redactor = redactors.get(event.type);
    const payload = redactor
      ? redactor(structuredClone(event.payload), viewerId, state, options)
      : structuredClone(event.payload);
    return {
      id: event.id,
      type: event.type,
      payload,
    };
  });

  return {
    matchId: state.matchId,
    turnNumber: state.turnNumber,
    turnOrder: [...state.turnOrder],
    activePlayerIndex: state.activePlayerIndex,
    phase: state.phase,
    winners: state.winners ? [...state.winners] : null,
    winReason: state.winReason,
    players: structuredClone(state.players),
    zones: clientZones,
    entities: clientEntities,
    plugins: structuredClone(state.plugins),
    pendingChoice: structuredClone(state.pendingChoice),
    nextVisualEventId: state.nextVisualEventId,
    nextInstanceId: state.nextInstanceId,
    visualEvents: clientVisualEvents,
    log: structuredClone(state.log),
  };
}

/**
 * Creates a leak-free simulation clone of `state` for bot lookahead / beam search:
 * - Uses a fresh deterministic PRNG seed so simulations cannot predict real deck order.
 * - Clears `visualEvents` and `log` and sets `simulationMode = true` to avoid history overhead.
 * - Wipes opponent `owner` zones (e.g. opponent hand) and their attachment subtrees.
 * - Replaces entities in `hidden` zones (e.g. both decks) with count-preserving
 *   `__unknown_card__` placeholders so simulated draws do not leak hidden cards and
 *   do not falsely trigger deck-out loss.
 */
export function cloneForSimulation(
  state: EngineState,
  actingPlayerId: PlayerId,
  seed?: number,
): EngineState {
  const clone = structuredClone(state);

  clone.rngState =
    seed !== undefined
      ? normalizeSeed(seed)
      : nextMulberry32(normalizeSeed(state.rngState ^ 0x9e3779b9)).nextState;
  clone.simulationMode = true;
  clone.visualEvents = [];
  clone.log = [];

  for (const zone of Object.values(clone.zones)) {
    if (zone.visibility === "owner" && zone.ownerId !== actingPlayerId) {
      // Wipe opponent private zones completely.
      const rootIds = getZoneRootEntityIds(zone);
      for (const rootId of rootIds) {
        for (const descendant of getAttachmentSubtree(clone, rootId)) {
          delete clone.entities[descendant.instanceId];
        }
        delete clone.entities[rootId];
      }
      zone.entityIds = [];
      if (zone.slots) {
        zone.slots = zone.slots.map(() => []);
      }
    } else if (zone.visibility === "hidden") {
      // Preserve count & instanceIds, but scrub card identity and metadata.
      const rootIds = getZoneRootEntityIds(zone);
      for (const rootId of rootIds) {
        for (const descendant of getAttachmentSubtree(clone, rootId)) {
          delete clone.entities[descendant.instanceId];
        }
        const entity = clone.entities[rootId];
        if (entity) {
          entity.cardId = UNKNOWN_CARD_ID;
          // Normalize placeholder ownership/control to the zone's owner (`null` for global hidden zones)
          // so hidden-zone placeholders cannot leak prior owner/controller identity.
          entity.ownerId = zone.ownerId;
          entity.controllerId = zone.ownerId;
          delete entity.meta;
          entity.components = {};
        }
      }
    }
  }

  return clone;
}
