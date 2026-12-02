import type { EngineContext, ReadOnlyContext } from "../types/context";
import type {
  BeforeHookResult,
  CardHookBehavior,
  CardQueryBehavior,
} from "../types/plugin";
import type { CardEntity } from "../types/state";
import type { EventKey, QueryKey } from "../types/tokens";

/**
 * Registers a card-scoped `after` event trigger that runs only while the card
 * resolves to one of `activeInZones`.
 */
export function onEvent<TPayload>(
  event: EventKey<TPayload>,
  config: {
    activeInZones: string[];
    activeAttachmentRoles?: string[];
    priority?: number;
    when?: (ctx: ReadOnlyContext, self: CardEntity, payload: TPayload) => boolean;
    run: (ctx: EngineContext, self: CardEntity, payload: TPayload) => void;
  },
): CardHookBehavior<TPayload> {
  return {
    kind: "hook",
    event,
    timing: "after",
    activeInZones: config.activeInZones,
    activeAttachmentRoles: config.activeAttachmentRoles,
    priority: config.priority,
    when: config.when,
    run: config.run,
  };
}

/**
 * Registers a card-scoped `before` event interceptor that can modify or cancel
 * an event while the card resolves to one of `activeInZones`.
 */
export function onBeforeEvent<TPayload>(
  event: EventKey<TPayload>,
  config: {
    activeInZones: string[];
    activeAttachmentRoles?: string[];
    priority?: number;
    when?: (ctx: ReadOnlyContext, self: CardEntity, payload: TPayload) => boolean;
    run: (
      ctx: EngineContext,
      self: CardEntity,
      payload: TPayload,
    ) => BeforeHookResult<TPayload>;
  },
): CardHookBehavior<TPayload> {
  return {
    kind: "hook",
    event,
    timing: "before",
    activeInZones: config.activeInZones,
    activeAttachmentRoles: config.activeAttachmentRoles,
    priority: config.priority,
    when: config.when,
    run: config.run,
  };
}

/**
 * Registers a card-scoped derived query modifier that applies while the card
 * resolves to one of `activeInZones`.
 */
export function modifyQuery<TInput, TValue>(
  query: QueryKey<TInput, TValue>,
  config: {
    activeInZones: string[];
    activeAttachmentRoles?: string[];
    priority?: number;
    when?: (
      ctx: ReadOnlyContext,
      self: CardEntity,
      input: TInput,
      value: TValue,
    ) => boolean;
    apply: (
      ctx: ReadOnlyContext,
      self: CardEntity,
      input: TInput,
      value: TValue,
    ) => TValue;
  },
): CardQueryBehavior<TInput, TValue> {
  return {
    kind: "query",
    query,
    activeInZones: config.activeInZones,
    activeAttachmentRoles: config.activeAttachmentRoles,
    priority: config.priority,
    when: config.when,
    apply: config.apply,
  };
}
