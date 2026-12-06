# `@card-engine`

A game-agnostic, immutable, deterministic TypeScript card game engine built around composable plugins, typed tokens, an event/continuation pipeline, derived queries, and built-in state redaction.

## Core Principles

- **Immutable & Deterministic:** `engine.dispatch` clones input state (`structuredClone`) before running. All randomness flows through the state's seeded Mulberry32 PRNG (`ctx.nextRandom()`, `ctx.shuffle()`).
- **Pure JSON State:** `EngineState`, plugin state slices, entity components, action/choice payloads, and continuation payloads must remain pure JSON (`structuredClone`-safe).
- **Plugin-Driven:** Zones, state slices, phases, actions, choices, event hooks, query modifiers, state-based actions (SBAs), continuations, and visual event redactors are all contributed by plugins.
- **Leak-Free Redaction & Simulation:** Zone visibility (`public`, `owner`, `hidden`) and visual event redactors automatically produce safe `ClientEngineState` snapshots and leak-free bot simulation clones.

---

## Interacting with the Engine

### 1. Compile an Engine

```ts
import { createBasePlugin, createEngine } from "@card-engine";

const engine = createEngine({
  plugins: [
    createBasePlugin({ openingHandSize: 5, maxHandSize: 7 }),
    myGamePlugin,
  ],
  cards: myCardSpecs, // CardSpec[] (games can pass full card definitions)
  // Optional overrides:
  // initialPhase: "mulligan",       // defaults to first registered phase or "start"
  // visualEventCap: 60,             // max rolling visualEvents retained
  // deckZoneId: "deck",             // per-player zone def ID populated at match start
  // choiceBypassActions: ["concede"], // actions allowed while pendingChoice is set
});
```

### 2. Create a Match

```ts
const initialState = engine.createMatch({
  matchId: "match-1",
  seed: 42, // optional; defaults to Date.now()
  players: [
    // `deck` is optional (omit for shared-deck-only games)
    { id: "p1", name: "Alice", deck: ["card_a", { cardId: "card_b", meta: { foil: true } }] },
    { id: "p2", name: "Bob", deck: ["card_a", "card_b"] },
  ],
  // Optional: populate one or more global ordered zones with neutral cards (`ownerId: null, controllerId: null`)
  sharedDecks: {
    market_deck: ["item_1", "item_2"],
    event_deck: ["event_1", "event_2"],
  },
  // Optional: boolean or per-deck map controlling deterministic shuffling (defaults to `true`)
  shuffleSharedDecks: { market_deck: true, event_deck: false },
  options: { format: "standard" }, // optional game-specific setup readable in onMatchStart
});
```

During `createMatch`:
1. All plugin `zones` and `slices` are materialized.
2. If a per-player deck zone exists (`deckZoneId`, default `"deck"`) and a player supplies a non-empty `deck`, those cards are created in that zone and deterministically shuffled.
3. For each entry in `sharedDecks`, the referenced `scope: "global"`, `kind: "ordered"` zone is populated with neutral entities (`ownerId: null`, `controllerId: null`) and deterministically shuffled unless disabled via `shuffleSharedDecks`.
4. Each plugin's `onMatchStart(ctx, setup)` runs in plugin registration order.
5. The execution pipeline drains (`drainPipeline`) until idle, paused on a `pendingChoice`, or `winners !== null`.

### 3. Dispatch Actions & Resolve Choices

`engine.dispatch(state, playerId, rawAction)` never mutates `state`. It returns a `DispatchResult`:
- `{ ok: true, state: nextState }`
- `{ ok: false, state: originalState, error: string }`

```ts
const res = engine.dispatch(state, "p1", {
  type: "end_turn",
  payload: {},
});

if (res.ok) {
  state = res.state;
} else {
  console.warn(res.error);
}
```

#### Handling Pending Choices

When `state.pendingChoice` is non-null, all normal actions are blocked except:
- Actions listed in `choiceBypassActions` (default `["concede"]`).
- `"resolve_choice"` from `state.pendingChoice.playerId`.

