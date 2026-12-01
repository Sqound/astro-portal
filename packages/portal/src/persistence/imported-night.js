import { randomUUID } from "node:crypto";
import { validatedDecision } from "../api/debrief.js";
import { publishChange } from "../api/change-bus.js";
import { validatedReworkRequest } from "../api/session-rework.js";
import { calibrationValuesChanged } from "../calibration/refresh-hook.js";
import { targetsOfHeldRows } from "../journal/journal-repository.js";
import { mapPlanToSession } from "../session-events/debrief-event-mapping.js";
import { generatedEventRowValues } from "./observation-session-repository.js";
import { checkPlanProjectLinks } from "./plan-project-links.js";
import {
  dehydratePlanItems,
  referencedFramingIds,
} from "./plan-framing-hydration.js";
import {
  PLAN_INSERT_COLUMNS,
  PLAN_ITEM_COLUMNS,
  lockTenantPlans,
  normalizePlanResourcePayload,
  normalizedPlanFields,
  parseJson,
  pendingPlansForNightRules,
  planInsertValues,
  planItemRowValues,
  planRevision,
  refuseBeyondPlanLimit,
  refuseNightPlaceConflict,
} from "./planner-state-repository.js";
import { reworkedLayerOf } from "./session-rework-repository.js";
import { countOf, spaceLimit } from "./space-limits.js";

// "Session" here is always an OBSERVATION session; see the naming note at the
// top of persistence/observation-session-repository.js.

/**
 * The night refused by the grouped writing for a reason the gestures say
 * better: the caller rolls the transaction back and writes the night through
 * the gestures themselves, which give the answer they always gave.
 */
export class NightNotGrouped extends Error {
  constructor(reason) {
    super(`The night is written gesture by gesture: ${reason}.`);
    this.name = "NightNotGrouped";
  }
}

const laterTimestamp = (a, b) => (!a ? b : !b ? a : a > b ? a : b);

const decline = (reason) => {
  throw new NightNotGrouped(reason);
};

const placeholders = (count, width) =>
  Array.from(
    { length: count },
    () => `(${Array.from({ length: width }, () => "?").join(", ")})`,
  ).join(", ");

/**
 * One night of `POST /v1/sessions/bulk` that nothing holds yet (no plan at
 * its derived id, no session of its derived execution, no version of its
 * plan), written in the transaction `transaction` in a few statements: the
 * same rows as the gestures it stands for, in the order they write them,
 *
 * 1. its plan created (`writePlanResource`, revision 1) and debriefed
 *    « Exécutée » (`debrief.decide`: `executed`, frozen),
 * 2. its session created (`createSession`, `origin` « astro-sync »),
 *    finished (`finishSession`, `closedBy` manual) and holding the events
 *    of the debriefing (`mapPlanToSession`, `insertGeneratedEventRows`),
 * 3. its targets' times and figures (`rework`, revision 1),
 * 4. the audit of the plan's creation and of the rework,
 *
 * every refusal those gestures could answer asked first (the read-only
 * window, the plan limit, « un plan par nuit », « une nuit = un lieu », the
 * links to a multi-night plan, the framings, the limit of sessions, a target
 * the space does not know): any of them, or any failure, throws, and the
 * caller writes the night gesture by gesture instead, which answers it.
 *
 * Its rows are those of the gestures by construction: the plan's and its
 * items' values come from `planInsertValues` / `planItemRowValues`, the
 * events' from `mapPlanToSession` / `generatedEventRowValues`, the targets
 * the rework is built on from `targetsOfHeldRows` (the Journal's
 * `targetsOfRow` on the rows it holds), the rework's layer from
 * `reworkedLayerOf`. What the gestures read again afterwards (the plan, the
 * session, its detail) is never read: the inserted rows are returned
 * (`RETURNING *`).
 *
 * What the gestures do once committed and that does nothing for such a
 * night is not done: the declared lines of a multi-night plan (its plan's
 * items carry no `projectId`, its session none) and the lines of its
 * captures (a session just created holds none), the hydration of framings
 * (its plan names none). Their signals (`publishChange`) and the
 * calibration refresher are announced as they were, held until the commit
 * (`ambient-transaction.js`).
 *
 * - `payload`: the plan's payload as the gestures send it;
 * - `rights`: `{ planLimit, plannerMultiple, readOnly, projectLinks }`, the
 *   plan service's `writeRightsFor`;
 * - `labels`: the catalogue designations of `asked`, the target keys of the
 *   call (read once for the call); `known`, those the space knows;
 * - `decisionBody`: the debriefing's body (`executed`);
 * - `reworkBodyOf(targets)`: the rework's body from the session's targets
 *   as the Journal reads them;
 * - `catchUp()`: the debriefing's catch-up of the night bounds, when asked.
 *
 * -> `{ sessionId }`.
 */
