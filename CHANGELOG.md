# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.7.2] - 2026-12-09

### Security

- Updated the development dependencies cross-spawn to 7.1.2 and minimatch
  to 11.0.12, clearing open Dependabot alerts. Nothing in the published
  package changes.

## [0.7.1] - 2026-12-08

### Added

- A setting, `skipImplausibleJumps` (off by default), leaves positions the
  jump tracker counts as implausible jumps out of distance, sectors,
  coverage, the long-range log and propagation alerts. They still count
  as messages and positions (#44).
- Vessels by flag state on the overview: unique vessels per country, by
  class, from the MID of their MMSI (ITU-R M.585), for the 1 hour and
  24 hour windows. `/summary` returns them as `vessels.byFlag`.

### Changed

- Every published path declares a stale data `timeout` in its default
  metadata: twice the publish interval, and two hours for the hourly
  sector paths. With the server's Enforce Data Timeouts on, the 60 second
  default timeout marked the statistics `null` between publishes. The
  server keeps the first timeout, so after choosing a longer interval,
  raise it in the Data Browser (#48).
- A position with latitude exactly 0, heard while the own position is at
  least 5 degrees from the equator, counts as an invalid position and is
  skipped for distance, like an out-of-range one. On one NMEA 2000 install
  such glitches made the hourly maximum and the long-range log mostly
  noise (#44).
- Sailing vessels (AIS ship type 36) are a type group of their own,
  `sailing`, apart from pleasure craft (37). ITU-R M.1371 defines 36 as
  sailing and 37 as pleasure craft, so sailing yachts belong in 36 and
  motor pleasure craft in 37. This adds the paths
  `vessels.byGroup.sailing.last1h` and `.last24h`; history recorded
  before this change has sailing vessels in `pleasureCraft`.

## [0.7.0] - 2026-11-02

### Changed

- The plotter overlay is split into two layers, "AIS coverage cells" and
  "AIS sectors", so Freeboard-SK can show either or both. Their data comes
  from `/overlay/cells.geojson` and `/overlay/sectors.geojson`; the
  combined `/overlay/coverage.geojson` is gone.
- The compare view has a screenshot in the README and the App Store
  listing, and all screenshots are taken on a fixed clock, so they look
  the same whatever time of day they are made.
- The Test and Publish workflows use `actions/checkout` and
  `actions/setup-node` v7, as SignalK's plugin CI does, leaving the
  Node 20 runtime GitHub is retiring.

## [0.6.1] - 2026-11-02

The first npm release since 0.5.0: 0.6.0 was tagged but not published,
so this release also brings everything listed under 0.6.0.

### Changed

- The map's "Cells from" selector is now "Recorded while" (Any time,
  Stationary, Underway), so it reads as the own vessel's state when the
  reports came in rather than a property of the targets. The route values
  (`mode=all|stationary|underway`) are unchanged.
- The compare view picks the change by date and time (ship time, on the
  full hour) and compares windows of 1, 6, 12, 24, 48 or 120 hours each
  side instead of 1 to 7 days. Its route is now
  `#/compare?at=YYYY-MM-DDTHH:00Z&hours=N`; `date=` and `days=` are gone,
  so older compare links open the default. Coverage is compared only when
  both windows are whole UTC days, since it is kept per day.

## [0.6.0] - 2026-11-01

### Added

- Compare view (#14, `#/compare`): the days before a date next to the
  days from it on (1 to 7 days each), with messages, positions by class,
  distance figures, coverage cells and area, the change between them, and
  both sector charts on one scale. `GET /summary` and `GET /sectors` take
  `from` and `to` on whole hours instead of `window`, and `GET /coverage`
  takes them as UTC days and reports `retainedFrom`, the oldest kept day.
- Statistics per server event (#14, setting `sourceStatistics`, off by
  default): messages, positions by class, distance bins and message health
  for each configured event under `sensors.ais.statistics.sources.<label>.*`,
  43 counters per event, beside the unchanged main figures. With two
  events this about doubles the history load. `GET /summary` takes
  `source=<label>`, `GET /sources` lists the labels, `GET /status` gives
  each source's totals, and the compare view gains a source picker. While
  it is on, the duplicate hint counts copies on the same event only, since
  copies across events are then receiver overlap.
- Stationary vs underway coverage (#17): coverage cells are kept per own
  vessel mode. A recognised `navigation.state` decides; otherwise the
  vessel is stationary while its own position stays within 200 m for 10
  minutes (settings `modeDriftRadiusMeters` and `modeDriftMinutes`). The
  map gets a "Cells from" selector (All, Stationary, Underway),
  `GET /coverage` and the coverage download take `mode`, and `GET /status`
  reports `mode` and `modeSource`. Paths, sectors and the plotter overlay
  stay combined.
- Propagation alerts (#13, setting `propagationAlerts`, off by default):
  a SignalK notification on
  `notifications.sensors.ais.statistics.propagation` while the p99
  distance of the last 15 minutes is at least twice the normal range (the
  median hourly p99 of 7 days, from hours with at least 20 reports) and at
  least 3 vessels are heard beyond normal, both for 15 minutes. It clears
  after 15 minutes without them, and on stop. State `warn`, visual only and
  held back while underway by default; factor, vessels, duration, window,
  state and methods are settings. Alerts start once 24 hours of normal
  range are known. `sensors.ais.statistics.propagation.ratio` publishes the
  recent p99 over the normal one, `GET /propagation` reports the state and
  the last hour of checks, the web app shows a banner while the alert is
  active, and the sectors page has a card where factor, vessels and
  duration can be tried against the last hour and saved.

### Changed

- The plugin config form shows the options in groups: AIS input,
  publishing, coverage, vessel mode, message health, weather and
  propagation alerts.
- The README covers install, each view, live settings, every option,
  history provider setup, the plotter overlay and troubleshooting.
- Coverage day files are written as version 2, with cells per mode.
  Version 1 files still load, their cells counting as mode unknown (shown
  under All only). An older plugin version does not read version 2 files,
  so after a downgrade the coverage map starts empty for the retained days.
- The farthest-reception ticks are gone from the sectors charts, the map
  and the plotter overlay. Instead, the sector holding the farthest
  reception of a chart (on the map and plotter, of a class) is outlined
  bolder and has one small dot at that distance on its centre line.
  Hovering a wedge on the sectors page shows its farthest reception and
  time beside the p99. The p99 cap at the farthest reception stays.

## [0.5.0] - 2026-11-01

### Added

- A tab, window or map button whose click starts a load fades out and in
  (0.5 s per cycle) until the data or basemap tiles have loaded.
- Message health (#16): seven counters under
  `sensors.ais.statistics.health.*` for decode errors, incomplete
  multipart messages, duplicates on the same event and across events
  (same MMSI, type and position within 2 s, matched across the NMEA 0183
  and NMEA 2000 inputs), invalid positions, implausible position jumps and
  position reports received without an own position. They only count;
  every message still counts everywhere else.
- Jump limits as settings: 60 kn, 120 kn for high-speed and WIG craft
  (ship types 40 to 49 and 20 to 29) and 600 kn for SAR aircraft.
- The overview shows the share of good messages and each health counter,
  and a hint when more than 20 percent of the messages are duplicates,
  which usually means one receiver reaches two configured events.
- Charts of the class A/B mix and of the health shares over time.
- Fastest vessels and implausible jumps on the sectors page: per day the
  10 highest plausible implied speeds and the 10 fastest jumps above the
  limit, each with the reported speed over ground beside it. `GET
  /longrange` returns them as `fastest` and `implausibleJumps`,
  `GET /summary` gains `health`, and `GET /series` takes `metric=health`.
- Downloads (#19): the coverage cells as CSV of H3 ids (under the map)
  and the farthest receptions as CSV or GeoJSON points (on the sectors
  page), for today, 7 days or every retained day, through `GET
  /export/coverage.csv`, `/export/longrange.csv` and
  `/export/longrange.geojson`. Anonymise drops MMSIs, names and all
  positions from the receptions, so an anonymised download is CSV only.
- Range vs weather (#15): on the 24h and 7d charts, hourly p99 range next
  to air pressure, air or water temperature, humidity or air minus water
  temperature, and a scatter of the two with Pearson's r. Hours with fewer
  than 20 reports stay out of the scatter. The weather comes from the
  history provider as hourly averages, so the provider must record those
  paths; the plugin stores nothing new. The paths are a setting,
  `weatherPaths` (at most 8), served by `GET /weather`.

### Changed

- Every sector with a reception shows its farthest-reception tick, drawn
  from the centre to a dot at that distance, also when the farthest
  reception is at the wedge's edge. The tick of the chart's farthest
  reception is broader.
- The daily long-range files are version 2, with the fastest list beside
  the farthest receptions. Version 1 files still load.

### Fixed

- A sector's p99 no longer exceeds the farthest reception in that sector.
  The per-sector histogram bins are about 60 percent wide, and the p99 was
  interpolated within its bin without a cap, so a sector with all its
  reports low in a bin got a radius beyond any of them and its
  farthest-reception tick vanished inside the wedge. Each hour's p99 is now
  capped at that hour's farthest reception, and a window's p99 at the
  window's farthest reception, which also corrects hourly values already
  in history.

## [0.4.0] - 2026-11-01

### Added

- Each sector draws a thin tick out to its farthest reception, with
  the distance and time on hover. A tick beyond the scale stops at the rim
  and is dashed. Rare far receptions, such as sporadic E or tropospheric
  ducting, stay visible without changing the radius.
- Farthest receptions: per UTC day the plugin logs the farthest position
  of each vessel (up to 50 a day) with time, MMSI, vessel name when known,
  class, distance, bearing, the vessel's position and the own position.
  The sectors page lists the 25 farthest of the window, and `GET /longrange`
  serves them. The log is kept in daily files and pruned with
  `coverageRetentionDays`.
- `sensors.ais.statistics.sectors.<deg>.<class>.max`, the farthest
  reception per sector in the last hour, published hourly with the other
  sector paths.
- Map toggle "All cells" shows the cells beyond the distance cap, dashed.
  `GET /coverage?all=true` includes them, marked `capped`.
- The plotter overlay draws the sector maxima as thin lines.
- A distance cap slider under the map. Moving it redraws the coverage at
  once; Save stores it in the plugin config, and Reset goes back to the
  saved value. Save is offered only to readwrite and admin users, or to
  everyone while the server's security is off. This is the plugin's first
  write route, `POST /settings`, which accepts only these live settings.
- A Settings panel at the foot of every page lists the settings in effect.
- `docs/paths.md` lists every published path with its unit, kind and
  cadence. There is no stability promise for the paths yet.
- `GET /coverage` takes `cap` to try another percentile and reports
  `capPercentile`.

### Changed

- The coverage distance cap hides only cells with fewer than 3 reports.
  Far cells with repeated reports are real reception and now stay on the
  map, in the covered area and in the plotter overlay; single bogus
  positions are still left out.
- The bearing view is called "Sectors" instead of "Radar", so it is not
  mistaken for a radar overlay. The page is `#/sectors` and the REST route
  `GET /sectors`. The old `#/radar` and `GET /radar` are removed, so
  bookmarks and scripts that use them need updating.
- The map and the plotter overlay draw the 24 hour sectors per class,
  teal for class A and orange for class B as on the sectors page. The map
  has a toggle for each class ("Sectors A", "Sectors B"), both shown by
  default; a saved choice for the old "Radar 24h" toggle is not carried
  over. The overlay's
  sector features are now `kind: "sector"` and `"sector-max"` with the
  class in `cls`.

### Fixed

- A distance exactly on a distance bin edge is counted in the bin above
  it, as documented; one edge (about 0.79 nm) landed in the bin below.

## [0.3.2] - 2026-11-01

### Changed

- The radar distance of a sector counts only hours with at least 20
  reports in that sector. Sparse hours put the p99 at the top of its
  distance bin, so the radius was set by chance and the 24 hour and 7 day
  radars looked alike. Sectors without such an hour show their count but
  no radius.

### Fixed

- The app icon shows in the App Store and the Webapps list without a
  connection to unpkg. The server resolves `signalk.appIcon` against the
  served `public/` folder, so the path is now `./icon.png`.

## [0.3.1] - 2026-11-01

### Fixed

- Chart bars for the 24 hour and 7 day windows start on the full hour.
  They followed the minute the page was loaded, so hourly bars were
  labelled like 08:50 and looked like minutes.
- The radar for the 24 hour and 7 day windows includes the current hour.
  Since 0.3.0 the sector paths go out once an hour, and up to 59 minutes
  of sector counts were missing.
- Counts across a plugin restart are no longer lost when the counter
  restarted inside a bucket and climbed back to its previous value or
  higher before the bucket ended.

## [0.3.0] - 2026-11-01

### Added

- `publishIntervalMinutes` option, default 5.

### Changed

- The statistics paths are published every 5 minutes instead of every
  minute, and the per-sector radar paths once an hour, which more than
  halves what the history provider stores. Counters stay exact; history
  charts are no finer than the interval.
- Windows go up to 7 days; the 30 day window is gone.
- Coverage files are kept for 14 days by default instead of 90. Saved
  settings keep their value.
- History requests run one at a time and REST answers are cached for a
  minute. Parallel requests could make the history database exceed its
  memory limit on a busy server.
- When a history read fails, the web app shows live figures with a short
  note instead of the provider's error.

## [0.2.0] - 2026-10-31

### Added

- AIS from NMEA 2000 is read directly from the server's `N2KAnalyzerOut`
  event, so NMEA 2000 receivers no longer need a converter plugin such as
  `signalk-n2kais-to-nmea0183`. The default events are now `nmea0183` and
  `N2KAnalyzerOut`; saved settings keep their events. Contributed by
  dirkwa.

### Changed

- Installs that never saved their events switch from the converter's
  `nmea0183AISout` to `N2KAnalyzerOut` and count more messages after the
  update: the direct path also sees AIS types the converter does not
  re-encode, such as aid to navigation reports, binary broadcasts and data
  link management messages (about 28% more on one test receiver).
- The canboat lookup tables are a local copy, checked against
  `@canboat/ts-pgns` in the tests, so the 6.5 MB package is no longer
  installed with the plugin.
- MMSIs from NMEA 2000 are padded to nine digits like those from sentences,
  so a coast station counts as one vessel whichever input reports it.
- The map's first view frames the radar wedges as well as the coverage
  cells, so long wedges no longer run off the edge.
- When the server has no charts, the map's server charts button is greyed
  out with a note, and the map uses OpenStreetMap instead of a blank
  basemap.

## [0.1.2] - 2026-10-30

### Added

- Map view toggles to show or hide the coverage cells and the 24 hour radar
  wedges, remembered per browser.

### Changed

- The web app map draws cells and radar in the plotter overlay's colours,
  defined once and shared by both.

## [0.1.1] - 2026-10-30

### Changed

- The plotter overlay draws coverage cells on a magenta to purple ramp with
  outlines. The blue ramp was almost invisible over chart water.
- The npm package includes this changelog.

## [0.1.0] - 2026-10-30

First release.

### Added

- AIS reception statistics from raw sentences: message and position counts
  by class, unique vessels, distance percentiles, a 12 sector bearing radar
  and H3 coverage cells, published under `sensors.ais.statistics.*`.
- Configurable sentence events, by default `nmea0183` and `nmea0183AISout`
  (AIS from NMEA 2000 through a converter plugin).
- Windowed queries over the SignalK History API, with counter reset
  detection across plugin restarts.
- A web app with overview, charts, radar and coverage map.
- A Freeboard-SK plotter extension data overlay of the coverage and radar
  (Freeboard-SK 3.4.0 or later).
- A dark tactical web app theme following day and night mode, with
  distances in the server's display units and the plugin's app icon.

[Unreleased]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.7.2...HEAD
[0.7.2]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/BoatHacks/signalk-ais-statistics/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/BoatHacks/signalk-ais-statistics/releases/tag/v0.1.0
