import type {
  CardEntity,
  EngineState,
  InstanceId,
  PlayerId,
  ReadableEngineState,
} from "../types/state";
import type { ComponentKey } from "../types/tokens";

const MAX_ATTACHMENT_DEPTH = 32;

/**
 * Allocates a unique deterministic InstanceId using `state.nextInstanceId`.
 */
export function allocateInstanceId(state: EngineState): InstanceId {
  const id = `e_${state.nextInstanceId}`;
  state.nextInstanceId += 1;
  return id;
}

/**
 * Returns the CardEntity for `instanceId`, or undefined if not present.
 */
export function getEntity(
  state: ReadableEngineState,
  entityId: InstanceId,
): CardEntity | undefined {
  return state.entities[entityId];
}

/**
 * Reads a typed component value from an entity.
 */
export function getComponent<T>(
  state: ReadableEngineState,
  entityId: InstanceId,
  comp: ComponentKey<T>,
): T | undefined {
  const entity = state.entities[entityId];
  if (!entity) return undefined;
  return entity.components[comp.id] as T | undefined;
}

/**
 * Writes a typed component value onto an entity.
 */
export function setComponent<T>(
  state: EngineState,
  entityId: InstanceId,
  comp: ComponentKey<T>,
  value: T,
): void {
  const entity = state.entities[entityId];
  if (!entity) {
    throw new Error(`Cannot set component "${comp.id}": entity "${entityId}" not found`);
  }
  entity.components[comp.id] = value;
}

/**
 * Removes a typed component value from an entity.
 */
export function deleteComponent<T>(
  state: EngineState,
  entityId: InstanceId,
  comp: ComponentKey<T>,
): void {
  const entity = state.entities[entityId];
  if (!entity) return;
  delete entity.components[comp.id];
}

/**
 * Walks `parentId` links from any entity up to its unattached root entity.
 * Includes a cycle guard and depth limit to prevent infinite loops on corrupt state.
 */
export function getRootEntity(
  state: ReadableEngineState,
  entityId: InstanceId,
): CardEntity | undefined {
  let current = state.entities[entityId];
  if (!current) return undefined;

  const visited = new Set<InstanceId>([current.instanceId]);
  let depth = 0;

  while (current.location.kind === "attached") {
    depth += 1;
    if (depth > MAX_ATTACHMENT_DEPTH) {
      throw new Error(
        `Attachment chain exceeded max depth (${MAX_ATTACHMENT_DEPTH}) starting at "${entityId}"`,
      );
    }
    const parentId = current.location.parentId;
    if (visited.has(parentId)) {
      throw new Error(
        `Attachment cycle detected involving entity "${parentId}" (started at "${entityId}")`,
      );
    }
    visited.add(parentId);
    const parent = state.entities[parentId];
    if (!parent) return undefined;
    current = parent;
  }

  return current;
}

/**
 * Returns all entities directly attached to `parentId`, optionally filtered by `role`.
 */
export function getAttachedEntities(
  state: ReadableEngineState,
  parentId: InstanceId,
  role?: string,
): CardEntity[] {
  const result: CardEntity[] = [];
  for (const entity of Object.values(state.entities)) {
    if (
      entity.location.kind === "attached" &&
      entity.location.parentId === parentId &&
      (role === undefined || entity.location.role === role)
    ) {
      result.push(entity);
    }
  }
  return result;
}

/**
 * Returns all descendants attached under `rootId` (BFS order, excluding `rootId` itself).
 * Protected against cycles via a visited set.
 */
export function getAttachmentSubtree(
  state: ReadableEngineState,
  rootId: InstanceId,
): CardEntity[] {
  const descendants: CardEntity[] = [];
  const visited = new Set<InstanceId>([rootId]);
  const queue: InstanceId[] = [rootId];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const entity of Object.values(state.entities)) {
      if (
        entity.location.kind === "attached" &&
        entity.location.parentId === currentId &&
        !visited.has(entity.instanceId)
      ) {
        visited.add(entity.instanceId);
        descendants.push(entity);
        queue.push(entity.instanceId);
      }
    }
  }

  return descendants;
}

/**
 * Updates `controllerId` on an existing entity (use `null` for neutral/global control).
 */
export function setEntityController(
  state: EngineState,
  entityId: InstanceId,
  controllerId: PlayerId | null,
): void {
  const entity = state.entities[entityId];
  if (!entity) {
    throw new Error(
      `Cannot set controller: entity "${entityId}" not found`,
    );
  }
  entity.controllerId = controllerId;
}

/**
 * Creates a raw CardEntity record (without placing it into a zone yet).
 */
export function buildCardEntity(params: {
  instanceId: InstanceId;
  cardId: string;
  ownerId: PlayerId | null;
  controllerId?: PlayerId | null;
  zoneId: string;
  slotIndex?: number;
  meta?: Record<string, unknown>;
}): CardEntity {
  return {
    instanceId: params.instanceId,
    cardId: params.cardId,
    ownerId: params.ownerId,
    controllerId:
      params.controllerId !== undefined ? params.controllerId : params.ownerId,
    location:
      params.slotIndex !== undefined
        ? { kind: "zone", zoneId: params.zoneId, slotIndex: params.slotIndex }
        : { kind: "zone", zoneId: params.zoneId },
    ...(params.meta ? { meta: params.meta } : {}),
    components: {},
  };
}
