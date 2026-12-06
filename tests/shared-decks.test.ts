import { describe, expect, test } from "bun:test";
import {
  UNKNOWN_CARD_ID,
  createBasePlugin,
  createEngine,
  defineAction,
  definePlugin,
  defineZone,
  drawFromZone,
  getGlobalZoneId,
  getPlayerZoneId,
} from "../src";

const SHARED_DECK_ZONE = defineZone({
  id: "shared_deck",
  scope: "global",
  kind: "ordered",
  visibility: "hidden",
});

const SHARED_DISCARD_ZONE = defineZone({
  id: "shared_discard",
  scope: "global",
  kind: "ordered",
  visibility: "public",
});

const HAND_ZONE = defineZone({
  id: "hand",
  scope: "perPlayer",
  kind: "ordered",
  visibility: "owner",
});

const TABLE_ZONE = defineZone({
  id: "table",
  scope: "perPlayer",
  kind: "ordered",
  visibility: "public",
});

const DRAW_SHARED_ACTION = defineAction<{ count?: number }>("draw_shared", {
  validate: () => null,
  execute: (ctx, playerId, payload) => {
    const deck = ctx.getGlobalZone("shared_deck")!;
    const discard = ctx.getGlobalZone("shared_discard")!;
    const hand = ctx.getPlayerZone(playerId, "hand")!;
    drawFromZone(ctx, deck.id, hand.id, payload?.count ?? 1, {
      reshuffleFromZoneId: discard.id,
    });
  },
});

const PLAY_TO_TABLE_ACTION = defineAction<{ entityId: string }>(
  "play_to_table",
  {
    validate: () => null,
    execute: (ctx, playerId, payload) => {
      const table = ctx.getPlayerZone(playerId, "table")!;
      ctx.moveEntity(payload.entityId, table.id, {
        syncControllerToZoneOwner: true,
      });
    },
  },
);

const STEAL_CARD_ACTION = defineAction<{ entityId: string }>("steal_card", {
  validate: () => null,
  execute: (ctx, playerId, payload) => {
    const table = ctx.getPlayerZone(playerId, "table")!;
    ctx.moveEntity(payload.entityId, table.id, { controllerId: playerId });
  },
});

const DISCARD_TO_SHARED_ACTION = defineAction<{ entityId: string }>(
  "discard_to_shared",
  {
    validate: () => null,
    execute: (ctx, _playerId, payload) => {
      const discard = ctx.getGlobalZone("shared_discard")!;
      ctx.moveEntity(payload.entityId, discard.id, {
        syncControllerToZoneOwner: true,
      });
    },
  },
);

const SET_CONTROLLER_ACTION = defineAction<{
  entityId: string;
  controllerId: string | null;
}>("set_controller", {
  validate: () => null,
  execute: (ctx, _playerId, payload) => {
    ctx.setEntityController(payload.entityId, payload.controllerId);
  },
});

function createSharedDeckTestEngine() {
  const plugin = definePlugin({
    id: "shared_test",
    zones: [SHARED_DECK_ZONE, SHARED_DISCARD_ZONE, HAND_ZONE, TABLE_ZONE],
    phases: [{ id: "main" }],
    actions: [
      DRAW_SHARED_ACTION,
      PLAY_TO_TABLE_ACTION,
      STEAL_CARD_ACTION,
      DISCARD_TO_SHARED_ACTION,
      SET_CONTROLLER_ACTION,
    ],
  });

  return createEngine({
    plugins: [plugin],
    initialPhase: "main",
  });
}

