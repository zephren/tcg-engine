import { describe, expect, it } from "bun:test";
import {
  attachEntity,
  createEngine,
  createEntityInZone,
  definePlugin,
  defineZone,
  detachEntity,
  getAttachedEntities,
  getAttachmentSubtree,
  getEntityZone,
  getPlayerZoneId,
  getRootEntity,
  moveEntity,
} from "../src";

const boardPlugin = definePlugin({
  id: "test-board",
  zones: [
    defineZone({
      id: "frontline",
      scope: "perPlayer",
      kind: "slotted",
      slotCount: 4,
      visibility: "public",
    }),
    defineZone({
      id: "backline",
      scope: "perPlayer",
      kind: "slotted",
      slotCount: 4,
      visibility: "public",
    }),
    defineZone({
      id: "graveyard",
      scope: "perPlayer",
      kind: "ordered",
      visibility: "public",
    }),
  ],
});

describe("zones and entities", () => {
  it("enforces root-only zone storage and supports multi-level attachments (Equipment -> Unit -> Structure)", () => {
    const engine = createEngine({ plugins: [boardPlugin] });
    const state = engine.createMatch({
      matchId: "m1",
      seed: 1,
      players: [
        { id: "p1", name: "P1", deck: [] },
        { id: "p2", name: "P2", deck: [] },
      ],
    });

    const frontlineId = getPlayerZoneId("p1", "frontline");
    const backlineId = getPlayerZoneId("p1", "backline");
    const graveyardId = getPlayerZoneId("p1", "graveyard");

    const structure = createEntityInZone(state, {
      cardId: "structure_wall",
      ownerId: "p1",
      zoneId: frontlineId,
      slotIndex: 1,
    });
    const unit = createEntityInZone(state, {
      cardId: "unit_footman",
      ownerId: "p1",
      zoneId: frontlineId,
      slotIndex: 2,
    });
    const equip = createEntityInZone(state, {
      cardId: "equip_buckler",
      ownerId: "p1",
      zoneId: backlineId,
      slotIndex: 0,
    });

    // Attach Equipment -> Unit -> Structure
    attachEntity(state, equip.instanceId, unit.instanceId, "equipment");
    attachEntity(state, unit.instanceId, structure.instanceId, "garrison");

    // Only the root Structure should remain in any zone container.
    expect(state.zones[frontlineId].slots![1]).toEqual([structure.instanceId]);
    expect(state.zones[frontlineId].slots![2]).toEqual([]);
    expect(state.zones[backlineId].slots![0]).toEqual([]);

    // Derived zone resolution walks parentId all the way up to Structure.
    expect(getEntityZone(state, equip.instanceId)).toEqual({
      zoneId: frontlineId,
      definitionId: "frontline",
      ownerId: "p1",
      slotIndex: 1,
    });
    expect(getRootEntity(state, equip.instanceId)?.instanceId).toBe(
      structure.instanceId,
    );

    // Direct attachments and full subtree traversal work cleanly.
    expect(
      getAttachedEntities(state, structure.instanceId, "garrison").map(
        (e) => e.instanceId,
      ),
    ).toEqual([unit.instanceId]);
    expect(
      getAttachmentSubtree(state, structure.instanceId).map((e) => e.instanceId),
    ).toEqual([unit.instanceId, equip.instanceId]);

    // Moving the root Structure moves the entire attachment subtree without updating descendants.
    moveEntity(state, structure.instanceId, backlineId, { slotIndex: 3 });
    expect(getEntityZone(state, equip.instanceId)).toEqual({
      zoneId: backlineId,
      definitionId: "backline",
      ownerId: "p1",
      slotIndex: 3,
    });

    // Detaching Equipment places it as a root entity in graveyard.
    detachEntity(state, equip.instanceId, graveyardId);
    expect(state.zones[graveyardId].entityIds).toEqual([equip.instanceId]);
    expect(getEntityZone(state, equip.instanceId)?.definitionId).toBe("graveyard");
    expect(
      getAttachmentSubtree(state, structure.instanceId).map((e) => e.instanceId),
    ).toEqual([unit.instanceId]);
  });

  it("prevents self-attachment and attachment cycles", () => {
    const engine = createEngine({ plugins: [boardPlugin] });
    const state = engine.createMatch({
      matchId: "m2",
      seed: 1,
      players: [{ id: "p1", name: "P1", deck: [] }],
    });

    const graveyardId = getPlayerZoneId("p1", "graveyard");
    const a = createEntityInZone(state, {
      cardId: "a",
      ownerId: "p1",
      zoneId: graveyardId,
    });
    const b = createEntityInZone(state, {
      cardId: "b",
      ownerId: "p1",
      zoneId: graveyardId,
    });

    expect(() =>
      attachEntity(state, a.instanceId, a.instanceId, "self"),
    ).toThrow();

    attachEntity(state, b.instanceId, a.instanceId, "child");
    expect(() =>
      attachEntity(state, a.instanceId, b.instanceId, "cycle"),
    ).toThrow(/cycle/i);
  });
});
