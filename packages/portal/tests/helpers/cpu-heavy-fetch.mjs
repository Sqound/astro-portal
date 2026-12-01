/**
 * A `fetch` that costs the processor what fetching a tile from the CDS costs
 * a container of half a processor (TLS, `fetch`, the writes behind it): it
 * spins for `ASTRO_TEST_FETCH_CPU_MS` milliseconds (60 by default) on the
 * thread that calls it, then answers 2,000 deterministic bytes, without any
 * network. It is the default export, so that the builder process can load it
 * by path (`createProcessArchiveBuilder({ fetchModule })`) exactly as an
 * inline mirror is handed it (`fetchImpl`).
 */
export default async function cpuHeavyFetch(url) {
  const spinMs = Number(process.env.ASTRO_TEST_FETCH_CPU_MS) || 60;
  const until = performance.now() + spinMs;
  let sink = 0;
  while (performance.now() < until) sink += Math.sqrt(sink + 1);
  const path = new URL(url).pathname;
  const bytes = Buffer.alloc(2000);
  for (let index = 0; index < bytes.length; index += 1)
    bytes[index] = (path.charCodeAt(index % path.length) + index) & 0xff;
  // Never true; keeps the spin from being optimised away.
  if (sink < 0) bytes[0] = 0;
  return new Response(bytes, { status: 200 });
}