`"resolve_choice"` accepts either an envelope `{ choiceId?, response }` (recommended — rejects stale `choiceId`s) or the raw `response` directly:

```ts
const res = engine.dispatch(state, state.pendingChoice.playerId, {
  type: "resolve_choice",
  payload: {
    choiceId: state.pendingChoice.id,
    response: { entityIds: ["e_3"] },
  },
});
```

### 4. Enumerate Legal Actions

```ts
const legalActions = engine.getLegalActions(state, "p1");
// Returns LegalAction[] = Array<{ type: string; payload: unknown }>
```

- When `state.pendingChoice` is active, returns `{ type: "resolve_choice", payload: { choiceId, response } }` items from the active choice's `getLegalResponses` (or `[]` for other players).
- Otherwise aggregates payloads from each action's `getLegalActions`.
- Accepts either `EngineState` or `ClientEngineState` (`ReadableEngineState`).

### 5. Run Derived Queries

```ts
const effectiveCost = engine.query(state, CARD_COST_QUERY, { entityId: "e_4" }, baseCost);
```

Queries work on both authoritative `EngineState` and redacted `ClientEngineState`, so UI and server compute identical derived values for visible entities.

### 6. Redact State for Clients & Spectators

```ts
const p1View = engine.redact(state, "p1");
const spectatorView = engine.redact(state, null, { revealAllHands: true });
```

`engine.redact` returns a `ClientEngineState`:
- Strips `rngState`, `continuationQueue`, and `simulationMode`.
- Keeps `count` on all zones, but omits `entityIds`/`slots` from non-visible zones:
  - `public`: visible to everyone.
  - `owner`: visible to `zone.ownerId === viewerId` (or everyone when `revealAllHands: true`).
  - `hidden`: never visible.
- Omits hidden root entities **and their entire attachment subtrees** from `entities`.
- Runs registered `visualEventRedactors` on `visualEvents`.

### 7. Clone State for Bot Simulation

```ts
const simState = engine.cloneForSimulation(state, "p2", 12345);
```

Creates a leak-free `EngineState` for bot lookahead / search:
- Sets `simulationMode = true` and clears `visualEvents` and `log` (skipping history overhead during search).
- Reseeds `rngState` so simulations cannot predict real deck order.
- Wipes opponent `owner` zones (e.g., opponent hand) and their attachment subtrees.
- Replaces entities in `hidden` zones (e.g., decks) with count-preserving `UNKNOWN_CARD_ID` (`"__unknown_card__"`) placeholders so simulated draws don't leak cards or falsely trigger deck-out.

---

## Building Plugins

A plugin is declared with `definePlugin(def)` and passed to `createEngine({ plugins: [...] })`.

```ts
import {
  defineAction,
  defineChoice,
  defineComponent,
  defineEvent,
  definePlugin,
  defineQuery,
  defineStateSlice,
  defineVisualEvent,
  defineZone,
} from "@card-engine";
```

### Plugin Registration Slots (`EnginePlugin`)

| Field | Purpose |
| --- | --- |
| `id` | Unique plugin identifier (also used to namespace `plugin_callback` continuations). |
| `zones` | Declarative `ZoneDef[]` materialized per-player (`${playerId}:${def.id}`) or globally (`global:${def.id}`). |
| `slices` | `StateSliceKey[]` initialized into `state.plugins[slice.id]` at match start. |
| `phases` | `PhaseDef[]` with optional `onEnter(ctx)` and `onExit(ctx)` callbacks. |
| `actions` | `ActionDef[]` dispatched by players via `engine.dispatch`. |
| `choices` | `ChoiceDef[]` resolved via `resolve_choice` when `ctx.requestChoice(...)` pauses the pipeline. |
| `hooks` | Global `HookDef[]` listening to `before` or `after` domain events. |
| `queries` | Global `QueryModifierDef[]` modifying derived `QueryKey` values. |
| `stateBasedActions` | `SbaDef[]` checked to a fixed point after the continuation queue empties. |
| `visualEventRedactors` | Map of `visualEventId -> VisualEventRedactor` applied during `engine.redact`. |
| `continuations` | Map of `handlerId -> (ctx, payload) => void` invoked by `plugin_callback` continuation steps. |
| `onMatchStart` | `(ctx, setup) => void` hook run once after zones, slices, and decks are initialized. |

