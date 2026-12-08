// Builds the deltas of SPEC 6.2. Every counter is published at each publish
// interval (5 minutes by default), changed or not, except the sector paths,
// which go out once an hour; a gauge without data (for example no position in the last
// hour) is left out rather than published as zero or null, so only numeric
// values ever reach the history provider.
import { M_PER_NM } from './geo'
import { DAY_MS, HOUR_MS, sectorP99, type Aggregator } from './aggregate'
import { DEFAULT_CONFIG } from './config'
import { summarize } from './histogram'
import {
  DISTANCE_BIN_COUNT,
  HEALTH_KINDS,
  SECTOR_CLASSES,
  SECTOR_COUNT,
  TYPE_GROUPS,
  PROPAGATION_NOTIFICATION_PATH,
  counterPaths,
  healthPaths,
  paths,
} from './paths'

export interface PathValue {
  path: string
  value: number
}

export interface CoverageToday {
  cells: number
  areaKm2: number
}

const m = (nm: number | undefined) =>
  nm === undefined ? undefined : nm * M_PER_NM

export interface PathMeta {
  path: string
  meta: {
    units?: string
    description?: string
    displayUnits?: object
    timeout: number
  }
}

/** Stale data timeout of the hourly sector paths, in seconds (SPEC 6.2). */
export const SECTOR_TIMEOUT_SECONDS = 2 * 60 * 60

/**
 * Stale data timeout of the paths published every interval, in seconds:
 * twice the interval (SPEC 6.2).
 */
export function intervalTimeoutSeconds(publishIntervalMinutes: number): number {
  return 2 * publishIntervalMinutes * 60
}

export interface MetadataOptions {
  /** Sets the stale data timeout of the interval paths. */
  publishIntervalMinutes?: number
  /** Adds the counters of these sources (`sourceStatistics`). */
  sourceLabels?: string[]
}

/**
 * Default metadata for every published path: a stale data `timeout`, and
 * for the gauges in SI units their units, so the server's unit preferences
 * can convert them for display (SPEC 6.2). Counters and vessel counts are
 * plain numbers and get only the timeout.
 */
export function defaultMetadata({
  publishIntervalMinutes = DEFAULT_CONFIG.publishIntervalMinutes,
  sourceLabels = [],
}: MetadataOptions = {}): PathMeta[] {
  const timeout = intervalTimeoutSeconds(publishIntervalMinutes)
  const distance = (
    path: string,
    description: string,
    t = timeout,
  ): PathMeta => ({
    path,
    meta: {
      units: 'm',
      description,
      displayUnits: { category: 'distance' },
      timeout: t,
    },
  })
  const out = [
    distance(paths.distanceAvg, 'Average AIS reception distance, last hour'),
    distance(paths.distanceMedian, 'Median AIS reception distance, last hour'),
    distance(
      paths.distanceP95,
      '95th percentile AIS reception distance, last hour',
    ),
    distance(
      paths.distanceP99,
      '99th percentile AIS reception distance, last hour',
    ),
    distance(
      paths.distanceMax,
      'Maximum AIS reception distance, last hour (untrusted)',
    ),
  ]
  SECTOR_CLASSES.forEach((cls) => {
    for (let s = 0; s < SECTOR_COUNT; s++)
      out.push(
        distance(
          paths.sectorP99(s, cls),
          `99th percentile class ${cls.toUpperCase()} reception distance in this sector, last hour`,
          SECTOR_TIMEOUT_SECONDS,
        ),
        distance(
          paths.sectorMax(s, cls),
          `Farthest class ${cls.toUpperCase()} reception in this sector, last hour (untrusted)`,
          SECTOR_TIMEOUT_SECONDS,
        ),
      )
  })
  out.push({
    path: paths.propagationRatio,
    meta: {
      units: 'ratio',
      description:
        'Recent 99th percentile AIS reception distance over the normal one (median hourly p99 of 7 days)',
      timeout,
    },
  })
  out.push({
    path: paths.coverageAreaToday,
    meta: {
      units: 'm2',
      description: 'Area of AIS coverage cells, today (UTC)',
      timeout,
    },
  })
  for (const cls of SECTOR_CLASSES)
    for (let s = 0; s < SECTOR_COUNT; s++)
      out.push({
        path: paths.sectorCount(s, cls),
        meta: { timeout: SECTOR_TIMEOUT_SECONDS },
      })
  const plain = [
    ...counterPaths(),
    paths.vesselsLast1h,
    paths.vesselsLast24h,
    ...TYPE_GROUPS.flatMap((g) => [
      paths.vesselsByGroupLast1h(g),
      paths.vesselsByGroupLast24h(g),
    ]),
    paths.coverageCellsToday,
    ...sourceLabels.flatMap((label) => counterPaths(label)),
  ]
  for (const path of plain) out.push({ path, meta: { timeout } })
  return out
}