export async function writeImportedNight(
  transaction,
  {
    tenantId,
    userId,
    planId,
    payload,
    rights,
    clientSessionId,
    startedAt,
    finishedAt,
    labels,
    asked,
    known,
    decisionBody,
    reworkBodyOf,
    catchUp = null,
    originDeviceId = null,
    originClientInstanceId = null,
  },
) {
  const timestamp = new Date().toISOString();
  if (rights.readOnly) decline("the space is in its read-only window");

  // ---- 1. The plan (`writePlanResource`, a creation). ----
  const normalized = normalizePlanResourcePayload(payload);
  await lockTenantPlans(transaction, tenantId);
  const items = dehydratePlanItems(normalized.items);
  if (referencedFramingIds(items).length) decline("the plan names framings");
  normalized.items = items;
  const fields = normalizedPlanFields(normalized);
  if (normalized.closedAs !== undefined && normalized.closedAs !== null)
    decline("the plan carries a closure");
  if (fields.guidedEvening === 1) decline("the plan is a guided evening's");
  const pendingRows = await pendingPlansForNightRules(transaction, tenantId);
  await refuseBeyondPlanLimit(transaction, tenantId, rights.planLimit, {
    plannerMultiple: rights.plannerMultiple,
    date: fields.planDate,
    closedAs: normalized.closedAs,
    guidedEvening: false,
    pendingRows,
  });
  await refuseNightPlaceConflict(transaction, tenantId, {
    fields,
    closedAs: normalized.closedAs,
    moving: [],
    pendingRows,
  });
  if (rights.projectLinks) {
    const links = await checkPlanProjectLinks(transaction, {
      tenantId,
      projectLinks: rights.projectLinks,
      previousItems: [],
      nextItems: fields.items,
      restUnchanged: false,
    });
    if (links.refusal || links.links) decline("the plan links nights");
  }
  // The debriefing freezes it at once (« Exécutée »).
  const planRow = (
    await transaction.query(
      `INSERT INTO plans (${PLAN_INSERT_COLUMNS}) VALUES ${placeholders(1, 21)} RETURNING *`,
      planInsertValues({
        tenantId,
        userId,
        planId,
        fields: { ...fields, status: "executed", frozenAt: timestamp },
        revision: 1,
        timestamp,
      }),
    )
  ).rows[0];
  const itemRows = planItemRowValues({
    tenantId,
    planId,
    items: fields.items,
    timestamp,
  });
  if (itemRows.length)
    await transaction.run(
      `INSERT INTO plan_items (${PLAN_ITEM_COLUMNS}) VALUES ${placeholders(itemRows.length, 7)}`,
      itemRows.flat(),
    );
  publishChange({ tenantId, domains: ["plans"], originClientInstanceId });
  await calibrationValuesChanged(tenantId);

  // ---- 2. The session, finished, and the events of its debriefing. ----
  const sessionLimit = spaceLimit("sessionsPerSpace");
  if (
    (await countOf(
      transaction,
      "SELECT COUNT(*) AS count FROM observation_sessions WHERE tenant_id = ?",
      [tenantId],
    )) >= sessionLimit
  )
    decline("the space holds as many sessions as it may");
  const sessionId = randomUUID();
  const decision = validatedDecision(decisionBody);
  if (
    decision.addedTargets?.length ||
    decision.addedEvents?.length ||
    decision.eventReplacements?.length ||
    decision.eventMoves?.length
  )
    decline("the debriefing adds to the night");
  if (catchUp) await catchUp();
  // What `finishSession`, the debriefing and the rework leave in
  // `updated_at`: the later of now and the end of the night.
  const updatedAt = laterTimestamp(timestamp, finishedAt);
  const sessionRow = (
    await transaction.query(
      `INSERT INTO observation_sessions
         (id, tenant_id, plan_id, client_session_id, started_at, finished_at, status, created_at, updated_at, execution_id, piloting, origin, closed_by)
       VALUES (?, ?, ?, ?, ?, ?, 'finished', ?, ?, NULL, NULL, 'astro-sync', 'manual')
       RETURNING *`,
      [
        sessionId,
        tenantId,
        planId,
        clientSessionId,
        startedAt,
        finishedAt,
        timestamp,
        updatedAt,
      ],
    )
  ).rows[0];
  publishChange({
    tenantId,
    domains: ["plans", "sessions"],
    originClientInstanceId,
  });
  publishChange({
    tenantId,
    domains: ["plans", "sessions"],
    originClientInstanceId,
  });
  const mapped = mapPlanToSession({
    sessionId,
    plan: {
      payload: parseJson(planRow.payload_json),
      revision: planRevision(planRow.revision),
      nightStartAt: planRow.night_start_at || null,
      nightEndAt: planRow.night_end_at || null,
    },
    request: decision,
    now: timestamp,
  });
  const eventRows = mapped.events.length
    ? (
        await transaction.query(
          `INSERT INTO session_events
             (event_id, session_id, type, payload, recorded_at, received_at, timing)
           VALUES ${placeholders(mapped.events.length, 7)}
           ON CONFLICT (session_id, event_id) DO NOTHING
           RETURNING *`,
          mapped.events.flatMap((event) =>
            generatedEventRowValues(event, { sessionId, timestamp }),
          ),
        )
      ).rows
    : [];
  if (eventRows.length !== mapped.events.length)
    decline("an event of the debriefing was already there");
  publishChange({
    tenantId,
    domains: ["debrief", "plans", "sessions"],
    originClientInstanceId,
  });

  // ---- 3. The targets' times and figures (`rework`, revision 1). ----
  const labelsOf = (keys) => {
    const found = new Map();
    for (const key of keys) {
      if (!asked.has(key)) decline("a target of the night was not read");
      if (labels.has(key)) found.set(key, labels.get(key));
    }
    return found;
  };
  const built = targetsOfHeldRows({
    row: sessionRow,
    plan: planRow,
    eventRows,
    labelsOf,
  });
  if (Number(sessionRow.rework_revision || 0) !== 0)
    decline("the session was reworked");
  const request = validatedReworkRequest(reworkBodyOf(built.targets));
  const { next, revision } = await reworkedLayerOf(transaction, {
    tenantId,
    sessionId,
    row: sessionRow,
    built,
    request,
    timestamp,
    source: null,
    knownKeys: async (keys) => {
      for (const key of keys)
        if (!asked.has(key)) decline("a target of the night was not read");
      return new Set(keys.filter((key) => known.has(key)));
    },
  });
  const reworked = await transaction.run(
    `UPDATE observation_sessions
     SET rework_json = ?, rework_revision = ?, reworked_at = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND rework_revision = ?`,
    [
      JSON.stringify(next),
      revision,
      timestamp,
      updatedAt,
      sessionId,
      tenantId,
      Number(sessionRow.rework_revision || 0),
    ],
  );
  if (!reworked.rowCount) decline("the session changed meanwhile");

  // ---- 4. The audit: the plan's creation, the rework. ----
  await transaction.run(
    `INSERT INTO audit_events (id, tenant_id, user_id, event_type, details_json, created_at) VALUES ${placeholders(2, 6)}`,
    [
      randomUUID(),
      tenantId,
      userId,
      "plan.resource_created",
      JSON.stringify({ planId, originDeviceId: originDeviceId || null }),
      new Date().toISOString(),
      randomUUID(),
      tenantId,
      userId ?? null,
      "session.reworked",
      JSON.stringify({ sessionId, revision }),
      timestamp,
    ],
  );
  publishChange({ tenantId, domains: ["sessions"], originClientInstanceId });
  return { sessionId };
}