### Typed Tokens

Namespace token IDs with `<pluginId>:<name>` to avoid collisions across plugins:

- **`defineStateSlice<T>(id, createInitialState)`** — Plugin-wide mutable state in `state.plugins[id]`. Read via `ctx.getSlice(slice)`, write via `ctx.setSlice` / `ctx.updateSlice`.
- **`defineComponent<T>(id)`** — Per-entity mutable state in `entity.components[id]`. Read/write via `ctx.getComponent`, `ctx.setComponent`, `ctx.deleteComponent`.
- **`defineZone({ id, scope, kind, visibility, capacity?, slotCount? })`** — Declares a zone template:
  - `scope`: `"perPlayer"` or `"global"`
  - `kind`: `"ordered"` (list), `"slotted"` (fixed `slotCount` arrays), or `"single"` (at most 1 root entity)
  - `visibility`: `"public"`, `"owner"`, or `"hidden"`
- **`defineEvent<TPayload>(id)`** — Hookable domain event emitted via `ctx.emit(event, payload, applyFn)`.
- **`defineVisualEvent<TPayload>(id, redact?)`** — Client animation event emitted via `ctx.emitVisual(event, payload)`.
- **`defineQuery<TInput, TValue>(id)`** — Derived value query evaluated via `ctx.query(queryKey, input, baseValue)`.
- **`defineAction<TPayload>(type, { schema?, validate, execute, getLegalActions? })`** — Player action. `schema` accepts any Zod schema or object with `safeParse`. `validate` returns `null` when legal or an error string when illegal.
- **`defineChoice<TPayload, TResponse>(type, { schema?, validate, resolve, getLegalResponses? })`** — Interactive choice requested mid-pipeline via `ctx.requestChoice(type, playerId, payload)`.

### `ReadOnlyContext` vs. `EngineContext`

- **`ReadOnlyContext`** is passed to `validate`, `getLegalActions`, `getLegalResponses`, hook `when` predicates, and query modifiers. It exposes state readers (`state`, `activePlayerId`, `getCardSpec`, `getSlice`, `getEntity`, `getComponent`, `getZone`, `getPlayerZone`, `getGlobalZone`, `getEntityZone`, `getRootEntity`, `getAttachedEntities`, `getAttachmentSubtree`, `query`).
- **`EngineContext`** extends `ReadOnlyContext` and is passed to `execute`, `resolve`, hook `run`, phase `onEnter`/`onExit`, continuations, SBAs, and `onMatchStart`. It adds mutators (`setSlice`, `updateSlice`, `setComponent`, `deleteComponent`, `setEntityController`, `createEntity`, `moveEntity`, `attachEntity`, `detachEntity`, `emit`, `emitVisual`, `requestChoice`, `enqueueContinuation`, `log`, `setWinners`, `nextRandom`, `shuffle`).

### Entities, Zones, and Attachments

The engine enforces a strict **root-only zone storage invariant**:
- An entity's `location` is **either** `{ kind: "zone", zoneId, slotIndex? }` (a root entity listed in `zone.entityIds` or `zone.slots[slotIndex]`) **or** `{ kind: "attached", parentId, role }` — never both.
- Moving a root entity automatically brings its entire attachment subtree along with zero descendant mutations.
- Use `ctx.getEntityZone(entityId)` to resolve the effective zone of any entity (root or attached).
- Use `ctx.getRootEntity(entityId)`, `ctx.getAttachedEntities(parentId, role?)`, and `ctx.getAttachmentSubtree(rootId)` to traverse attachments.
- **Nullable Ownership & Dynamic Control:** `CardEntity.ownerId` and `CardEntity.controllerId` may be `PlayerId | null` (`null` for neutral/shared cards). Update control via `ctx.setEntityController(entityId, controllerId)` or by passing `{ controllerId }` / `{ syncControllerToZoneOwner: true }` to `ctx.moveEntity` / `ctx.detachEntity`.
- **Zone-Agnostic Drawing (`drawFromZone`):** Use `drawFromZone(ctx, sourceZoneId, targetZoneId, count, options?)` to draw from any ordered zone (shared deck, market deck, personal deck) into ordered, single, or slotted (`slotIndex`) targets, with optional `reshuffleFromZoneId` recycling and automatic `controllerId` syncing.

