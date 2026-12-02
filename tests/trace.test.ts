import { describe, expect, it } from "bun:test";
import {
  createBasePlugin,
  createEngine,
  defineAction,
  defineEvent,
  definePlugin,
  defineZone,
  getPlayerZone,
} from "../src";

describe("opt-in dispatch trace telemetry", () => {
  it("omits trace by default and records actions, events, and moves/attachments when enabled", () => {
    const PING_EVENT = defineEvent<{ amount: number }>("test:ping");
    const BOARD_ZONE = defineZone({
      id: "board",
      scope: "perPlayer",
      kind: "ordered",
      visibility: "public",
    });

    const plugin = definePlugin({
      id: "trace-test",
      zones: [BOARD_ZONE],
      hooks: [
        {
          timing: "before",
          event: PING_EVENT,
          run: (_ctx, payload) => ({ payload: { amount: payload.amount + 1 } }),
        },
      ],
      actions: [
        defineAction<{ entityId: string; attachToId?: string }>(
          "play_and_ping",
          {
            validate: () => null,
            execute: (ctx, playerId, payload) => {
              const board = ctx.getPlayerZone(playerId, "board")!;
              ctx.moveEntity(payload.entityId, board.id);
              if (payload.attachToId) {
                ctx.attachEntity(payload.entityId, payload.attachToId, "gear");
                ctx.detachEntity(payload.entityId, board.id);
              }
              ctx.emit(PING_EVENT, { amount: 2 }, () => {});
            },
          },
        ),
      ],
    });

    const engine = createEngine({
      plugins: [
        createBasePlugin({ enableMulligan: false, openingHandSize: 2 }),
        plugin,
      ],
    });

    const initial = engine.createMatch({
      matchId: "trace-1",
      seed: 123,
      players: [
        { id: "p1", name: "P1", deck: ["a", "b", "c", "d"] },
        { id: "p2", name: "P2", deck: ["a", "b", "c", "d"] },
      ],
    });

    const p1Hand = getPlayerZone(initial, "p1", "hand")!.entityIds;
    const firstCard = p1Hand[0]!;
    const secondCard = p1Hand[1]!;

    // Default dispatch omits trace.
    const defaultRes = engine.dispatch(initial, "p1", {
      type: "play_and_ping",
      payload: { entityId: firstCard },
    });
    expect(defaultRes).toMatchObject({ ok: true });
    if (defaultRes.ok) {
      expect(defaultRes.trace).toBeUndefined();
    }

    // Opt-in trace records action, move, attach/detach, and modified event.
    const tracedRes = engine.dispatch(
      initial,
      "p1",
      {
        type: "play_and_ping",
        payload: { entityId: firstCard, attachToId: secondCard },
      },
      { trace: true },
    );
    expect(tracedRes.ok).toBe(true);
    if (!tracedRes.ok) return;

    expect(tracedRes.trace).toBeDefined();
    const kinds = tracedRes.trace!.map((entry) => entry.kind);
    expect(kinds).toEqual(["action", "move", "attach", "detach", "event"]);

    const eventEntry = tracedRes.trace!.find((e) => e.kind === "event");
    expect(eventEntry).toMatchObject({
      kind: "event",
      eventId: "test:ping",
      cancelled: false,
      modified: true,
      payload: { amount: 3 },
    });
  });
});
