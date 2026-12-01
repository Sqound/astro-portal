/**
 * A health probe from outside the process under test, as the platform's is:
 * forked with the URL to ask, it asks every 20 ms until told `stop`, then
 * sends back the slowest answer it waited for, in milliseconds.
 */
const url = process.argv[2];
let running = true;
let slowest = 0;
process.on("message", (message) => {
  if (message === "stop") running = false;
});
process.send("ready");
while (running) {
  const started = performance.now();
  try {
    // eslint-disable-next-line no-await-in-loop
    await (await fetch(url)).text();
  } catch {
    // An answer that never came counts as long as it took to fail.
  }
  slowest = Math.max(slowest, performance.now() - started);
  // eslint-disable-next-line no-await-in-loop
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
}
process.send({ slowest });
process.disconnect();