### Execution Pipeline & Lifecycle

Understanding the pipeline is key to writing predictable plugins:

1. **Synchronous Event Emit (`ctx.emit(eventKey, payload, applyFn?)`):**
   - Collects all matching plugin `before` hooks and active card `before` behaviors, sorted by ascending `priority` (default `0`, ties preserve registration order).
   - Each `before` hook may return:
     - `void` / `undefined` — continue unchanged.
     - `{ payload: nextPayload }` — replace the payload for subsequent hooks and `applyFn`.
     - `{ cancel: true }` — cancel immediately (`applyFn` and `after` hooks do not run; `emit` returns `{ cancelled: true }`).
   - If not cancelled, invokes `applyFn(finalPayload)` immediately.
   - Appends an `after_event` step to `state.continuationQueue` and returns `{ cancelled: false, payload: finalPayload }`.

2. **Pipeline Drain (`drainPipeline`):**
   Runs automatically after `createMatch`, action `execute`, and choice `resolve`:
   - Stops immediately whenever `state.pendingChoice !== null` or `state.winner !== null`.
   - **Step 1 — Continuation Queue (FIFO):** Shifts the next `ContinuationStep`:
     - `"after_event"`: Runs matching `after` hooks in ascending `priority` order. Hooks are re-evaluated dynamically after each hook runs (so a card entering an active zone at priority `20` can still trigger at priority `40`). If an `after` hook calls `ctx.requestChoice(...)`, the remaining unfired `after` hooks are unshifted back to the front of `continuationQueue` and resume automatically once the choice resolves.
     - `"phase_step"`: Payload `{ targetPhase: string }`. Calls `onExit` on the current phase, updates `state.phase`, and calls `onEnter` on the target phase.
     - `"plugin_callback"`: Payload is passed to the registered continuation handler resolved by `${step.pluginId}:${step.handlerId}` (or bare `step.handlerId`).
   - **Step 2 — State-Based Actions (SBAs):** Once `continuationQueue` is empty, runs all registered `stateBasedActions` in ascending `priority` order. Each SBA returns `true` if it mutated state. If any SBA returned `true` or enqueued continuations, the loop repeats until a fixed point (guarded at 200 iterations).

### Derived Queries

Derived queries compute dynamic values (e.g., modified attack, cost, keywords) on demand without storing stale caches:

```ts
export const ATTACK_QUERY = defineQuery<{ entityId: string }, number>("combat:attack");

// In a plugin:
queries: [
  {
    query: ATTACK_QUERY,
    priority: 10, // lower runs earlier (e.g. base -> equipment -> aura -> clamp)
    when: (ctx, input) => Boolean(ctx.getComponent(input.entityId, BUFF_COMPONENT)),
    apply: (_ctx, _input, value) => value + 2,
  },
]
```

- Protected by a cycle & depth guard (`QueryCycleError`, max depth `16`).

### Card-Scoped Behaviors

Cards can declare reactive hooks and query modifiers directly on `CardSpec.behaviors` using helpers from `@card-engine`:

```ts
import { modifyQuery, onBeforeEvent, onEvent } from "@card-engine";

const cardSpec = {
  id: "guardian_shield",
  behaviors: [
    onEvent(TURN_START_EVENT, {
      activeInZones: ["field"],
      priority: 10,
      when: (_ctx, self, payload) => payload.playerId === self.controllerId,
      run: (ctx, self) => {
        // triggers only while this card resolves to a "field" zone
      },
    }),
    modifyQuery(ATTACK_QUERY, {
      activeInZones: ["field"],
      activeAttachmentRoles: ["equipment"], // opt-in for attached cards
      when: (_ctx, self, input) =>
        self.location.kind === "attached" && self.location.parentId === input.entityId,
      apply: (_ctx, _self, _input, value) => value + 1,
    }),
  ],
};
```

