import type { EngineContext } from "../types/context";
import type { InstanceId, PlayerId, ZoneId } from "../types/state";

export interface DrawFromZoneOptions {
  /**
   * Optional discard/recycle zone ID. When the source zone runs empty mid-draw,
   * all entities in `reshuffleFromZoneId` are moved back into `sourceZoneId` and
   * deterministically shuffled via `ctx.shuffle` before drawing continues.
   */
  reshuffleFromZoneId?: ZoneId;
  /**
   * Explicit `controllerId` assigned to each drawn entity.
   * When provided, takes precedence over `syncControllerToZoneOwner`.
   */
  controllerId?: PlayerId | null;
  /**
   * When `true` (default), sets each drawn entity's `controllerId` to the target zone's
   * `ownerId` unless `controllerId` is explicitly specified.
   */
  syncControllerToZoneOwner?: boolean;
  /** Position in `targetZoneId` where drawn cards are inserted. Defaults to `"bottom"`. */
  position?: "top" | "bottom" | number;
  /** Target slot index when drawing into a `"slotted"` target zone. */
  slotIndex?: number;
  /** Optional callback invoked whenever cards are reshuffled from `reshuffleFromZoneId`. */
  onReshuffle?: (reshuffledIds: InstanceId[]) => void;
}

/**
 * Draws up to `count` cards from the top of `sourceZoneId` into `targetZoneId`.
 * Works with any ordered zone (shared decks, per-player decks, market decks, etc.)
 * and optionally recycles & shuffles `reshuffleFromZoneId` when the source runs empty.
 */
export function drawFromZone(
  ctx: EngineContext,
  sourceZoneId: ZoneId,
  targetZoneId: ZoneId,
  count: number = 1,
  options?: DrawFromZoneOptions,
): InstanceId[] {
  const sourceZone = ctx.getZone(sourceZoneId);
  if (!sourceZone) {
    throw new Error(`Cannot draw: source zone "${sourceZoneId}" does not exist`);
  }
  if (sourceZone.kind !== "ordered") {
    throw new Error(
      `Cannot draw: source zone "${sourceZoneId}" must have kind "ordered" (found "${sourceZone.kind}")`,
    );
  }
  const targetZone = ctx.getZone(targetZoneId);
  if (!targetZone) {
    throw new Error(`Cannot draw: target zone "${targetZoneId}" does not exist`);
  }

  const drawnIds: InstanceId[] = [];
  const shouldSyncController =
    options?.controllerId === undefined
      ? (options?.syncControllerToZoneOwner ?? true)
      : false;

  for (let i = 0; i < count; i += 1) {
    if (sourceZone.entityIds.length === 0 && options?.reshuffleFromZoneId) {
      const recycleZone = ctx.getZone(options.reshuffleFromZoneId);
      if (recycleZone && recycleZone.kind !== "ordered") {
        throw new Error(
          `Cannot reshuffle: zone "${options.reshuffleFromZoneId}" must have kind "ordered" (found "${recycleZone.kind}")`,
        );
      }
      if (recycleZone && recycleZone.entityIds.length > 0) {
        // Move recycled cards back into the source zone and reset their controller to the deck's owner.
        const recycledIds = [...recycleZone.entityIds];
        for (const id of recycledIds) {
          ctx.moveEntity(id, sourceZone.id, { syncControllerToZoneOwner: true });
        }
        ctx.shuffle(sourceZone.entityIds);
        options.onReshuffle?.(recycledIds);
      }
    }

    if (sourceZone.entityIds.length === 0) {
      break;
    }

    const topId = sourceZone.entityIds[0];
    ctx.moveEntity(topId, targetZone.id, {
      position: options?.position,
      ...(options?.slotIndex !== undefined
        ? { slotIndex: options.slotIndex }
        : {}),
      ...(options?.controllerId !== undefined
        ? { controllerId: options.controllerId }
        : { syncControllerToZoneOwner: shouldSyncController }),
    });
    drawnIds.push(topId);
  }

  return drawnIds;
}
