/**
 * What every replica of the service shares about the preparation of the
 * sky-backdrop tiers, on the mirror's own disk (`<mirror>/preparation/<survey>/`):
 *
 * - `lease-<generation>.json`: who prepares, until when. The highest
 *   generation is the lease; taking it over is creating the next generation
 *   with an exclusive create, which exactly one replica wins. The holder
 *   renews it well before it expires; a holder that died (a restarted
 *   container, a replica scaled in) stops renewing, and once it has expired
 *   the next replica that looks takes the next generation and goes on.
 * - `requests/<tier>.json`: the tiers somebody asked for and that are not
 *   prepared yet, whichever replica was asked. Removed when the tier is
 *   complete (or failed for good), never by a restart: that is what a new
 *   leader resumes.
 * - `state.json`: what the holder is doing, written by it alone at every
 *   step, read by every other replica to answer `GET …/prepare` exactly as
 *   the holder would.
 *
 * Why (08/11/2026): the state lived in each replica's memory. Scaled out to
 * three replicas, a `POST` answered « running » from one and the next `GET`
 * « idle » from another; several replicas could build the same archives into
 * the same share at once; and a restart forgot the task until somebody asked
 * again.
 *
 * Every write goes through a `.part` of its own and a rename (`partPathOf`),
 * so a reader never reads half a file. Time is injected (the tests' clock).
 */

import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import { partPathOf } from "./mirror.js";

const leasePattern = /^lease-(\d+)\.json$/;

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const part = partPathOf(path);
  await writeFile(part, JSON.stringify(value));
  await rename(part, path);
}

/** Who this process is, for the lease: unique to the process and stable
 * for its life. */
export function preparationOwner() {
  return `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
}

/**
 * @param {object} options
 * @param {string} options.directory
 * @param {string} [options.owner]
 * @param {() => number} [options.now]
 * @param {number} [options.leaseMs] how long a lease lasts unrenewed.
 */
export function createPreparationStore({
  directory,
  owner = preparationOwner(),
  now = Date.now,
  leaseMs = 90_000,
}) {
  const leasePath = (generation) => join(directory, `lease-${generation}.json`);
  const requestsDirectory = join(directory, "requests");
  const requestPath = (tierId) =>
    join(requestsDirectory, `${encodeURIComponent(tierId)}.json`);
  const statePath = join(directory, "state.json");

  async function generations() {
    let names;
    try {
      names = await readdir(directory);
    } catch {
      return [];
    }
    return names
      .map((name) => leasePattern.exec(name))
      .filter(Boolean)
      .map((match) => Number(match[1]))
      .sort((a, b) => a - b);
  }

  /** The lease as of now: `{ generation, owner, expiresAt }`, or `null`. A
   * lease being created is read empty for an instant: held, by somebody. */
  async function lease() {
    const generation = (await generations()).at(-1);
    if (generation === undefined) return null;
    const content = await readJson(leasePath(generation));
    return {
      generation,
      owner: content?.owner ?? null,
      expiresAt: Number.isFinite(content?.expiresAt)
        ? content.expiresAt
        : now() + leaseMs,
    };
  }

  const held = (current) => Boolean(current && current.expiresAt > now());

  /** Takes the lease when nobody holds it (or this process already does):
   * its generation, or `null` when another replica holds it. */
  async function acquire() {
    const current = await lease();
    if (held(current))
      return current.owner === owner ? current.generation : null;
    const generation = (current?.generation ?? 0) + 1;
    await mkdir(directory, { recursive: true });
    try {
      await writeFile(
        leasePath(generation),
        JSON.stringify({ owner, generation, expiresAt: now() + leaseMs }),
        { flag: "wx" },
      );
    } catch (error) {
      if (error?.code === "EEXIST") return null;
      throw error;
    }
    for (const older of await generations())
      if (older < generation)
        await rm(leasePath(older), { force: true }).catch(() => {});
    return generation;
  }

  /** Extends [generation]'s lease; `false` when another replica has taken
   * a newer one since (this process must stop). */
  async function renew(generation) {
    if ((await generations()).at(-1) !== generation) return false;
    await writeJson(leasePath(generation), {
      owner,
      generation,
      expiresAt: now() + leaseMs,
    });
    return true;
  }

  /** Gives [generation] up at once, for the next replica to take. */
  async function release(generation) {
    if ((await generations()).at(-1) !== generation) return;
    await writeJson(leasePath(generation), { owner, generation, expiresAt: 0 });
  }

  async function addRequest(tierId) {
    await writeJson(requestPath(tierId), { tier: tierId, at: now() });
  }

  async function removeRequest(tierId) {
    await rm(requestPath(tierId), { force: true }).catch(() => {});
  }

  /** The tiers asked for and not prepared yet, the oldest first. */
  async function requests() {
    let names;
    try {
      names = await readdir(requestsDirectory);
    } catch {
      return [];
    }
    const found = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      // eslint-disable-next-line no-await-in-loop
      const content = await readJson(join(requestsDirectory, name));
      if (typeof content?.tier === "string")
        found.push({ tier: content.tier, at: Number(content.at) || 0 });
    }
    return found.sort((a, b) => a.at - b.at);
  }

  return {
    owner,
    leaseMs,
    lease,
    held,
    acquire,
    renew,
    release,
    addRequest,
    removeRequest,
    requests,
    readState: () => readJson(statePath),
    writeState: (state) => writeJson(statePath, state),
  };
}