- By default, card behaviors only activate for **root entities** (`location.kind === "zone"`). Attached entities are excluded unless their `location.role` is explicitly listed in `activeAttachmentRoles`.
- `onBeforeEvent` works identically to `onEvent` with `timing: "before"` and can return `{ cancel: true }` or `{ payload }`.

### Visual Events & Redaction

- Declare visual events with `defineVisualEvent(id, redact?)`.
- Register redactors explicitly in `plugin.visualEventRedactors` so `engine.redact` always has them available even before `emitVisual` has been called on a compiled engine instance.
- `ctx.emitVisual` and `ctx.log` are no-ops when `state.simulationMode` is `true`.

### Minimal Plugin Example

```ts
import { z } from "zod";
import {
  CARD_DRAWN_EVENT,
  defineAction,
  defineEvent,
  definePlugin,
  defineStateSlice,
  TURN_START_EVENT,
} from "@card-engine";

const MANA_SLICE = defineStateSlice<Record<string, number>>("mana", (players) =>
  Object.fromEntries(players.map((p) => [p, 0])),
);

const MANA_GAINED_EVENT = defineEvent<{ playerId: string; amount: number }>(
  "mana:gained",
);

const GAIN_BONUS_MANA_ACTION = defineAction<{ amount: number }>("gain_mana", {
  schema: z.object({ amount: z.number().int().positive() }),
  validate: (ctx, playerId) => {
    if (ctx.state.phase !== "action") return "Only allowed during action phase";
    if (ctx.activePlayerId !== playerId) return "Not your turn";
    return null;
  },
  execute: (ctx, playerId, payload) => {
    ctx.emit(MANA_GAINED_EVENT, { playerId, amount: payload.amount }, (final) => {
      const mana = ctx.getSlice(MANA_SLICE);
      mana[final.playerId] = (mana[final.playerId] ?? 0) + final.amount;
    });
  },
  getLegalActions: (ctx, playerId) =>
    ctx.state.phase === "action" && ctx.activePlayerId === playerId
      ? [{ amount: 1 }]
      : [],
});

export const manaPlugin = definePlugin({
  id: "mana",
  slices: [MANA_SLICE],
  actions: [GAIN_BONUS_MANA_ACTION],
  hooks: [
    {
      event: TURN_START_EVENT,
      timing: "after",
      priority: 10,
      run: (ctx, payload) => {
        const mana = ctx.getSlice(MANA_SLICE);
        mana[payload.playerId] = (mana[payload.playerId] ?? 0) + 1;
      },
    },
  ],
});
```

---

## Built-in Base Plugin (`createBasePlugin`)

`@card-engine` includes an optional generic `base` plugin (`createBasePlugin(config?)`) providing common TCG primitives:

- **Zones:** `deck` (`perPlayer`, `ordered`, `hidden`), `hand` (`perPlayer`, `ordered`, `owner`), `graveyard` (`perPlayer`, `ordered`, `public`).
- **Phases:** `mulligan` -> `start` -> `action` -> `end` -> `game_over`.
- **Actions:** `submit_mulligan`, `end_turn`, `concede`.
- **Choices:** `discard_to_hand_limit`.
- **Domain Events:** `TURN_START_EVENT`, `TURN_END_EVENT`, `CARD_DRAWN_EVENT`, `CARD_DISCARDED_EVENT`, `DECK_OUT_EVENT`.
- **Visual Events:** `CARD_DRAWN_VISUAL_EVENT` (redacts `entityId`/`cardId` for non-owners), `CARD_DISCARDED_VISUAL_EVENT`.
- **Helpers:** `drawCard(ctx, playerId, reason?)`, `discardCard(ctx, playerId, entityId, reason?)`, `isUniqueCardInPlay(ctx, cardId, playZoneDefinitionIds)`.

---

## Running Tests

```bash
bun test packages/card-engine/tests
```
