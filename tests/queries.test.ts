import { describe, expect, it } from "bun:test";
import {
  QueryCycleError,
  createEngine,
  definePlugin,
  defineQuery,
  defineZone,
  modifyQuery,
  type CardSpec,
} from "../src";

const COST_QUERY = defineQuery<{ cardId: string; playerId: string }, number>(
  "test:cost",
);
const CYCLE_A_QUERY = defineQuery<{ id: string }, number>("test:cycle_a");
const CYCLE_B_QUERY = defineQuery<{ id: string }, number>("test:cycle_b");

describe("derived query pipeline", () => {
  it("applies plugin modifiers and active card behaviors in priority order and works on redacted state", () => {
    const discountCard: CardSpec = {
      id: "discount_aura",
      behaviors: [
        modifyQuery(COST_QUERY, {
          activeInZones: ["board"],
          priority: 10,
          when: (_ctx, self, input) => self.controllerId === input.playerId,
          apply: (_ctx, _self, _input, cost) => cost - 2,
        }),
      ],
    };

    const plugin = definePlugin({
      id: "query-test",
      zones: [
        defineZone({
          id: "board",
          scope: "perPlayer",
          kind: "ordered",
          visibility: "public",
        }),
      ],
      queries: [
        {
          query: COST_QUERY,
          priority: 100, // Clamp floor runs after discounts
          apply: (_ctx, _input, cost) => Math.max(1, cost),
        },
      ],
      onMatchStart: (ctx) => {
        const board = ctx.getPlayerZone("p1", "board")!;
        ctx.createEntity({
          cardId: "discount_aura",
          ownerId: "p1",
          zoneId: board.id,
        });
      },
    });

    const engine = createEngine({
      plugins: [plugin],
      cards: [discountCard],
    });
    const state = engine.createMatch({
      matchId: "m1",
      seed: 1,
      players: [
        { id: "p1", name: "P1", deck: [] },
        { id: "p2", name: "P2", deck: [] },
      ],
    });

    // P1 gets -2 discount (4 -> 2), clamped at floor 1 (2 -> 1).
    expect(
      engine.query(state, COST_QUERY, { cardId: "any", playerId: "p1" }, 4),
    ).toBe(2);
    expect(
      engine.query(state, COST_QUERY, { cardId: "any", playerId: "p1" }, 2),
    ).toBe(1);
    // P2 does not control the aura.
    expect(
      engine.query(state, COST_QUERY, { cardId: "any", playerId: "p2" }, 4),
    ).toBe(4);

    // Same query works identically on redacted ClientEngineState.
    const clientState = engine.redact(state, "p2");
    expect(
      engine.query(
        clientState,
        COST_QUERY,
        { cardId: "any", playerId: "p1" },
        4,
      ),
    ).toBe(2);
  });

  it("throws QueryCycleError immediately on circular queries", () => {
    const buggyPlugin = definePlugin({
      id: "buggy-cycle",
      queries: [
        {
          query: CYCLE_A_QUERY,
          apply: (ctx, input, value) =>
            ctx.query(CYCLE_B_QUERY, input, value) + 1,
        },
        {
          query: CYCLE_B_QUERY,
          apply: (ctx, input, value) =>
            ctx.query(CYCLE_A_QUERY, input, value) + 1,
        },
      ],
    });

    const engine = createEngine({ plugins: [buggyPlugin] });
    const state = engine.createMatch({
      matchId: "m2",
      seed: 1,
      players: [{ id: "p1", name: "P1", deck: [] }],
    });

    expect(() =>
      engine.query(state, CYCLE_A_QUERY, { id: "x" }, 0),
    ).toThrow(QueryCycleError);
  });
});