describe("shared and non-player-owned decks", () => {
  test("creates a shared-deck-only match with neutral ownership/control and deterministic shuffling", () => {
    const engine = createSharedDeckTestEngine();
    const cards = ["c1", "c2", "c3", "c4", "c5", "c6"];

    const stateA = engine.createMatch({
      matchId: "m-shared-1",
      seed: 12345,
      players: [
        { id: "p1", name: "Alice" },
        { id: "p2", name: "Bob" },
      ],
      sharedDecks: {
        shared_deck: cards,
      },
    });

    const stateB = engine.createMatch({
      matchId: "m-shared-2",
      seed: 12345,
      players: [
        { id: "p1", name: "Alice" },
        { id: "p2", name: "Bob" },
      ],
      sharedDecks: {
        shared_deck: cards,
      },
    });

    const deckZoneId = getGlobalZoneId("shared_deck");
    const deckA = stateA.zones[deckZoneId];
    const deckB = stateB.zones[deckZoneId];

    expect(deckA.entityIds).toHaveLength(6);
    expect(deckA.entityIds.map((id) => stateA.entities[id].cardId)).toEqual(
      deckB.entityIds.map((id) => stateB.entities[id].cardId),
    );

    for (const id of deckA.entityIds) {
      expect(stateA.entities[id].ownerId).toBeNull();
      expect(stateA.entities[id].controllerId).toBeNull();
    }
  });

  test("supports multiple shared decks with per-deck shuffleSharedDecks configuration", () => {
    const marketDeck = defineZone({
      id: "market_deck",
      scope: "global",
      kind: "ordered",
      visibility: "hidden",
    });
    const scenarioDeck = defineZone({
      id: "scenario_deck",
      scope: "global",
      kind: "ordered",
      visibility: "hidden",
    });

    const engine = createEngine({
      plugins: [
        definePlugin({
          id: "multi_shared",
          zones: [marketDeck, scenarioDeck],
          phases: [{ id: "main" }],
        }),
      ],
      initialPhase: "main",
    });

    const state = engine.createMatch({
      matchId: "m-multi",
      seed: 99,
      players: [
        { id: "p1", name: "Alice" },
        { id: "p2", name: "Bob" },
      ],
      sharedDecks: {
        market_deck: ["m1", "m2", "m3", "m4", "m5", "m6"],
        scenario_deck: ["s1", "s2", "s3", "s4"],
      },
      shuffleSharedDecks: {
        market_deck: true,
        scenario_deck: false,
      },
    });

    const marketIds = state.zones[getGlobalZoneId("market_deck")].entityIds;
    const scenarioIds = state.zones[getGlobalZoneId("scenario_deck")].entityIds;

    expect(marketIds).toHaveLength(6);
    expect(scenarioIds.map((id) => state.entities[id].cardId)).toEqual([
      "s1",
      "s2",
      "s3",
      "s4",
    ]);
  });

  test("throws a clear error if sharedDecks references an unknown or non-global zone", () => {
    const engine = createSharedDeckTestEngine();

    expect(() =>
      engine.createMatch({
        matchId: "m-bad-1",
        players: [{ id: "p1", name: "Alice" }],
        sharedDecks: { missing_deck: ["c1"] },
      }),
    ).toThrow(/unknown global zone "missing_deck"/);

    // "hand" is perPlayer, not global.
    expect(() =>
      engine.createMatch({
        matchId: "m-bad-2",
        players: [{ id: "p1", name: "Alice" }],
        sharedDecks: { hand: ["c1"] },
      }),
    ).toThrow(/unknown global zone "hand"/);

    // Non-ordered global zones (e.g. "slotted" or "single") are rejected explicitly.
    const slottedEngine = createEngine({
      plugins: [
        definePlugin({
          id: "slotted_shared",
          zones: [
            defineZone({
              id: "market_row",
              scope: "global",
              kind: "slotted",
              slotCount: 3,
              visibility: "public",
            }),
          ],
          phases: [{ id: "main" }],
        }),
      ],
      initialPhase: "main",
    });

    expect(() =>
      slottedEngine.createMatch({
        matchId: "m-bad-3",
        players: [{ id: "p1", name: "Alice" }],
        sharedDecks: { market_row: ["c1"] },
      }),
    ).toThrow(/must have kind "ordered"/);
  });

  test("drawFromZone supports drawing into a slotted target zone via slotIndex", () => {
    const marketRow = defineZone({
      id: "market_row",
      scope: "global",
      kind: "slotted",
      slotCount: 3,
      visibility: "public",
    });

    const refillSlotAction = defineAction<{ slotIndex: number }>(
      "refill_slot",
      {
        validate: () => null,
        execute: (ctx, _playerId, payload) => {
          const deck = ctx.getGlobalZone("shared_deck")!;
          const row = ctx.getGlobalZone("market_row")!;
          drawFromZone(ctx, deck.id, row.id, 1, {
            slotIndex: payload.slotIndex,
          });
        },
      },
    );

    const engine = createEngine({
      plugins: [
        definePlugin({
          id: "market_test",
          zones: [SHARED_DECK_ZONE, marketRow],
          phases: [{ id: "main" }],
          actions: [refillSlotAction],
        }),
      ],
      initialPhase: "main",
    });

    let state = engine.createMatch({
      matchId: "m-market",
      seed: 1,
      players: [{ id: "p1", name: "Alice" }],
      sharedDecks: { shared_deck: ["m1", "m2"] },
      shuffleSharedDecks: false,
    });

    const res = engine.dispatch(state, "p1", {
      type: "refill_slot",
      payload: { slotIndex: 1 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    state = res.state;

    const row = state.zones[getGlobalZoneId("market_row")];
    expect(row.slots?.[0]).toEqual([]);
    expect(row.slots?.[1]).toHaveLength(1);
    const drawnId = row.slots![1][0];
    expect(state.entities[drawnId].cardId).toBe("m1");
    expect(state.entities[drawnId].ownerId).toBeNull();
    expect(state.entities[drawnId].controllerId).toBeNull();
  });

  test("supports hybrid matches with both per-player decks and shared decks", () => {
    const eventDeck = defineZone({
      id: "event_deck",
      scope: "global",
      kind: "ordered",
      visibility: "hidden",
    });

    const engine = createEngine({
      plugins: [
        createBasePlugin({ openingHandSize: 2, enableMulligan: false }),
        definePlugin({
          id: "events",
          zones: [eventDeck],
        }),
      ],
    });

    const state = engine.createMatch({
      matchId: "m-hybrid",
      seed: 7,
      players: [
        { id: "p1", name: "Alice", deck: ["a1", "a2", "a3", "a4"] },
        { id: "p2", name: "Bob", deck: ["b1", "b2", "b3", "b4"] },
      ],
      sharedDecks: {
        event_deck: ["ev1", "ev2", "ev3"],
      },
    });

    const p1Hand = state.zones[getPlayerZoneId("p1", "hand")];
    const p1Deck = state.zones[getPlayerZoneId("p1", "deck")];
    const events = state.zones[getGlobalZoneId("event_deck")];

    expect(p1Hand.entityIds).toHaveLength(2);
    expect(p1Deck.entityIds).toHaveLength(2);
    expect(events.entityIds).toHaveLength(3);

    for (const id of p1Hand.entityIds) {
      expect(state.entities[id].ownerId).toBe("p1");
      expect(state.entities[id].controllerId).toBe("p1");
    }
    for (const id of events.entityIds) {
      expect(state.entities[id].ownerId).toBeNull();
      expect(state.entities[id].controllerId).toBeNull();
    }
  });

  test("handles ownership/control transitions, drawFromZone reshuffle, and trace telemetry", () => {
    const engine = createSharedDeckTestEngine();

    let state = engine.createMatch({
      matchId: "m-flow",
      seed: 42,
      players: [
        { id: "p1", name: "Alice" },
        { id: "p2", name: "Bob" },
      ],
      sharedDecks: {
        shared_deck: ["c1", "c2"],
      },
      shuffleSharedDecks: false,
    });

    // p1 draws 1 card from shared_deck -> hand (ownerId stays null, controllerId becomes "p1").
    const drawRes = engine.dispatch(
      state,
      "p1",
      { type: "draw_shared", payload: { count: 1 } },
      { trace: true },
    );
    expect(drawRes.ok).toBe(true);
    if (!drawRes.ok) return;
    state = drawRes.state;

    const p1HandId = getPlayerZoneId("p1", "hand");
    const drawnId = state.zones[p1HandId].entityIds[0];
    expect(state.entities[drawnId].cardId).toBe("c1");
    expect(state.entities[drawnId].ownerId).toBeNull();
    expect(state.entities[drawnId].controllerId).toBe("p1");

    const moveTrace = drawRes.trace?.find((t) => t.kind === "move");
    expect(moveTrace).toBeDefined();
    if (moveTrace && moveTrace.kind === "move") {
      expect(moveTrace.ownerId).toBeNull();
      expect(moveTrace.controllerId).toBe("p1");
    }

    // p1 plays to table, then p2 steals it.
    let res = engine.dispatch(state, "p1", {
      type: "play_to_table",
      payload: { entityId: drawnId },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    state = res.state;

    res = engine.dispatch(state, "p2", {
      type: "steal_card",
      payload: { entityId: drawnId },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    state = res.state;
    expect(state.entities[drawnId].ownerId).toBeNull();
    expect(state.entities[drawnId].controllerId).toBe("p2");

    // Direct controller change via ctx.setEntityController.
    res = engine.dispatch(state, "p2", {
      type: "set_controller",
      payload: { entityId: drawnId, controllerId: "p1" },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    state = res.state;
    expect(state.entities[drawnId].controllerId).toBe("p1");

    // Discard to shared_discard resets controllerId to null.
    res = engine.dispatch(state, "p1", {
      type: "discard_to_shared",
      payload: { entityId: drawnId },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    state = res.state;
    expect(state.entities[drawnId].controllerId).toBeNull();
    expect(state.zones[getGlobalZoneId("shared_discard")].entityIds).toEqual([
      drawnId,
    ]);

    // p2 draws 3 cards when only 1 remains in shared_deck and 1 is in shared_discard:
    // draws c2, recycles & shuffles c1 from shared_discard, draws c1, then stops at 2 drawn.
    res = engine.dispatch(state, "p2", {
      type: "draw_shared",
      payload: { count: 3 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    state = res.state;

    const p2Hand = state.zones[getPlayerZoneId("p2", "hand")];
    expect(p2Hand.entityIds).toHaveLength(2);
    expect(p2Hand.entityIds.map((id) => state.entities[id].cardId)).toEqual([
      "c2",
      "c1",
    ]);
    for (const id of p2Hand.entityIds) {
      expect(state.entities[id].ownerId).toBeNull();
      expect(state.entities[id].controllerId).toBe("p2");
    }
    expect(state.zones[getGlobalZoneId("shared_deck")].entityIds).toHaveLength(0);
    expect(state.zones[getGlobalZoneId("shared_discard")].entityIds).toHaveLength(
      0,
    );
  });

  test("redacts shared_deck, reveals neutral cards in viewer hand, and scrubs hidden placeholders in cloneForSimulation", () => {
    const engine = createSharedDeckTestEngine();

    let state = engine.createMatch({
      matchId: "m-redact",
      seed: 101,
      players: [
        { id: "p1", name: "Alice" },
        { id: "p2", name: "Bob" },
      ],
      sharedDecks: {
        shared_deck: [
          { cardId: "secret_1", meta: { foil: true } },
          "secret_2",
          "secret_3",
          "secret_4",
        ],
      },
      shuffleSharedDecks: false,
    });

    // p1 draws 1, p2 draws 1, then p1 discards to shared_discard and draws 1 more.
    state = engine.dispatch(state, "p1", {
      type: "draw_shared",
      payload: { count: 1 },
    }).state;
    const p1FirstCard = state.zones[getPlayerZoneId("p1", "hand")].entityIds[0];
    state = engine.dispatch(state, "p1", {
      type: "discard_to_shared",
      payload: { entityId: p1FirstCard },
    }).state;
    state = engine.dispatch(state, "p1", {
      type: "draw_shared",
      payload: { count: 1 },
    }).state;
    state = engine.dispatch(state, "p2", {
      type: "draw_shared",
      payload: { count: 1 },
    }).state;

    const p1HandCardId = state.zones[getPlayerZoneId("p1", "hand")].entityIds[0];
    const p2HandCardId = state.zones[getPlayerZoneId("p2", "hand")].entityIds[0];
    const deckCardId = state.zones[getGlobalZoneId("shared_deck")].entityIds[0];

    const redactedForP1 = engine.redact(state, "p1");

    // p1 sees their own hand card even though ownerId is null.
    expect(redactedForP1.zones[getPlayerZoneId("p1", "hand")].entityIds).toEqual([
      p1HandCardId,
    ]);
    expect(redactedForP1.entities[p1HandCardId]).toBeDefined();
    expect(redactedForP1.entities[p1HandCardId].ownerId).toBeNull();

    // p1 cannot see p2's hand or shared_deck, but counts are preserved.
    expect(
      redactedForP1.zones[getPlayerZoneId("p2", "hand")].entityIds,
    ).toBeUndefined();
    expect(redactedForP1.zones[getPlayerZoneId("p2", "hand")].count).toBe(1);
    expect(redactedForP1.entities[p2HandCardId]).toBeUndefined();

    expect(
      redactedForP1.zones[getGlobalZoneId("shared_deck")].entityIds,
    ).toBeUndefined();
    expect(redactedForP1.zones[getGlobalZoneId("shared_deck")].count).toBe(1);
    expect(redactedForP1.entities[deckCardId]).toBeUndefined();

    // shared_discard is public to all viewers.
    expect(
      redactedForP1.zones[getGlobalZoneId("shared_discard")].entityIds,
    ).toEqual([p1FirstCard]);
    expect(redactedForP1.entities[p1FirstCard]).toBeDefined();

    // cloneForSimulation for p1 wipes p2's hand and scrubs shared_deck to __unknown_card__ with null owner/controller.
    const sim = engine.cloneForSimulation(state, "p1", 777);
    expect(sim.zones[getPlayerZoneId("p1", "hand")].entityIds).toEqual([
      p1HandCardId,
    ]);
    expect(sim.zones[getPlayerZoneId("p2", "hand")].entityIds).toEqual([]);
    expect(sim.entities[p2HandCardId]).toBeUndefined();

    const simDeckIds = sim.zones[getGlobalZoneId("shared_deck")].entityIds;
    expect(simDeckIds).toHaveLength(1);
    const simDeckEntity = sim.entities[simDeckIds[0]];
    expect(simDeckEntity.cardId).toBe(UNKNOWN_CARD_ID);
    expect(simDeckEntity.ownerId).toBeNull();
    expect(simDeckEntity.controllerId).toBeNull();
    expect(simDeckEntity.meta).toBeUndefined();
  });
});
