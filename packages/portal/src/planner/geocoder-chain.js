// The address search's stages, tried in order until one answers: each stage
// has its own pacing gate, circuit breaker and cache, so one provider's
// trouble never slows or blocks another's.
//
// Privacy: nothing a person typed and no position ever reaches a log, a
// counter or an error message from here. Counters and log lines name only a
// stage and a short reason (`timeout`, `http_5xx`...).
import {
  GateBusyError,
  createBreaker,
  createGate,
} from "./geocoder-resilience.js";
import { ProviderError } from "./geocoder-http.js";

const CACHE_ENTRIES = 250;
const CACHE_MS = 30 * 60 * 1000;

/**
 * @typedef {{ candidates: object[], meta?: object }} StageAnswer
 * @typedef {{
 *   id: string,
 *   enabled: (env: NodeJS.ProcessEnv) => boolean,
 *   gate?: { spacingMs: number, serial?: boolean },
 *   breaker?: boolean,
 *   cacheKey?: (operation: string, args: object) => string,
 *   call: (operation: string, args: object, env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<StageAnswer | null> | StageAnswer | null,
 * }} Stage
 */

/**
 * @param {{
 *   stages: Stage[],
 *   now?: () => number,
 *   sleep?: (milliseconds: number) => Promise<void>,
 *   log?: (line: string) => void,
 *   timeoutMs: (env: NodeJS.ProcessEnv) => number,
 * }} options
 */
export function createGeocoderChain({
  stages,
  now = Date.now,
  sleep,
  log = (line) => console.info(line),
  timeoutMs,
}) {
  const states = new Map(
    stages.map((stage) => [
      stage.id,
      {
        gate: stage.gate ? createGate({ ...stage.gate, now, sleep }) : null,
        breaker: stage.breaker ? createBreaker({ now }) : null,
        cache: new Map(),
        statistics: { served: 0, failed: {}, circuitOpen: 0, busy: 0 },
      },
    ]),
  );

  const reasons = (list) => list.join(",");

  return {
    /**
     * The first stage's answer: `{ candidates, meta, source }`, or throws
     * `Error("Address search is temporarily unavailable.")` when no stage
     * could answer. An answer with no candidate still counts as an answer.
     */
    async run(operation, args, env = process.env) {
      const skipped = [];
      for (const stage of stages) {
        if (!stage.enabled(env)) continue;
        const state = states.get(stage.id);
        const key = stage.cacheKey ? stage.cacheKey(operation, args) : null;
        if (key !== null) {
          const hit = state.cache.get(key);
          if (hit && hit.expires > now()) {
            state.statistics.served += 1;
            return { ...hit.value, source: stage.id };
          }
        }
        if (state.breaker && !state.breaker.allow()) {
          state.statistics.circuitOpen += 1;
          skipped.push(`${stage.id}:circuit_open`);
          continue;
        }
        try {
          const call = () => stage.call(operation, args, env, timeoutMs(env));
          const answer = state.gate ? await state.gate.run(call) : await call();
          if (answer === null) {
            // The stage is not there (no data file): not a failure.
            state.breaker?.release();
            continue;
          }
          state.breaker?.success();
          state.statistics.served += 1;
          if (key !== null) {
            if (state.cache.size >= CACHE_ENTRIES)
              state.cache.delete(state.cache.keys().next().value);
            state.cache.set(key, {
              value: answer,
              expires: now() + CACHE_MS,
            });
          }
          if (skipped.length)
            log(
              `[geocoder] operation=${operation} served_by=${stage.id} after=${reasons(skipped)}`,
            );
          return { ...answer, source: stage.id };
        } catch (error) {
          if (error instanceof GateBusyError) {
            state.breaker?.release();
            state.statistics.busy += 1;
            skipped.push(`${stage.id}:busy`);
            continue;
          }
          const kind = error instanceof ProviderError ? error.kind : "error";
          const countable =
            !(error instanceof ProviderError) || error.countsAgainstProvider;
          if (state.breaker) {
            const before = state.breaker.state;
            if (countable) state.breaker.failure();
            else state.breaker.release();
            if (before !== "open" && state.breaker.state === "open")
              log(`[geocoder] stage=${stage.id} circuit=open`);
          }
          state.statistics.failed[kind] =
            (state.statistics.failed[kind] ?? 0) + 1;
          skipped.push(`${stage.id}:${kind}`);
        }
      }
      throw new Error("Address search is temporarily unavailable.");
    },
    /** How many answers each stage gave and why it failed otherwise. */
    statistics() {
      return Object.fromEntries(
        [...states].map(([id, state]) => [
          id,
          {
            ...state.statistics,
            failed: { ...state.statistics.failed },
            circuit: state.breaker?.state ?? null,
          },
        ]),
      );
    },
  };
}
