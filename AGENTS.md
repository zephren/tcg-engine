# `card-engine` Package Rules

See [README.md](./README.md) for the full engine consumer and plugin authoring guide.

## Package Boundary

- `packages/card-engine` is strictly **game-agnostic**. Do not add game-specific rules, card definitions, UI code, or backend-specific imports here.
- Game-specific plugins and card behaviors belong in `@shared-tcg` (or the relevant game package), consuming `@card-engine`.

## State & Determinism Invariants

- All engine state (`EngineState`, plugin slices, entity components, action/choice payloads, continuation payloads) must remain pure JSON (`structuredClone`-safe). Never store functions, class instances, `Map`/`Set`, or circular references in state.
- Always use `ctx.nextRandom()` and `ctx.shuffle()` for randomness inside plugins and engine logic. Never call `Math.random()` or `Date.now()` during match execution.
- Never mutate `inputState` outside an `EngineContext` — `engine.dispatch` clones state before execution.

## Entity & Zone Invariants

- Always mutate entity locations through `ctx.createEntity`, `ctx.moveEntity`, `ctx.attachEntity`, and `ctx.detachEntity`. Do not manually edit `zone.entityIds`, `zone.slots`, or `entity.location` — doing so can break the root-only zone storage invariant.
- Use `ctx.getEntityZone(entityId)` rather than reading `entity.location.zoneId` directly so attached entities resolve to their root's zone.

## Plugin Authoring Rules

- Define all shared primitives with the typed factories (`defineStateSlice`, `defineComponent`, `defineZone`, `defineEvent`, `defineVisualEvent`, `defineQuery`, `defineAction`, `defineChoice`, `definePlugin`) and namespace token IDs as `<pluginId>:<name>`.
- Wrap hookable state changes in `ctx.emit(eventKey, payload, applyFn)` so `before` hooks can modify/cancel them and `after` hooks trigger in pipeline order.
- Register `visualEventRedactors` explicitly on the plugin for any visual event containing hidden or owner-only information — do not rely on lazy registration via `emitVisual`.
- Remember that card behaviors (`onEvent`, `onBeforeEvent`, `modifyQuery`) only match root entities by default; explicitly set `activeAttachmentRoles` when a behavior should apply while attached.
- State-Based Actions (`stateBasedActions`) must return `true` **only** when they actually mutate state (returning `true` unconditionally will trip the pipeline's 200-iteration loop guard).
- Derived queries (`QueryModifierDef` / `modifyQuery`) must be pure (`ReadOnlyContext`) and must not create circular query dependencies.

## Verification

- Run `bun test packages/card-engine/tests` after making changes to this package.
