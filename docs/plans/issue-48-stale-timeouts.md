# Implementation Plan: #48 stale data timeouts

## Overview
signalk-server's stale data detection (Server, Settings, Enforce Data
Timeouts) treats every own-vessel path as periodic with a 60 second
default timeout. The plugin publishes every `publishIntervalMinutes` (5 by
default) and the sector paths hourly, so with enforcement on every
statistics path turns `null` for most of each interval and flaps back on
each publish. The plugin declares a `timeout` for every path it publishes.

## Relevant SPEC/ARCHITECTURE Sections
SPEC 6.2 (published paths and their default metadata), 12 (design
decisions). ARCHITECTURE 2.6 (publisher). docs/paths.md.

## Approach
- `defaultMetadata()` in `src/publish.ts` covers every published path,
  counters, vessel counts and the per-source counters of the configured
  sources included, and gives each a `timeout` next to the units the
  gauges already had: twice `publishIntervalMinutes` for the interval
  paths, 7200 seconds for the hourly sector paths. The plugin sets it with
  `app.setDefaultMetadata` on start, as before.
- Checked in the signalk-server source: `setDefaultMetadata` only adds
  fields a path's metadata does not have yet, and keeps them across
  restarts, so the timeout stays at its first value. After a change to a
  longer interval the user raises it in the Data Browser; the config form,
  docs/paths.md and the CHANGELOG say so. The maintainer chose this over
  one fixed two hour timeout for every path, which would not need that
  step but would show a stopped plugin as stale only after two hours.
- Rejected: a `meta` entry in a published delta. The stale checker reads
  timeouts only from the server's stored metadata, which a delta's meta
  does not change. Rejected too: `updateContract: 'event'`, which would
  never mark the paths stale, not even when the plugin has stopped.
- The propagation notification needs nothing: the server classifies every
  `notifications.` path as event driven.
- A gauge without data is left out of the delta (SPEC 6.2), so it times
  out after its last value, which reads correctly as "no data".
- A user's own `timeout` for a path wins, as for units.

## Test Strategy
Unit tests with the in-process fake app, no real data:
- `defaultMetadata` returns exactly the published paths (paths-doc
  test's list);
- interval paths get twice the interval, sector paths 7200 at any
  interval;
- the plugin sets the timeouts on start from its config, also for the
  per-source counters.

## Implementation Steps
- [x] Timeout for every published path in `defaultMetadata`
- [x] Pass the interval and source labels from the plugin
- [x] Tests
- [x] SPEC 6.2 and 12, ARCHITECTURE, docs/paths.md, config text, CHANGELOG

## Files to Create/Modify
src/publish.ts, src/plugin.ts, src/config.ts, test/publish.test.ts,
test/paths-doc.test.ts, test/plugin.test.ts, test/sources.test.ts,
test/fixtures/app.ts, SPEC.md, ARCHITECTURE.md, docs/paths.md,
CHANGELOG.md.

## Open Points
Not checked on a server with enforcement on; the unit tests check the
metadata the plugin sets, and the server behaviour comes from its source
and docs/setup/staleness.md.
