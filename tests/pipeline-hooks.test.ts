import { describe, expect, it } from "bun:test";
import {
  attachEntity,
  createEngine,
  createEntityInZone,
  defineAction,
  defineComponent,
  defineEvent,
  definePlugin,
  defineQuery,
  defineStateSlice,
  defineZone,
  modifyQuery,
  onEvent,
  type CardSpec,
} from "../src";

const DAMAGE_EVENT = defineEvent<{ targetId: string; amount: number }>(
  "test:damage",
);
const DAMAGE_COMP = defineComponent<number>("test:damage");
const TRACE_SLICE = defineStateSlice<string[]>("test:trace", () => []);

describe("pipeline hooks, card behaviors, and SBAs", () => {
  it("runs before hooks (mutation & cancellation), after hooks, card behaviors in activeInZones, and SBAs to a fixed point", () => {
    const cardWithTrigger: CardSpec = {
      id: "trigger_card",
      behaviors: [
        onEvent(DAMAGE_EVENT, {
          activeInZones: ["board"],
          run: (ctx, self, payload) => {
            ctx.getSlice(TRACE_SLICE).push(
              `card:${self.instanceId}:saw:${payload.amount}`,
            );
          },
        }),
      ],
    };

    const plugin = definePlugin({
      id: "test-pipeline",
      zones: [
        defineZone({
          id: "board",
          scope: "global",
          kind: "ordered",
          visibility: "public",
        }),
        defineZone({
          id: "graveyard",
          scope: "global",
          kind: "ordered",
          visibility: "public",
        }),
      ],
      slices: [TRACE_SLICE],
      actions: [
        defineAction<{ targetId: string; amount: number }>("deal_damage", {
          validate: () => null,
          execute: (ctx, _playerId, payload) => {
            ctx.emit(DAMAGE_EVENT, payload, (finalPayload) => {
              const prev =
                ctx.getComponent(finalPayload.targetId, DAMAGE_COMP) ?? 0;
              ctx.setComponent(
                finalPayload.targetId,
                DAMAGE_COMP,
                prev + finalPayload.amount,
              );
              ctx
                .getSlice(TRACE_SLICE)
                .push(`applied:${finalPayload.amount}`);
            });
          },
        }),
      ],
      hooks: [
        {
          event: DAMAGE_EVENT,
          timing: "before",
          priority: 1,
          // Cancel zero or negative damage.
          run: (_ctx, payload) => {
            if (payload.amount <= 0) return { cancel: true };
            // Add +1 bonus damage.
            return { payload: { ...payload, amount: payload.amount + 1 } };
          },
        },
        {
          event: DAMAGE_EVENT,
          timing: "after",
          priority: 10,
          run: (ctx, payload) => {
            ctx.getSlice(TRACE_SLICE).push(`after:${payload.amount}`);
          },
        },
      ],
      stateBasedActions: [
        {
          id: "destroy_at_3_damage",
          run: (ctx) => {
            const board = ctx.getGlobalZone("board")!;
            const gy = ctx.getGlobalZone("graveyard")!;
            let mutated = false;
            for (const id of [...board.entityIds]) {
              if ((ctx.getComponent(id, DAMAGE_COMP) ?? 0) >= 3) {
                ctx.moveEntity(id, gy.id);
                ctx.getSlice(TRACE_SLICE).push(`sba:destroyed:${id}`);
                mutated = true;
              }
            }
            return mutated;
          },
        },
      ],
      onMatchStart: (ctx) => {
        const board = ctx.getGlobalZone("board")!;
        ctx.createEntity({
          cardId: "trigger_card",
          ownerId: "p1",
          zoneId: board.id,
        });
      },
    });

    const engine = createEngine({
      plugins: [plugin],
      cards: [cardWithTrigger],
    });
    const initial = engine.createMatch({
      matchId: "m1",
      seed: 1,
      players: [{ id: "p1", name: "P1", deck: [] }],
    });

    const targetId = initial.zones["global:board"].entityIds[0];

    // 1. Cancelled damage should not apply or trigger after hooks.
    const rCancel = engine.dispatch(initial, "p1", {
      type: "deal_damage",
      payload: { targetId, amount: 0 },
    });
    expect(rCancel.ok).toBe(true);
    if (!rCancel.ok) return;
    expect(rCancel.state.plugins["test:trace"]).toEqual([]);

    // 2. Non-cancelled damage (2 -> +1 = 3) applies, triggers card behavior + after hook, then SBA destroys entity.
    const rHit = engine.dispatch(rCancel.state, "p1", {
      type: "deal_damage",
      payload: { targetId, amount: 2 },
    });
    expect(rHit.ok).toBe(true);
    if (!rHit.ok) return;
    expect(rHit.state.zones["global:board"].entityIds).toEqual([]);
    expect(rHit.state.zones["global:graveyard"].entityIds).toEqual([targetId]);
    expect(rHit.state.plugins["test:trace"]).toEqual([
      "applied:3",
      `card:${targetId}:saw:3`,
      "after:3",
      `sba:destroyed:${targetId}`,
    ]);

    // 3. Card in graveyard is no longer in `activeInZones: ["board"]`, so its behavior does not fire again.
    const rAfterDeath = engine.dispatch(rHit.state, "p1", {
      type: "deal_damage",
      payload: { targetId, amount: 1 },
    });
    expect(rAfterDeath.ok).toBe(true);
    if (!rAfterDeath.ok) return;
    const trace = rAfterDeath.state.plugins["test:trace"] as string[];
    expect(trace.slice(-2)).toEqual(["applied:2", "after:2"]);
  });

  it("ignores attached entities by default (e.g. stacked_under) unless opted in via activeAttachmentRoles", () => {
    const PING_EVENT = defineEvent<{}>("test:ping");
    const BONUS_QUERY = defineQuery<{}, number>("test:bonus");
    const TRACE_SLICE = defineStateSlice<string[]>("test:attach_trace", () => []);
    const BOARD_ZONE = defineZone({
      id: "board",
      scope: "global",
      kind: "ordered",
      visibility: "public",
    });

    const PING_ACTION = defineAction<{}>("ping", {
      validate: () => null,
      execute: (ctx) => {
        ctx.emit(PING_EVENT, {});
      },
    });

    const rootOnlyCard: CardSpec = {
      id: "base_structure",
      behaviors: [
        onEvent(PING_EVENT, {
          activeInZones: ["board"],
          run: (ctx, self) => {
            ctx.getSlice(TRACE_SLICE).push(`root_only:${self.instanceId}`);
          },
        }),
        modifyQuery(BONUS_QUERY, {
          activeInZones: ["board"],
          apply: (_ctx, _self, _input, val) => val + 10,
        }),
      ],
    };

    const equipmentCard: CardSpec = {
      id: "gear_card",
      behaviors: [
        onEvent(PING_EVENT, {
          activeInZones: ["board"],
          activeAttachmentRoles: ["equipment"],
          run: (ctx, self) => {
            ctx.getSlice(TRACE_SLICE).push(`equipment:${self.instanceId}`);
          },
        }),
        modifyQuery(BONUS_QUERY, {
          activeInZones: ["board"],
          activeAttachmentRoles: ["equipment"],
          apply: (_ctx, _self, _input, val) => val + 2,
        }),
      ],
    };

    const engine = createEngine({
      plugins: [
        definePlugin({
          id: "attach-test",
          zones: [BOARD_ZONE],
          slices: [TRACE_SLICE],
          actions: [PING_ACTION],
        }),
      ],
      cards: [{ id: "upgraded_structure" }, rootOnlyCard, equipmentCard],
    });

    const state = engine.createMatch({
      matchId: "m2",
      seed: 1,
      players: [{ id: "p1", name: "P1", deck: [] }],
    });

    const host = createEntityInZone(state, {
      cardId: "upgraded_structure",
      ownerId: "p1",
      zoneId: "global:board",
    });
    const stackedBase = createEntityInZone(state, {
      cardId: "base_structure",
      ownerId: "p1",
      zoneId: "global:board",
    });
    attachEntity(state, stackedBase.instanceId, host.instanceId, "stacked_under");

    const gear = createEntityInZone(state, {
      cardId: "gear_card",
      ownerId: "p1",
      zoneId: "global:board",
    });
    attachEntity(state, gear.instanceId, host.instanceId, "equipment");

    // Stacked base structure is ignored (+0), while opted-in equipment applies (+2).
    expect(engine.query(state, BONUS_QUERY, {}, 0)).toBe(2);

    const res = engine.dispatch(state, "p1", { type: "ping", payload: {} });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state.plugins[TRACE_SLICE.id]).toEqual([
      `equipment:${gear.instanceId}`,
    ]);
  });
});