export interface BuildOptions {
  /**
   * Include the per-sector counters and p99 distances. The plugin sends
   * them once an hour, since the sectors keep the highest hourly p99 per
   * sector, and on stop.
   */
  sectors?: boolean
}

export function buildValues(
  agg: Aggregator,
  time: number,
  coverage?: CoverageToday,
  { sectors = true }: BuildOptions = {},
): PathValue[] {
  const out: PathValue[] = []
  const put = (path: string, value: number | undefined) => {
    if (value !== undefined && Number.isFinite(value)) out.push({ path, value })
  }

  const t = agg.totals
  put(paths.messagesTotal, t.messages)
  put(paths.positionsClassA, t.positions.A)
  put(paths.positionsClassB, t.positions.B)
  put(paths.positionsOther, t.positions.other)
  for (let i = 0; i < DISTANCE_BIN_COUNT; i++)
    put(paths.distanceBin(i), t.distanceBins[i])
  for (const k of HEALTH_KINDS) put(healthPaths[k], t.health[k])
  if (sectors)
    SECTOR_CLASSES.forEach((cls, c) => {
      for (let s = 0; s < SECTOR_COUNT; s++)
        put(paths.sectorCount(s, cls), t.sectorCounts[c]![s])
    })

  const hour = agg.lastHour(time)
  const d = summarize(hour.distanceBins, hour.maxNm)
  put(paths.distanceAvg, m(d.avgNm))
  put(paths.distanceMedian, m(d.medianNm))
  put(paths.distanceP95, m(d.p95Nm))
  put(paths.distanceP99, m(d.p99Nm))
  put(paths.distanceMax, m(hour.maxNm))
  if (sectors) {
    const p99 = sectorP99(hour)
    SECTOR_CLASSES.forEach((cls, c) => {
      for (let s = 0; s < SECTOR_COUNT; s++) {
        put(paths.sectorP99(s, cls), m(p99[c]![s]))
        const max = hour.sectorMaxNm[c]![s]!
        if (max > 0) put(paths.sectorMax(s, cls), m(max))
      }
    })
  }

  const v1 = agg.uniqueVessels(time, HOUR_MS)
  const v24 = agg.uniqueVessels(time, DAY_MS)
  put(paths.vesselsLast1h, v1.total)
  put(paths.vesselsLast24h, v24.total)
  for (const g of TYPE_GROUPS) {
    put(paths.vesselsByGroupLast1h(g), v1.byGroup[g])
    put(paths.vesselsByGroupLast24h(g), v24.byGroup[g])
  }

  if (coverage) {
    put(paths.coverageCellsToday, coverage.cells)
    put(paths.coverageAreaToday, coverage.areaKm2 * 1e6)
  }
  return out
}

export interface DeltaSink {
  handleMessage(id: string, delta: object): void
}

export function publish(
  sink: DeltaSink,
  pluginId: string,
  values: PathValue[],
  time: number,
): void {
  if (values.length === 0) return
  sink.handleMessage(pluginId, {
    context: 'vessels.self',
    updates: [{ timestamp: new Date(time).toISOString(), values }],
  })
}

/** Publishes the propagation alert notification (SPEC 2.10, 6.2). */
export function publishNotification(
  sink: DeltaSink,
  pluginId: string,
  value: object,
  time: number,
): void {
  sink.handleMessage(pluginId, {
    context: 'vessels.self',
    updates: [
      {
        timestamp: new Date(time).toISOString(),
        values: [{ path: PROPAGATION_NOTIFICATION_PATH, value }],
      },
    ],
  })
}
