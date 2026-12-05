import { describe, expect, it } from "bun:test";
import {
  CARD_DRAWN_VISUAL_EVENT,
  UNKNOWN_CARD_ID,
  attachEntity,
  createBasePlugin,
  createEngine,
  defineAction,
  definePlugin,
  drawCard,
  getPlayerZoneId,
} from "../src";

describe("redaction and leak-free simulation cloning", () => {
  const drawActionPlugin = definePlugin({
    id: "draw-helper",
    actions: [
      defineAction<Record<string, never>>("draw_one", {
        validate: () => null,
        execute: (ctx, playerId) => {
          drawCard(ctx, playerId, "test_draw");
        },
      }),
    ],
  });

  function createTestEngine(visualEventCap = 60) {
    return createEngine({
      plugins: [
        createBasePlugin({
          openingHandSize: 2,
          enableMulligan: false,
          skipFirstPlayerTurn1Draw: true,
        }),
        drawActionPlugin,
      ],
      visualEventCap,
    });
  }

  it("redacts hidden decks, opponent hands, attached subtrees on hidden cards, visual events, and internal fields", () => {
    const engine = createTestEngine();
    const s0 = engine.createMatch({
      matchId: "m1",
      seed: 7,
      players: [
        { id: "p1", name: "P1", deck: ["a1", "a2", "a3", "a4", "a5"] },
        { id: "p2", name: "P2", deck: ["b1", "b2", "b3", "b4", "b5"] },
      ],
    });

    // Attach a card to one of p2's hand cards to verify subtree redaction.
    const p2HandId = getPlayerZoneId("p2", "hand");
    const p2HandCardId = s0.zones[p2HandId].entityIds[0];
    const p2DeckCardId = s0.zones[getPlayerZoneId("p2", "deck")].entityIds[0];
    attachEntity(s0, p2DeckCardId, p2HandCardId, "hidden_sub");

    // P2 draws a card to emit a redacted CARD_DRAWN_VISUAL_EVENT.
    const rDraw = engine.dispatch(s0, "p2", { type: "draw_one", payload: {} });
    expect(rDraw.ok).toBe(true);
    if (!rDraw.ok) return;

    const p1View = engine.redact(rDraw.state, "p1");
    const p2View = engine.redact(rDraw.state, "p2");
    const spectatorAllView = engine.redact(rDraw.state, null, {
      revealAllHands: true,
    });

    // Internal fields stripped from client state.
    expect("rngState" in p1View).toBe(false);
    expect("continuationQueue" in p1View).toBe(false);

    // P1 sees own hand, NOT p2's hand, and neither deck's entityIds (counts preserved).
    expect(p1View.zones[getPlayerZoneId("p1", "hand")].entityIds?.length).toBe(2);
    expect(p1View.zones[p2HandId].entityIds).toBeUndefined();
    expect(p1View.zones[p2HandId].count).toBe(3);
    expect(p1View.zones[getPlayerZoneId("p1", "deck")].entityIds).toBeUndefined();
    expect(p1View.zones[getPlayerZoneId("p1", "deck")].count).toBe(3);

    // Hidden card and its attached descendant are both absent from p1View.entities.
    expect(p1View.entities[p2HandCardId]).toBeUndefined();
    expect(p1View.entities[p2DeckCardId]).toBeUndefined();

    // Spectator with revealAllHands sees both hands.
    expect(spectatorAllView.zones[p2HandId].entityIds?.length).toBe(3);

    // Visual event for p2's draw hides cardId/entityId from p1 but shows them to p2.
    const p1DrawEvent = p1View.visualEvents.find(
      (e) => e.type === CARD_DRAWN_VISUAL_EVENT.id,
    );
    const p2DrawEvent = p2View.visualEvents.find(
      (e) => e.type === CARD_DRAWN_VISUAL_EVENT.id,
    );
    expect(p1DrawEvent?.payload).toEqual({ playerId: "p2", reason: "test_draw" });
    expect((p2DrawEvent?.payload as { cardId?: string }).cardId).toBeDefined();
  });

  it("caps visualEvents to visualEventCap and skips visualEvents/log in cloneForSimulation without leaking hidden info", () => {
    const engine = createTestEngine(2);
    const s0 = engine.createMatch({
      matchId: "m2",
      seed: 12,
      players: [
        { id: "p1", name: "P1", deck: ["a1", "a2", "a3", "a4", "a5", "a6"] },
        { id: "p2", name: "P2", deck: ["b1", "b2", "b3", "b4", "b5", "b6"] },
      ],
    });

    // Draw 3 times -> visualEventCap = 2 keeps only the latest 2.
    let current = s0;
    for (let i = 0; i < 3; i += 1) {
      const r = engine.dispatch(current, "p1", { type: "draw_one", payload: {} });
      expect(r.ok).toBe(true);
      if (r.ok) current = r.state;
    }
    expect(current.visualEvents.length).toBe(2);

    // Clone for p1 simulation.
    const sim = engine.cloneForSimulation(current, "p1", 999);
    expect(sim.simulationMode).toBe(true);
    expect(sim.visualEvents).toEqual([]);
    expect(sim.log).toEqual([]);

    // Opponent hand is wiped; both decks keep exact counts with UNKNOWN_CARD_ID placeholders.
    const p2Hand = sim.zones[getPlayerZoneId("p2", "hand")];
    expect(p2Hand.entityIds).toEqual([]);
    const p1Deck = sim.zones[getPlayerZoneId("p1", "deck")];
    expect(p1Deck.entityIds.length).toBe(1);
    expect(sim.entities[p1Deck.entityIds[0]].cardId).toBe(UNKNOWN_CARD_ID);

    // Drawing in simulation does NOT cause deck-out (placeholder exists) and does NOT append visualEvents/log.
    const simDraw = engine.dispatch(sim, "p1", { type: "draw_one", payload: {} });
    expect(simDraw.ok).toBe(true);
    if (!simDraw.ok) return;
    expect(simDraw.state.winners).toBeNull();
    expect(simDraw.state.visualEvents).toEqual([]);
    expect(simDraw.state.log).toEqual([]);
  });
});
