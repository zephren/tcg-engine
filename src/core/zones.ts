import type {
  CreateEntityParams,
  MoveEntityOptions,
  ResolvedEntityZone,
} from "../types/context";
import type {
  CardEntity,
  EngineState,
  InstanceId,
  PlayerId,
  ReadableEngineState,
  ZoneId,
  ZoneState,
} from "../types/state";
import type { ZoneDef } from "../types/tokens";
import {
  allocateInstanceId,
  buildCardEntity,
  getRootEntity,
} from "./entities";

/**
 * Computes the canonical ZoneId for a per-player zone.
 */
export function getPlayerZoneId(
  playerId: PlayerId,
  definitionId: string,
): ZoneId {
  return `${playerId}:${definitionId}`;
}

/**
 * Computes the canonical ZoneId for a global/shared zone.
 */
export function getGlobalZoneId(definitionId: string): ZoneId {
  return `global:${definitionId}`;
}

/**
 * Materializes ZoneState objects for a ZoneDef across all players (or once for global).
 */
export function createZonesFromDef(
  def: ZoneDef,
  players: PlayerId[],
): ZoneState[] {
  const createOne = (id: ZoneId, ownerId: PlayerId | null): ZoneState => {
    const zone: ZoneState = {
      id,
      definitionId: def.id,
      ownerId,
      kind: def.kind,
      visibility: def.visibility,
      entityIds: [],
    };
    if (def.kind === "slotted") {
      const count = def.slotCount ?? 0;
      zone.slots = Array.from({ length: count }, () => []);
    }
    return zone;
  };

  if (def.scope === "global") {
    return [createOne(getGlobalZoneId(def.id), null)];
  }
  return players.map((playerId) =>
    createOne(getPlayerZoneId(playerId, def.id), playerId),
  );
}

/**
 * Returns the ZoneState for a player-scoped zone definition.
 */
export function getPlayerZone(
  state: ReadableEngineState,
  playerId: PlayerId,
  definitionId: string,
): ZoneState | undefined {
  return state.zones[getPlayerZoneId(playerId, definitionId)] as
    | ZoneState
    | undefined;
}

/**
 * Returns the ZoneState for a global zone definition.
 */
export function getGlobalZone(
  state: ReadableEngineState,
  definitionId: string,
): ZoneState | undefined {
  return state.zones[getGlobalZoneId(definitionId)] as ZoneState | undefined;
}

/**
 * Resolves the effective zone of any entity (root or attached) by walking
 * `parentId` up to the root entity.
 */
export function getEntityZone(
  state: ReadableEngineState,
  entityId: InstanceId,
): ResolvedEntityZone | null {
  const root = getRootEntity(state, entityId);
  if (!root || root.location.kind !== "zone") {
    return null;
  }
  const zone = state.zones[root.location.zoneId];
  if (!zone) {
    return null;
  }
  return {
    zoneId: zone.id,
    definitionId: zone.definitionId,
    ownerId: zone.ownerId,
    ...(root.location.slotIndex !== undefined
      ? { slotIndex: root.location.slotIndex }
      : {}),
  };
}

/**
 * Removes a root entity ID from its current zone container (`entityIds` or `slots`).
 */
function removeRootFromZone(state: EngineState, entity: CardEntity): void {
  if (entity.location.kind !== "zone") return;
  const zone = state.zones[entity.location.zoneId];
  if (!zone) return;

  if (zone.kind === "slotted") {
    const slotIndex = entity.location.slotIndex;
    if (slotIndex !== undefined && zone.slots && zone.slots[slotIndex]) {
      zone.slots[slotIndex] = zone.slots[slotIndex].filter(
        (id) => id !== entity.instanceId,
      );
    }
  } else {
    zone.entityIds = zone.entityIds.filter((id) => id !== entity.instanceId);
  }
}

/**
 * Inserts a root entity ID into `targetZone` and updates `entity.location`.
 * Enforces the root-only zone storage invariant.
 */
