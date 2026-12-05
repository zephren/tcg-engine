import { describe, expect, it } from "bun:test";
import {
  createEngine,
  defineAction,
  defineChoice,
  defineEvent,
  definePlugin,
  defineStateSlice,
} from "../src";

const TRIGGER_EVENT = defineEvent<{ label: string }>("test:trigger");
const STEPS_SLICE = defineStateSlice<string[]>("test:steps", () => []);

describe("continuations and pending choices", () => {
  it("pauses mid-pipeline for chained choices, gates other actions, and resumes remaining hooks/continuations", () => {
    const plugin = definePlugin({
      id: "choice-test",
      slices: [STEPS_SLICE],
      actions: [
        defineAction<Record<string, never>>("start_chain", {
          validate: () => null,
          execute: (ctx) => {
            ctx.emit(TRIGGER_EVENT, { label: "go" });
            ctx.enqueueContinuation({
              kind: "plugin_callback",
              pluginId: "choice-test",
              handlerId: "final_step",
              payload: {},
            });
          },
        }),
        defineAction<Record<string, never>>("other_action", {
          validate: () => null,
          execute: (ctx) => {
            ctx.getSlice(STEPS_SLICE).push("other");
          },
        }),
        defineAction<Record<string, never>>("concede", {
          validate: () => null,
          execute: (ctx, playerId) => {
            const opponent = playerId === "p1" ? "p2" : "p1";
            ctx.setWinners([opponent], "concede");
          },
        }),
      ],
      hooks: [
        {
          event: TRIGGER_EVENT,
          timing: "after",
          priority: 1,
          run: (ctx) => {
            ctx.getSlice(STEPS_SLICE).push("hook1");
            ctx.requestChoice("pick_letter", "p1", { options: ["A", "B"] });
          },
        },
        {
          event: TRIGGER_EVENT,
          timing: "after",
          priority: 2,
          run: (ctx) => {
            ctx.getSlice(STEPS_SLICE).push("hook2");
          },
        },
      ],
      choices: [
        defineChoice<{ options: string[] }, { pick: string }>("pick_letter", {
          validate: (_ctx, _playerId, choicePayload, response) =>
            choicePayload.options.includes(response.pick)
              ? null
              : "Invalid option",
          resolve: (ctx, _playerId, _choicePayload, response) => {
            ctx.getSlice(STEPS_SLICE).push(`picked:${response.pick}`);
            if (response.pick === "A") {
              // Chain a second choice immediately!
              ctx.requestChoice("pick_number", "p1", { max: 2 });
            }
          },
          getLegalResponses: (_ctx, _playerId, choicePayload) =>
            choicePayload.options.map((pick) => ({ pick })),
        }),
        defineChoice<{ max: number }, { num: number }>("pick_number", {
          validate: (_ctx, _playerId, choicePayload, response) =>
            response.num >= 1 && response.num <= choicePayload.max
              ? null
              : "Out of range",
          resolve: (ctx, _playerId, _choicePayload, response) => {
            ctx.getSlice(STEPS_SLICE).push(`num:${response.num}`);
          },
          getLegalResponses: (_ctx, _playerId, choicePayload) =>
            Array.from({ length: choicePayload.max }, (_, i) => ({
              num: i + 1,
            })),
        }),
      ],
      continuations: {
        final_step: (ctx) => {
          ctx.getSlice(STEPS_SLICE).push("final");
        },
      },
    });

    const engine = createEngine({ plugins: [plugin] });
    const s0 = engine.createMatch({
      matchId: "m1",
      seed: 1,
      players: [
        { id: "p1", name: "P1", deck: [] },
        { id: "p2", name: "P2", deck: [] },
      ],
    });

    // Trigger chain -> pauses after hook1 waiting for `pick_letter`.
    const r1 = engine.dispatch(s0, "p1", { type: "start_chain", payload: {} });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.state.pendingChoice?.type).toBe("pick_letter");
    expect(r1.state.plugins["test:steps"]).toEqual(["hook1"]);

    // Non-choice actions are blocked while pendingChoice is set.
    const blocked = engine.dispatch(r1.state, "p1", {
      type: "other_action",
      payload: {},
    });
    expect(blocked.ok).toBe(false);

    // Legal actions delegate to the active choice.
    const legal = engine.getLegalActions(r1.state, "p1");
    expect(legal.length).toBe(2);
    expect(legal[0].type).toBe("resolve_choice");
    expect(engine.getLegalActions(r1.state, "p2")).toEqual([]);

    // Concede still bypasses pendingChoice.
    const rConcede = engine.dispatch(r1.state, "p1", {
      type: "concede",
      payload: {},
    });
    expect(rConcede.ok).toBe(true);
    if (rConcede.ok) {
      expect(rConcede.state.winners).toEqual(["p2"]);
    }

    // Resolve first choice with "A" -> chains into `pick_number` before hook2 runs.
    const r2 = engine.dispatch(r1.state, "p1", {
      type: "resolve_choice",
      payload: { choiceId: r1.state.pendingChoice!.id, response: { pick: "A" } },
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.state.pendingChoice?.type).toBe("pick_number");
    expect(r2.state.plugins["test:steps"]).toEqual(["hook1", "picked:A"]);

    // Resolve second choice -> hook2 and final_step resume automatically in exact order!
    const r3 = engine.dispatch(r2.state, "p1", {
      type: "resolve_choice",
      payload: { choiceId: r2.state.pendingChoice!.id, response: { num: 2 } },
    });
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.state.pendingChoice).toBeNull();
    expect(r3.state.plugins["test:steps"]).toEqual([
      "hook1",
      "picked:A",
      "num:2",
      "hook2",
      "final",
    ]);
  });
});
