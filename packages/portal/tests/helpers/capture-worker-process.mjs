// One service of heavy work, for the test of two processes sharing the
// captures (capture-processing-claims.test.mjs): it says `ready`, waits for
// the file that says « go », sweeps with a processing that writes one line per
// image it processes, and stops once nothing is left.
//
// argv: databaseUrl, the file of lines, the file « go », a label.
import { appendFileSync, existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { createDatabaseDriver } from "../../dist/persistence/database.js";
import {
  countPendingCaptureWork,
  startCaptureWorker,
} from "../../dist/heavy-work/kinds-captures.js";

const [databaseUrl, linesPath, goPath, label] = process.argv.slice(2);
const driver = createDatabaseDriver({ databaseUrl });
process.stdout.write("ready\n");
while (!existsSync(goPath)) await sleep(10);

const at = "2026-11-20T10:00:00.000Z";
const worker = await startCaptureWorker({
  driver,
  databaseUrl,
  sweepIntervalMs: 100,
  processOne: async ({ store, tenantId, capture, variant }) => {
    const sha256 = variant?.sha256 ?? capture.sha256;
    appendFileSync(linesPath, `${label} ${tenantId} ${sha256}\n`);
    await sleep(40);
    await store.recordAutomaticCheck(
      tenantId,
      capture.id,
      { result: "sky", reason: null, at },
      { onlyIfPending: true },
    );
    await store.recordVariantDimensions(tenantId, sha256, {
      width: 10,
      height: 10,
    });
  },
});
await worker.ready;
const deadline = Date.now() + 60_000;
while ((await countPendingCaptureWork(driver)) > 0 && Date.now() < deadline)
  await sleep(50);
await worker.stop();
await driver.close();
process.exit(0);
