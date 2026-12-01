// How a stored static-data document follows the application's own copy.
//
// A document is stored twice: `source` (the copy it was seeded from) and the
// instance's `payload`. The rule, applied to every entry (a key of an object,
// an `id` of a list) and nothing else:
//
//   - the instance's entry is still the source's entry (nobody edited it):
//     it becomes the new seed's entry (or goes, if the new seed dropped it);
//   - it differs from the source's (an administrator edited it): it stays;
//   - an entry the source never had comes from the new seed;
//   - an entry an administrator deleted stays deleted;
//   - an entry that carries a retired name (`retiredNameFragments`) is never
//     kept, whoever wrote it: it becomes the application's current entry.
//     This is also how a copy with no known origin is handled once.
//
// A field that is neither an object nor a list of `id` records (a scalar, a
// list without identifiers) is one entry of its own.

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const identified = (value) =>
  Array.isArray(value) &&
  value.every((item) => isObject(item) && typeof item.id === "string");

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

const same = (left, right) => canonical(left) === canonical(right);

// The entries of a field as [identifier, value] pairs, in order.
function entriesOf(value) {
  if (isObject(value)) return Object.entries(value);
  if (Array.isArray(value)) return value.map((item) => [item.id, item]);
  return [];
}

function fromEntries(shape, entries) {
  return Array.isArray(shape)
    ? entries.map(([, value]) => value)
    : Object.fromEntries(entries);
}

export function createStaticDataMerger({ retiredNameFragments = [] } = {}) {
  const retired = (key, value) => {
    if (!retiredNameFragments.length) return false;
    const text = `${key} ${canonical(value)}`;
    return retiredNameFragments.some((fragment) => text.includes(fragment));
  };

  // A seed that still holds a retired entry (a package exported before the
  // rename) is cleaned with the application's current entries.
  function cleanSeed(seed, builtIn) {
    if (!isObject(seed)) return seed;
    const result = {};
    for (const [field, value] of Object.entries(seed)) {
      const own = isObject(value) || identified(value);
      if (!own) {
        result[field] = value;
        continue;
      }
      const current = new Map(entriesOf(builtIn?.[field]));
      result[field] = fromEntries(
        value,
        entriesOf(value).flatMap(([key, entry]) => {
          if (!retired(key, entry)) return [[key, entry]];
          return current.has(key) && !retired(key, current.get(key))
            ? [[key, current.get(key)]]
            : [];
        }),
      );
    }
    return result;
  }

  function mergeField(source, current, incoming) {
    const shape = incoming ?? current ?? source;
    const defined = [source, current, incoming].filter(
      (value) => value !== undefined,
    );
    const entries = isObject(shape)
      ? defined.every(isObject)
      : identified(shape) && defined.every(identified);
    if (!entries) {
      if (current === undefined)
        return source === undefined ? incoming : undefined;
      return same(current, source) ? incoming : current;
    }
    const base = new Map(entriesOf(source));
    const mine = new Map(entriesOf(current));
    const next = new Map(entriesOf(incoming));
    const kept = [];
    for (const [key, entry] of next) {
      if (!mine.has(key)) {
        // Added by the new seed, or deleted by an administrator.
        if (!base.has(key)) kept.push([key, entry]);
        continue;
      }
      const own = mine.get(key);
      kept.push([
        key,
        retired(key, own) || same(own, base.get(key)) ? entry : own,
      ]);
    }
    for (const [key, own] of mine) {
      if (next.has(key)) continue;
      // The new seed no longer has it: gone unless an administrator's.
      if (!retired(key, own) && !same(own, base.get(key)))
        kept.push([key, own]);
    }
    return fromEntries(shape, kept);
  }

  /**
   * @param {{source: object, current: object, incoming: object,
   *   builtIn?: object}} documents the payloads
   * @returns {{payload: object, source: object}} the instance's new payload
   *   and the (cleaned) seed it now derives from
   */
  function mergeDocument({ source, current, incoming, builtIn }) {
    const seed = cleanSeed(incoming, builtIn);
    if (!isObject(seed) || !isObject(current) || !isObject(source))
      return { payload: seed, source: seed };
    const fields = new Set([...Object.keys(seed), ...Object.keys(current)]);
    const payload = {};
    for (const field of fields) {
      const value = mergeField(source[field], current[field], seed[field]);
      if (value !== undefined) payload[field] = value;
    }
    return { payload, source: seed };
  }

  return { mergeDocument, cleanSeed, same };
}
