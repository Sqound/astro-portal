/**
 * METEO-SESSION-01: whether a read of a session's events asked for the
 * weather frozen in the session (`weather_snapshot`): `?include=weather`
 * (a comma-separated list, other words ignored so that a later one stays
 * tolerated). Without it the service leaves those events out, so that an
 * application of the stores that predates the type draws no empty
 * « Signalement » for them.
 */
export function asksForWeather(url) {
  return url.searchParams
    .getAll("include")
    .flatMap((value) => value.split(","))
    .some((word) => word.trim() === "weather");
}
