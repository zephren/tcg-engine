import { describe, expect, it } from "bun:test";
import {
  BASE_STATE_SLICE,
  createBasePlugin,
  createEngine,
  defineAction,
  definePlugin,
  drawCard,
  getActivePlayerId,
  getOtherPlayerIds,
  getPlayerZoneId,
  type BasePluginState,
} from "../src";

function makeDeck(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}_${i + 1}`);
}

describe("generic base plugin", () => {
  const helperPlugin = definePlugin({
    id: "test-helper",
    actions: [
      defineAction<{ count: number }>("draw_many", {
        validate: () => null,
        execute: (ctx, playerId, payload) => {
          for (let i = 0; i < payload.count; i += 1) {
            drawCard(ctx, playerId, "effect");
            if (ctx.state.winners !== null) break;
          }
        },
      }),
      defineAction<{ winners: string[]; reason: string }>("force_winners", {
        validate: () => null,
        execute: (ctx, _playerId, payload) => {
          ctx.setWinners(payload.winners, payload.reason);
        },
      }),
    ],
  });

  function createTestEngine() {
    return createEngine({
      plugins: [
        createBasePlugin({
          openingHandSize: 5,
          maxHandSize: 7,
          enableMulligan: true,
          skipFirstPlayerTurn1Draw: true,
          deckOutLoses: true,
        }),
        helperPlugin,
      ],
    });
  }

  it("handles partial mulligan without redrawing set-aside instances, skips P1 Turn 1 draw, and draws for P2 Turn 2", () => {
    const engine = createTestEngine();
    const s0 = engine.createMatch({
      matchId: "m1",
      seed: 100,
      players: [
        { id: "p1", name: "P1", deck: makeDeck("p1", 15) },
        { id: "p2", name: "P2", deck: makeDeck("p2", 15) },
      ],
    });

    expect(s0.phase).toBe("mulligan");
    const p1Hand0 = [...s0.zones[getPlayerZoneId("p1", "hand")].entityIds];
    expect(p1Hand0.length).toBe(5);
    expect(s0.zones[getPlayerZoneId("p1", "deck")].entityIds.length).toBe(10);

    // Invalid payload rejected by Zod schema without mutating s0.
    const bad = engine.dispatch(s0, "p1", {
      type: "submit_mulligan",
      payload: { replaceIds: [123] },
    });
    expect(bad.ok).toBe(false);
    expect(bad.state).toBe(s0);

    // P1 replaces first 2 cards; cannot redraw those exact instanceIds.
    const replaced = p1Hand0.slice(0, 2);
    const r1 = engine.dispatch(s0, "p1", {
      type: "submit_mulligan",
      payload: { replaceIds: replaced },
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.state.phase).toBe("mulligan"); // still waiting for p2
    const p1HandAfter = r1.state.zones[getPlayerZoneId("p1", "hand")].entityIds;
    expect(p1HandAfter.length).toBe(5);
    for (const oldId of replaced) {
      expect(p1HandAfter).not.toContain(oldId);
    }

    // P2 keeps all -> automatically transitions to Turn 1 Action Phase (P1 skipped Turn 1 draw).
    const r2 = engine.dispatch(r1.state, "p2", {
      type: "submit_mulligan",
      payload: { replaceIds: [] },
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.state.phase).toBe("action");
    expect(r2.state.turnNumber).toBe(1);
    expect(r2.state.activePlayerIndex).toBe(0);
    expect(r2.state.zones[getPlayerZoneId("p1", "hand")].entityIds.length).toBe(5);

    // Legal actions for P1 include end_turn.
    expect(
      engine.getLegalActions(r2.state, "p1").some((a) => a.type === "end_turn"),
    ).toBe(true);

    // P1 ends turn -> Turn 2 starts for P2 and P2 draws 1 card (5 -> 6).
    const r3 = engine.dispatch(r2.state, "p1", { type: "end_turn", payload: {} });
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.state.phase).toBe("action");
    expect(r3.state.turnNumber).toBe(2);
    expect(r3.state.activePlayerIndex).toBe(1);
    expect(r3.state.zones[getPlayerZoneId("p2", "hand")].entityIds.length).toBe(6);
  });

  it("enforces end-of-turn max hand size discard choice and resumes pass_turn afterward", () => {
    const engine = createTestEngine();
    let state = engine.createMatch({
      matchId: "m2",
      seed: 200,
      players: [
        { id: "p1", name: "P1", deck: makeDeck("p1", 15) },
        { id: "p2", name: "P2", deck: makeDeck("p2", 15) },
      ],
    });
    state = (
      engine.dispatch(state, "p1", {
        type: "submit_mulligan",
        payload: { replaceIds: [] },
      }) as { ok: true; state: typeof state }
    ).state;
    state = (
      engine.dispatch(state, "p2", {
        type: "submit_mulligan",
        payload: { replaceIds: [] },
      }) as { ok: true; state: typeof state }
    ).state;

    // P1 draws 4 extra cards -> 9 in hand (2 over maxHandSize=7).
    const rDraw = engine.dispatch(state, "p1", {
      type: "draw_many",
      payload: { count: 4 },
    });
    expect(rDraw.ok).toBe(true);
    if (!rDraw.ok) return;
    expect(rDraw.state.zones[getPlayerZoneId("p1", "hand")].entityIds.length).toBe(
      9,
    );

    // Ending turn pauses on `discard_to_hand_limit` choice for 2 cards.
    const rEnd = engine.dispatch(rDraw.state, "p1", {
      type: "end_turn",
      payload: {},
    });
    expect(rEnd.ok).toBe(true);
    if (!rEnd.ok) return;
    expect(rEnd.state.pendingChoice?.type).toBe("discard_to_hand_limit");
    expect(rEnd.state.pendingChoice?.payload).toEqual({ count: 2 });

    const toDiscard = rEnd.state.zones[
      getPlayerZoneId("p1", "hand")
    ].entityIds.slice(0, 2);

    const rResolve = engine.dispatch(rEnd.state, "p1", {
      type: "resolve_choice",
      payload: {
        choiceId: rEnd.state.pendingChoice!.id,
        response: { entityIds: toDiscard },
      },
    });
    expect(rResolve.ok).toBe(true);
    if (!rResolve.ok) return;

    // Hand is down to 7, discarded cards are in graveyard, and Turn 2 has started for P2!
    expect(rResolve.state.pendingChoice).toBeNull();
    expect(
      rResolve.state.zones[getPlayerZoneId("p1", "hand")].entityIds.length,
    ).toBe(7);
    expect(
      rResolve.state.zones[getPlayerZoneId("p1", "graveyard")].entityIds,
    ).toEqual(toDiscard);
    expect(rResolve.state.turnNumber).toBe(2);
    expect(rResolve.state.activePlayerIndex).toBe(1);
    expect(rResolve.state.phase).toBe("action");
  });

  it("loses immediately by deck-out when attempting to draw from an empty deck", () => {
    const engine = createTestEngine();
    let state = engine.createMatch({
      matchId: "m3",
      seed: 300,
      players: [
        { id: "p1", name: "P1", deck: makeDeck("p1", 5) }, // 0 left after opening hand
        { id: "p2", name: "P2", deck: makeDeck("p2", 10) },
      ],
    });
    state = (
      engine.dispatch(state, "p1", {
        type: "submit_mulligan",
        payload: { replaceIds: [] },
      }) as { ok: true; state: typeof state }
    ).state;
    state = (
      engine.dispatch(state, "p2", {
        type: "submit_mulligan",
        payload: { replaceIds: [] },
      }) as { ok: true; state: typeof state }
    ).state;

    // Still alive with 0 cards in deck until an actual draw is attempted.
    expect(state.winners).toBeNull();

    const rDeckOut = engine.dispatch(state, "p1", {
      type: "draw_many",
      payload: { count: 1 },
    });
    expect(rDeckOut.ok).toBe(true);
    if (!rDeckOut.ok) return;
    expect(rDeckOut.state.winners).toEqual(["p2"]);
    expect(rDeckOut.state.winReason).toBe("deck_out");
    expect(rDeckOut.state.phase).toBe("game_over");
  });

  it("supports 3-player matches with elimination, turn skipping, and last-player-standing victory", () => {
    const engine = createTestEngine();
    let state = engine.createMatch({
      matchId: "m_3p",
      seed: 400,
      players: [
        { id: "p1", name: "P1", deck: makeDeck("p1", 15) },
        { id: "p2", name: "P2", deck: makeDeck("p2", 15) },
        { id: "p3", name: "P3", deck: makeDeck("p3", 15) },
      ],
    });

    expect(getOtherPlayerIds(state, "p1")).toEqual(["p2", "p3"]);

    // All 3 players complete mulligan.
    for (const pid of ["p1", "p2", "p3"]) {
      const res = engine.dispatch(state, pid, {
        type: "submit_mulligan",
        payload: { replaceIds: [] },
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      state = res.state;
    }

    expect(state.phase).toBe("action");
    expect(getActivePlayerId(state)).toBe("p1");

    // P2 concedes: eliminated, match continues with P1 and P3.
    const rConcede2 = engine.dispatch(state, "p2", {
      type: "concede",
      payload: {},
    });
    expect(rConcede2.ok).toBe(true);
    if (!rConcede2.ok) return;
    state = rConcede2.state;
    expect(state.winners).toBeNull();
    expect(state.phase).toBe("action");
    expect(
      (state.plugins[BASE_STATE_SLICE.id] as BasePluginState)
        .eliminatedPlayerIds,
    ).toEqual(["p2"]);

    // Eliminated P2 cannot concede again.
    const rDup = engine.dispatch(state, "p2", { type: "concede", payload: {} });
    expect(rDup.ok).toBe(false);

    // P1 ends turn -> P2 is skipped and turn passes directly to P3!
    const rEnd1 = engine.dispatch(state, "p1", {
      type: "end_turn",
      payload: {},
    });
    expect(rEnd1.ok).toBe(true);
    if (!rEnd1.ok) return;
    state = rEnd1.state;
    expect(getActivePlayerId(state)).toBe("p3");

    // P3 concedes -> P1 is the last remaining player and wins.
    const rConcede3 = engine.dispatch(state, "p3", {
      type: "concede",
      payload: {},
    });
    expect(rConcede3.ok).toBe(true);
    if (!rConcede3.ok) return;
    expect(rConcede3.state.winners).toEqual(["p1"]);
    expect(rConcede3.state.winReason).toBe("concede");
    expect(rConcede3.state.phase).toBe("game_over");
  });

  it("supports team/shared winners and draws via setWinners", () => {
    const engine = createTestEngine();
    const s0 = engine.createMatch({
      matchId: "m_team",
      seed: 500,
      players: [
        { id: "p1", name: "P1", deck: makeDeck("p1", 10) },
        { id: "p2", name: "P2", deck: makeDeck("p2", 10) },
        { id: "p3", name: "P3", deck: makeDeck("p3", 10) },
        { id: "p4", name: "P4", deck: makeDeck("p4", 10) },
      ],
    });

    const teamWin = engine.dispatch(s0, "p1", {
      type: "force_winners",
      payload: { winners: ["p1", "p3"], reason: "team_victory" },
    });
    expect(teamWin.ok).toBe(true);
    if (!teamWin.ok) return;
    expect(teamWin.state.winners).toEqual(["p1", "p3"]);
    expect(teamWin.state.phase).toBe("game_over");

    const draw = engine.dispatch(s0, "p1", {
      type: "force_winners",
      payload: { winners: [], reason: "simultaneous_ko" },
    });
    expect(draw.ok).toBe(true);
    if (!draw.ok) return;
    expect(draw.state.winners).toEqual([]);
    expect(draw.state.phase).toBe("game_over");
  });
});
