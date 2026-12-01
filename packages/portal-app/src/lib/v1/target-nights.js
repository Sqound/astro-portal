import {
  catalogueNightsOfPrivateServer,
  requireJournalService,
} from "./journal-service.js";
import { isSyntheticSessionId } from "./synthetic-session.js";
import { sessionDetailBody } from "./session-detail.js";

// JOURNAL-COMPLET-CODE-04 (C3): one target on all its nights. For each night
// the target was shot, the figures of the night (not of the target alone: the
// analysis of a night does not say which target a frame is of), the sky the
// person said, and the forecast and weather lived frozen in the session.
// Never held by the statistics' right (`gallery.private`); the nights of a
// multi-night plan need `planner.mosaic` (« Planification avancée ») and are
// counted in `held.multiNight` when the profile lacks it.

/** The most nights read in one answer (the newest first). */
export const TARGET_NIGHTS_LIMIT = 40;

const finite = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const mean = (values) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

/** `{ cloudMean, temperatureMin, temperatureMax, windMax }` of a snapshot, or null. */
export function weatherFigures(snapshot) {
  const hourly = snapshot?.hourly;
  if (!hourly?.time?.length) return null;
  const column = (name) =>
    (hourly[name] ?? []).map(finite).filter((value) => value !== null);
  const cloud = column("cloud_cover");
  const temperature = column("temperature_2m");
  const wind = column("wind_speed_10m");
  const figures = {
    cloudMean: cloud.length ? Math.round(mean(cloud)) : null,
    temperatureMin: temperature.length ? Math.min(...temperature) : null,
    temperatureMax: temperature.length ? Math.max(...temperature) : null,
    windMax: wind.length ? Math.max(...wind) : null,
  };
  return Object.values(figures).some((value) => value !== null)
    ? figures
    : null;
}

/** The latest of each fact said by the `condition` events of a night. */
export function conditionsOfEvents(events = []) {
  const found = {
    sky: null,
    transparency: null,
    seeing: null,
    wind: null,
    dew: null,
  };
  const said = events
    .filter((event) => event?.type === "condition" && event.payload)
    .sort(
      (a, b) =>
        Date.parse(a.recordedAt ?? "") - Date.parse(b.recordedAt ?? "") || 0,
    );
  for (const { payload } of said) {
    if (typeof payload.sky === "string") found.sky = payload.sky;
    for (const key of ["transparency", "seeing"])
      if (
        Number.isInteger(payload[key]) &&
        payload[key] >= 1 &&
        payload[key] <= 5
      )
        found[key] = payload[key];
    if (
      payload.wind === "calm" ||
      payload.wind === "light" ||
      payload.wind === "strong"
    )
      found.wind = payload.wind;
    if (typeof payload.dew === "boolean") found.dew = payload.dew;
  }
  return found;
}

function weatherOfEvents(events = []) {
  const found = { forecast: null, lived: null };
  for (const event of events)
    if (event?.type === "weather_snapshot" && event.payload?.kind in found)
      found[event.payload.kind] ??= event.payload;
  return {
    forecast: weatherFigures(found.forecast),
    lived: weatherFigures(found.lived),
  };
}

/** One night of the answer from its detail (`GET /v1/sessions/{id}`) and its row. */
export function targetNightOf(row, detail = null) {
  const events = detail?.events?.events ?? [];
  const poses = detail?.posesSummary ?? null;
  const night = detail?.qualitySummary?.night ?? null;
  return {
    sessionId: row.sessionId,
    eveningDate: row.eveningDate,
    acquiredSeconds: finite(row.acquiredSeconds),
    frameCount: finite(row.frameCount),
    instrumentLabel: row.instrumentLabel ?? null,
    multiNight: Boolean(detail?.session?.projectId),
    quality:
      night && (night.measuredFrames ?? 0) > 0
        ? {
            fwhmPixels: finite(night.fwhmPixels),
            fwhmArcsec: finite(night.fwhmArcsec),
            eccentricity: finite(night.eccentricity),
            skyBackgroundAdu: finite(night.skyBackgroundAdu),
          }
        : null,
    poses:
      poses && (poses.total ?? 0) > 0
        ? { kept: poses.kept, total: poses.total }
        : null,
    rmsTotalArcsec: finite(detail?.guidingSummary?.rmsTotalArcsec),
    conditions: conditionsOfEvents(events),
    weather: weatherOfEvents(events),
  };
}

/**
 * The body of `GET /v1/journal/targets/{targetId}/nights`:
 * `{ targetId, label, nights[], held: { multiNight }, truncated }`, the newest
 * night first. `multiNightAllowed` is whether the profile holds
 * `planner.mosaic`.
 */
export async function targetNightsBody({
  tenantId,
  userId,
  targetId,
  multiNightAllowed,
  limit = TARGET_NIGHTS_LIMIT,
  // Seams for a test that holds its own services (both engines).
  journal = null,
  catalogueNights = null,
  readDetail = null,
}) {
  const statistics = await (
    journal ?? (await requireJournalService())
  ).statistics({
    tenantId,
    query: new URLSearchParams(),
    catalogueNights:
      catalogueNights ?? (await catalogueNightsOfPrivateServer()),
    held: false,
    focus: { targetId },
  });
  const target = statistics?.targets?.[targetId] ?? null;
  if (!target)
    return {
      targetId,
      label: null,
      nights: [],
      held: { multiNight: 0 },
      truncated: false,
    };
  const rows = target.byNight.filter((row) => row.sessionId);
  const nights = [];
  let heldMultiNight = 0;
  let truncated = false;
  for (const row of rows) {
    if (nights.length >= limit) {
      truncated = true;
      break;
    }
    if (isSyntheticSessionId(row.sessionId)) {
      nights.push(targetNightOf(row, null));
      continue;
    }
    let detail = null;
    try {
      detail = readDetail
        ? await readDetail(row.sessionId)
        : await sessionDetailBody({
            tenantId,
            userId,
            sessionId: row.sessionId,
            includeWeather: true,
          });
    } catch {
      detail = null;
    }
    const night = targetNightOf(row, detail);
    if (night.multiNight && !multiNightAllowed) {
      heldMultiNight += 1;
      continue;
    }
    nights.push(night);
  }
  return {
    targetId,
    label: target.label ?? null,
    nights,
    held: { multiNight: heldMultiNight },
    truncated,
  };
}
