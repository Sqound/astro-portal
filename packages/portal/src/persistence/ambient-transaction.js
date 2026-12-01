import { AsyncLocalStorage } from "node:async_hooks";

/**
 * One transaction around several gestures that each open their own (« la
 * nuit entière ou rien » of `POST /v1/sessions/bulk`'s grouped path).
 *
 * `inOneTransaction(driver, fn)` opens ONE transaction on `driver` and runs
 * `fn(transaction)` in an asynchronous context that the two drivers read:
 * while `fn` runs, every `driver.transaction(inner)` called from it runs
 * `inner` inline in that same transaction (no second BEGIN, no nested
 * transaction refused), and on PostgreSQL every `driver.query` / `driver.run`
 * of the pool is sent on the transaction's own connection. A repository that
 * captured the shared driver at its creation therefore writes inside the
 * night without knowing it.
 *
 * Outside such a context nothing changes: `ambientTransactionOf` answers
 * `null` and both drivers behave exactly as before, for every other caller.
 *
 * What a write announces once it is committed (`publishChange`, the
 * calibration refresher) is held until the transaction commits
 * (`deferUntilCommitted`) and dropped when it rolls back: nothing is
 * announced of a night that left nothing.
 *
 * An inner gesture that fails makes the whole transaction fail (it is
 * neither a savepoint nor a second transaction): the caller decides of the
 * whole, as « la nuit entière ou rien » asks.
 */
//
// One context per process, kept on `globalThis`: the build loads this module
// more than once in one process (see `database.ts`), and the shared driver
// built by one copy must see a transaction opened through another copy.
const STORAGE = Symbol.for("astro-portal.ambient-transaction");
const storage = (globalThis[STORAGE] ??= new AsyncLocalStorage());

/** The open ambient transaction `driver` belongs to, or `null`. */
export function ambientTransactionOf(driver) {
  const state = storage.getStore();
  if (!state || !state.open) return null;
  return state.root === driver || state.transaction === driver ? state : null;
}

/**
 * Holds `job` until the ambient transaction commits; `false` when none is
 * open (the caller then runs `job` at once, as it always did). `key`
 * gathers the jobs that only need to run once (the last one is kept).
 */
export function deferUntilCommitted(job, key = null) {
  const state = storage.getStore();
  if (!state || !state.open) return false;
  if (key !== null) state.keyed.set(key, job);
  else state.jobs.push(job);
  return true;
}

/**
 * Runs `fn(transaction)` in one transaction of `driver`, every inner
 * transaction of `driver` inline. After the commit, the held jobs run in
 * order (outside the context); `afterCommit`, when given, receives the keyed
 * ones instead (a caller that runs them once for several transactions).
 */
export async function inOneTransaction(
  driver,
  fn,
  { afterCommit = null } = {},
) {
  if (storage.getStore()?.open)
    throw new Error("Nested database transactions are not supported.");
  let state = null;
  const result = await driver.transaction(async (transaction) => {
    state = {
      root: driver,
      transaction,
      open: true,
      jobs: [],
      keyed: new Map(),
    };
    try {
      return await storage.run(state, () => fn(transaction));
    } finally {
      state.open = false;
    }
  });
  if (afterCommit) for (const [key, job] of state.keyed) afterCommit(key, job);
  else for (const job of state.keyed.values()) state.jobs.push(job);
  for (const job of state.jobs) await job();
  return result;
}
