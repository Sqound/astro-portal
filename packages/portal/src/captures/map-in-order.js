// Reading the captures of a page a few at a time: the owner's tab
// (`owner-captures.js`), the list of the devices and of the pages
// (`api/upload-resources.js`) and its rows (`persistence/capture-repository.js`).

/** How many captures of a page are read at once: the store and the
 * database have their own pools, shared with every other request. */
export const listConcurrency = 4;

/**
 * `items` mapped by `work`, at most `limit` at a time, the results in the
 * order of `items`. The first failure is the one thrown, and nothing more is
 * started after it.
 */
export async function mapInOrder(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await work(items[index], index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}