function insertRootIntoZone(
  state: EngineState,
  entity: CardEntity,
  targetZoneId: ZoneId,
  options?: MoveEntityOptions,
): void {
  const zone = state.zones[targetZoneId];
  if (!zone) {
    throw new Error(`Target zone "${targetZoneId}" does not exist`);
  }

  if (zone.kind === "slotted") {
    const slotIndex = options?.slotIndex;
    if (
      slotIndex === undefined ||
      !zone.slots ||
      slotIndex < 0 ||
      slotIndex >= zone.slots.length
    ) {
      throw new Error(
        `Invalid slotIndex "${String(slotIndex)}" for slotted zone "${targetZoneId}"`,
      );
    }
    const slot = zone.slots[slotIndex];
    insertAtPosition(slot, entity.instanceId, options?.position);
    entity.location = { kind: "zone", zoneId: targetZoneId, slotIndex };
  } else {
    if (zone.kind === "single" && zone.entityIds.length > 0) {
      throw new Error(
        `Single zone "${targetZoneId}" already contains entity "${zone.entityIds[0]}"`,
      );
    }

    insertAtPosition(zone.entityIds, entity.instanceId, options?.position);
    entity.location = { kind: "zone", zoneId: targetZoneId };
  }

  // Apply explicit controller update or optional sync to the destination zone's owner.
  if (options?.controllerId !== undefined) {
    entity.controllerId = options.controllerId;
  } else if (options?.syncControllerToZoneOwner) {
    entity.controllerId = zone.ownerId;
  }
}

function insertAtPosition(
  list: InstanceId[],
  id: InstanceId,
  position?: "top" | "bottom" | number,
): void {
  if (position === "top") {
    list.unshift(id);
  } else if (typeof position === "number") {
    const clamped = Math.max(0, Math.min(list.length, position));
    list.splice(clamped, 0, id);
  } else {
    // Default ("bottom" or undefined): append to end.
    list.push(id);
  }
}

/**
 * Creates a new root entity directly inside `params.zoneId`.
 */
export function createEntityInZone(
  state: EngineState,
  params: CreateEntityParams,
): CardEntity {
  const instanceId = allocateInstanceId(state);
  const entity = buildCardEntity({
    instanceId,
    cardId: params.cardId,
    ownerId: params.ownerId,
    controllerId: params.controllerId,
    zoneId: params.zoneId,
    slotIndex: params.slotIndex,
    meta: params.meta,
  });
  state.entities[instanceId] = entity;
  insertRootIntoZone(state, entity, params.zoneId, {
    slotIndex: params.slotIndex,
    position: params.position,
  });
  return entity;
}

/**
 * Moves an entity into `targetZoneId` as a root entity.
 * If the entity was previously in another zone, removes it from the old zone.
 * If the entity was previously attached to a parent, detaches it cleanly.
 * Any descendants attached to this entity automatically move with it without mutation.
 */
export function moveEntity(
  state: EngineState,
  entityId: InstanceId,
  targetZoneId: ZoneId,
  options?: MoveEntityOptions,
): void {
  const entity = state.entities[entityId];
  if (!entity) {
    throw new Error(`Cannot move entity "${entityId}": not found`);
  }
  removeRootFromZone(state, entity);
  insertRootIntoZone(state, entity, targetZoneId, options);
}

/**
 * Attaches `entityId` to `parentId` with the given `role`.
 * Removes `entityId` from any previous zone container (enforcing root-only zones)
 * and prevents self-attachment or cycles.
 */
export function attachEntity(
  state: EngineState,
  entityId: InstanceId,
  parentId: InstanceId,
  role: string,
): void {
  if (entityId === parentId) {
    throw new Error(`Cannot attach entity "${entityId}" to itself`);
  }
  const entity = state.entities[entityId];
  const parent = state.entities[parentId];
  if (!entity) {
    throw new Error(`Cannot attach entity "${entityId}": not found`);
  }
  if (!parent) {
    throw new Error(`Cannot attach to parent "${parentId}": not found`);
  }

  // Prevent cycles: ensure `entityId` is not an ancestor of `parentId`.
  let cursor: CardEntity | undefined = parent;
  while (cursor && cursor.location.kind === "attached") {
    if (cursor.location.parentId === entityId) {
      throw new Error(
        `Cannot attach "${entityId}" to "${parentId}": would create an attachment cycle`,
      );
    }
    cursor = state.entities[cursor.location.parentId];
  }

  removeRootFromZone(state, entity);
  entity.location = { kind: "attached", parentId, role };
}

/**
 * Detaches an attached entity and places it as a root entity in `targetZoneId`.
 */
export function detachEntity(
  state: EngineState,
  entityId: InstanceId,
  targetZoneId: ZoneId,
  options?: MoveEntityOptions,
): void {
  const entity = state.entities[entityId];
  if (!entity) {
    throw new Error(`Cannot detach entity "${entityId}": not found`);
  }
  if (entity.location.kind !== "attached") {
    throw new Error(`Entity "${entityId}" is not currently attached`);
  }
  insertRootIntoZone(state, entity, targetZoneId, options);
}
