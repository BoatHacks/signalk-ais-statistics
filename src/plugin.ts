// Plugin entry and wiring (ARCHITECTURE 1): AIS events and own position
// in, deltas out at each publish interval, coverage files flushed hourly, REST routes and
// the plotter overlay served while running.
import type { Path, Plugin, ServerAPI } from '@signalk/server-api'
import { Aggregator, DAY_MS, HOUR_MS, MINUTE_MS } from './aggregate'
import { registerRoutes, type RouterLike } from './api'
import {
  configSchema,
  configUiSchema,
  pickLive,
  resolveConfig,
  type Config,
  type LiveSettings,
} from './config'
import { Coverage } from './coverage'
import { zeroLatitudeGlitch } from './geo'
import { Health, limitsFromKnots } from './health'
import {
  connectHistory,
  nullHistoryReader,
  type HistoryReader,
} from './history'
import { Ingest, type AisMessage, type IngestStats } from './ingest'
import { LongRangeLog, MAX_PER_DAY } from './longrange'
import { VesselMode } from './mode'
import { N2kIngest } from './n2k'
import { OwnPosition } from './ownposition'
import {
  buildManifest,
  sectorFeatures,
  registerOverlayProvider,
} from './overlay'
import {
  buildValues,
  defaultMetadata,
  publish,
  publishNotification,
  type MetadataOptions,
  type PathValue,
} from './publish'
import { SECTOR_CLASSES, paths } from './paths'
import {
  PropagationDetector,
  alertMessage,
  baselineFrom,
  notificationValue,
} from './propagation'
import { Query } from './query'
import { Sources } from './sources'

/** The message without its position, as for an out-of-range one. */
function withoutPosition(msg: AisMessage): AisMessage {
  const rest = { ...msg }
  delete rest.lat
  delete rest.lon
  return rest
}

export const PLUGIN_ID = 'signalk-ais-statistics'
/**
 * How often to look for a history provider again while in live-only mode.
 * Providers often register after the plugins start, so the first minutes
 * retry quickly.
 */
const HISTORY_RETRY_FAST_MS = 15 * 1000
const HISTORY_RETRY_FAST_FOR_MS = 5 * MINUTE_MS
const HISTORY_RETRY_MS = 10 * MINUTE_MS

// eslint-disable-next-line @typescript-eslint/no-require-imports
const VERSION: string = require('../package.json').version

interface EventSource {
  on(event: string, listener: (...args: unknown[]) => void): unknown
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown
}

interface Running {
  config: Config
  /** One decoder per event and input, so multipart messages stay apart. */
  ingests: { stats: IngestStats }[]
  own: OwnPosition
  /** Stationary or underway, for coverage and for alert suppression. */
  mode: VesselMode
  agg: Aggregator
  health: Health
  coverage: Coverage
  longRange: LongRangeLog
  query: Query
  history: HistoryReader
  /** Per-source statistics, when `sourceStatistics` is on. */
  sources?: Sources
  /** A query per source label, reading that source's counters. */
  sourceQueries: Map<string, Query>
  /** Hour index of the last delta that carried the sector paths. */
  sectorHour?: number
  /** Propagation alerts, when `propagationAlerts` is on (SPEC 2.10). */
  propagation?: PropagationDetector
  /** Whether the last published notification was an active alert. */
  propagationNotified: boolean
  /** When the normal range was last read, and whether from history. */
  baselineAt?: number
  baselineFromHistory?: boolean
  baselinePending: boolean
  stops: (() => void)[]
}

/**
 * The hour a publish tick belongs to. Ticks fire a second before the end
 * of their interval, so the tick that closes an hour counts as the next.
 */
const tickHour = (time: number) => Math.floor((time + 30_000) / HOUR_MS)

export function createPlugin(app: ServerAPI): Plugin {
  let state: Running | undefined
  let providerRegistered = false

  const log = (msg: string, err?: unknown) =>
    app.error(`${msg}${err instanceof Error ? `: ${err.message}` : ''}`)

  async function setMetadata(options: MetadataOptions): Promise<void> {
    const set = (app as Partial<ServerAPI>).setDefaultMetadata
    if (typeof set !== 'function') return
    for (const { path, meta } of defaultMetadata(options)) {
      try {
        await set.call(app, path, meta as never)
      } catch (err) {
        log(`setting metadata for ${path} failed`, err)
        return
      }
    }
  }

  async function findHistory(s: Running): Promise<void> {
    const reader = await connectHistory(app)
    if (state !== s) return
    if (reader.available !== s.history.available)
      app.debug(`history ${reader.available ? 'available' : 'unavailable'}`)
    s.history = reader
  }

  function tick(s: Running): void {
    const now = Date.now()
    try {
      // Sector paths once an hour, and on the first tick after a start.
      const hourIndex = tickHour(now)
      const sectors = s.sectorHour !== hourIndex
      const values = buildValues(s.agg, now, s.coverage.today(now), {
        sectors,
      })
      if (s.sources) values.push(...s.sources.values())
      values.push(...ratioValue(s))
      publish(app, PLUGIN_ID, values, now)
      if (sectors) s.sectorHour = hourIndex
    } catch (err) {
      log('publishing failed', err)
    }
    const last = s.agg.lastMessageTime()
    app.setPluginStatus(
      last === undefined
        ? 'Running, no AIS data received yet'
        : `Running, ${s.agg.trackedTargets(now, s.config.targetExpirySeconds * 1000)} targets tracked, history ${s.history.available ? 'available' : 'unavailable (live-only)'}`,
    )
  }

  /** The ratio gauge, left out while there is no normal range. */
  function ratioValue(s: Running): PathValue[] {
    const r = s.propagation?.ratio()
    return r === null || r === undefined || !Number.isFinite(r)
      ? []
      : [{ path: paths.propagationRatio, value: r }]
  }

  function notify(s: Running, active: boolean, message: string): void {
    publishNotification(
      app,
      PLUGIN_ID,
      notificationValue(
        active,
        s.config.propagationNotificationState,
        s.config.propagationNotificationMethods,
        message,
      ),
      Date.now(),
    )
    s.propagationNotified = active
  }

  /**
   * Reads the normal range again once an hour, and when history comes or
   * goes. One read at a time; a failed history read is answered from the
   * live hours by the query layer.
   */
  function refreshBaseline(s: Running, now: number): void {
    const d = s.propagation
    if (!d || s.baselinePending) return
    const fromHistory = s.history.available
    if (
      s.baselineAt !== undefined &&
      now - s.baselineAt < HOUR_MS &&
      s.baselineFromHistory === fromHistory
    )
      return
    s.baselinePending = true
    s.baselineAt = now
    s.baselineFromHistory = fromHistory
    s.query
      .series('distance', 3600, now - 7 * DAY_MS, now)
      .then((r) => {
        if (state === s) d.setBaseline(baselineFrom(r, now))
      })
      .catch((err: unknown) => log('reading the normal range failed', err))
      .finally(() => (s.baselinePending = false))
  }

  /** The minute check of the propagation alert (SPEC 2.10). */
  function propagationCheck(s: Running): void {
    const d = s.propagation
    if (!d) return
    const now = Date.now()
    try {
      d.check(now, s.agg.minuteBuckets(now))
      const status = d.status(
        s.mode.current(Date.now()),
        s.config.propagationSuppressUnderway,
      )
      const active = status.state === 'alert'
      if (active !== s.propagationNotified)
        notify(
          s,
          active,
          active
            ? alertMessage(status)
            : 'AIS reception range is back to normal',
        )
    } catch (err) {
      log('checking for propagation failed', err)
    }
    refreshBaseline(s, now)
  }

  function hour(s: Running): void {
    s.coverage
      .flush()
      .then(() => s.coverage.prune(Date.now()))
      .catch((err: unknown) => log('writing coverage failed', err))
    s.longRange.enrich((mmsi) => s.agg.vessel(mmsi))
    s.longRange
      .flush()
      .then(() => s.longRange.prune(Date.now()))
      .catch((err: unknown) => log('writing the long-range log failed', err))
  }

  function status() {
    const s = state
    if (!s) return { running: false }
    const now = Date.now()
    const last = s.agg.lastMessageTime()
    const ownAge = s.own.ageMs(now)
    const total = (pick: (st: IngestStats) => number) =>
      s.ingests.reduce((sum, i) => sum + pick(i.stats), 0)
    return {
      running: true,
      version: VERSION,
      startedAt: new Date(s.agg.startedAt).toISOString(),
      noData: last === undefined,
      lastMessageAt: last === undefined ? null : new Date(last).toISOString(),
      trackedTargets: s.agg.trackedTargets(
        now,
        s.config.targetExpirySeconds * 1000,
      ),
      ownPositionAgeSeconds: ownAge === undefined ? null : ownAge / 1000,
      ownPositionFresh: s.own.at(now) !== undefined,
      mode: s.mode.current(now),
      modeSource: s.mode.source(now),
      historyAvailable: s.history.available,
      sentences: total((st) => st.sentences),
      ownSentencesSkipped: total((st) => st.ownSkipped),
      decodeErrors: total((st) => st.decodeErrors),
      incompleteDropped: total((st) => st.incompleteDropped),
      coverageCellsDropped: s.coverage.droppedCells,
      sources: sourceStatus(s),
      config: s.config,
    }
  }

  /** Per source: label, event and its health counts since the start. */
  function sourceStatus(s: Running) {
    return (s.sources?.list ?? []).map((src) => ({
      label: src.label,
      event: src.event,
      messages: src.agg.totals.messages,
      health: { ...src.agg.totals.health },
    }))
  }

  /**
   * Merges live settings into the stored plugin config and applies them to
   * the running plugin. The server replaces the whole configuration object
   * on save and does not restart the plugin, so merge first and apply here.
   */
  async function saveSettings(
    values: Partial<LiveSettings>,
  ): Promise<LiveSettings> {
    const s = state
    if (!s) throw new Error('the plugin is not running')
    const stored = (app.readPluginOptions() as { configuration?: object })
      .configuration
    const configuration = { ...(stored ?? {}), ...values }
    await new Promise<void>((resolve, reject) =>
      app.savePluginOptions(configuration, (err) =>
        err ? reject(err) : resolve(),
      ),
    )
    const live = pickLive(resolveConfig(configuration))
    s.config = { ...s.config, ...live }
    s.coverage.setPercentile(live.coverageDistancePercentile)
    s.propagation?.setRule({
      factor: live.propagationFactor,
      minVessels: live.propagationMinVessels,
      sustainMinutes: live.propagationSustainMinutes,
    })
    return live
  }

  const plugin: Plugin = {
    id: PLUGIN_ID,
    name: 'AIS Statistics',
    description:
      'AIS reception statistics: counts, distance percentiles, bearing sectors and coverage',
    schema: () => configSchema,
    uiSchema: () => configUiSchema,

    start(options) {
      const config = resolveConfig(options)
      const now = Date.now()
      const agg = new Aggregator(now)
      const s: Running = {
        config,
        ingests: [],
        own: new OwnPosition(config.ownPositionMaxAgeSeconds * 1000),
        mode: new VesselMode({
          radiusM: config.modeDriftRadiusMeters,
          windowMs: config.modeDriftMinutes * MINUTE_MS,
          maxGapMs: config.ownPositionMaxAgeSeconds * 1000,
        }),
        agg,
        health: new Health(
          limitsFromKnots(
            config.jumpSpeedLimitKnots,
            config.jumpSpeedLimitHighSpeedKnots,
            config.jumpSpeedLimitAircraftKnots,
          ),
          config.targetExpirySeconds * 1000,
        ),
        coverage: new Coverage(
          app.getDataDirPath(),
          config.h3Resolution,
          config.coverageRetentionDays,
          config.coverageDistancePercentile,
          now,
        ),
        longRange: new LongRangeLog(
          app.getDataDirPath(),
          config.coverageRetentionDays,
          now,
        ),
        query: undefined as unknown as Query,
        history: nullHistoryReader,
        sourceQueries: new Map(),
        propagation: config.propagationAlerts
          ? new PropagationDetector({
              factor: config.propagationFactor,
              minVessels: config.propagationMinVessels,
              sustainMinutes: config.propagationSustainMinutes,
              windowMinutes: config.propagationWindowMinutes,
            })
          : undefined,
        propagationNotified: false,
        baselinePending: false,
        stops: [],
      }
      s.query = new Query(
        agg,
        () => s.history,
        config.publishIntervalMinutes * 60,
        (err) => log('reading history failed, answered from live data', err),
        (from, to) => s.longRange.entries(from, to, MAX_PER_DAY * 8),
        () => s.config.weatherPaths,
      )
      if (config.sourceStatistics) {
        const sources = new Sources(config.sentenceEvents, now)
        s.sources = sources
        for (const event of sources.collisions)
          log(
            `server event ${event} is published as source ${sources.event(event)!.label}: its name maps to the same label as an earlier event`,
          )
        for (const src of sources.list)
          s.sourceQueries.set(
            src.label,
            new Query(
              src.agg,
              () => s.history,
              config.publishIntervalMinutes * 60,
              (err) =>
                log('reading history failed, answered from live data', err),
              undefined,
              () => [],
              { counters: src.counters },
            ),
          )
      }
      state = s

      s.coverage
        .load(now)
        .catch((err: unknown) => log('reading coverage failed', err))
      s.longRange
        .load(now)
        .catch((err: unknown) => log('reading the long-range log failed', err))
      void findHistory(s)
      void setMetadata({
        publishIntervalMinutes: config.publishIntervalMinutes,
        sourceLabels: s.sources?.list.map((src) => src.label) ?? [],
      })

      const onInput = (
        event: string,
        sentences: Ingest,
        pgns: N2kIngest,
        input: unknown,
      ) => {
        try {
          const time = Date.now()
          // Sentence events carry strings, N2KAnalyzerOut carries PGN objects.
          const ingest = typeof input === 'string' ? sentences : pgns
          const errors = ingest.stats.decodeErrors
          const incomplete = ingest.stats.incompleteDropped
          const decoded =
            typeof input === 'string' ? sentences.push(input) : pgns.push(input)
          // The main figures and, when on, the event's own source.
          const src = s.sources?.event(event)?.agg
          const aggs = src ? [s.agg, src] : [s.agg]
          const count = (
            kind: Parameters<Aggregator['countHealth']>[0],
            n = 1,
          ) => {
            for (const a of aggs) a.countHealth(kind, time, n)
          }
          count('decodeErrors', ingest.stats.decodeErrors - errors)
          count('incomplete', ingest.stats.incompleteDropped - incomplete)
          if (!decoded) return
          const own = s.own.at(time)
          // Latitude 0 far from the equator is a decoding glitch: an invalid
          // position, like an out-of-range one, and no anchor for jumps.
          const msg = zeroLatitudeGlitch(decoded.lat, own)
            ? withoutPosition(decoded)
            : decoded
          const verdict = s.health.check(
            msg,
            event,
            msg.shipType ?? s.agg.vessel(msg.mmsi).shipType,
            time,
          )
          if (verdict.duplicate === 'sameEvent') count('duplicates')
          else if (verdict.duplicate === 'crossEvent')
            count('duplicatesCrossEvent')
          const forDistance = !(
            s.config.skipImplausibleJumps && verdict.speed?.implausible
          )
          src?.add(msg, own, time, forDistance)
          const located = s.agg.add(msg, own, time, forDistance)
          if (located) {
            s.coverage.add(
              located.lat,
              located.lon,
              located.distanceNm,
              located.time,
              s.mode.current(time),
            )
            s.longRange.add(located, s.agg.vessel(located.mmsi))
            s.propagation?.see(located)
          }
          const speed = verdict.speed
          if (speed) {
            if (speed.implausible) count('implausibleJumps')
            s.longRange.addSpeed(speed, s.agg.vessel(speed.mmsi))
          }
        } catch (err) {
          // Never let one bad sentence or PGN escape into the server.
          log('processing AIS input failed', err)
        }
      }
      const events = app as unknown as EventSource
      for (const event of config.sentenceEvents) {
        const sentences = new Ingest()
        const pgns = new N2kIngest()
        s.ingests.push(sentences, pgns)
        const listener = (input: unknown) =>
          onInput(event, sentences, pgns, input)
        events.on(event, listener)
        s.stops.push(() => events.removeListener(event, listener))
      }

      const self = (path: string, f: (value: unknown) => void) => {
        const unsubscribe = app.streambundle
          .getSelfStream(path as Path)
          .onValue(f)
        // Some hosts return the stream itself rather than an unsubscribe.
        if (typeof unsubscribe === 'function') s.stops.push(unsubscribe)
      }
      self('navigation.position', (pos) => {
        const t = Date.now()
        s.own.update(pos, t)
        s.mode.position(pos, t)
      })
      self('navigation.state', (value) => s.mode.setState(value))

      // Publish just before the end of each interval, so every value lands
      // in the bucket it describes. Intervals divide the hour.
      const intervalMs = config.publishIntervalMinutes * MINUTE_MS
      let delay = intervalMs - (now % intervalMs) - 1000
      if (delay < 0) delay += intervalMs
      const first = setTimeout(() => {
        tick(s)
        const every = setInterval(() => tick(s), intervalMs)
        s.stops.push(() => clearInterval(every))
      }, delay)
      s.stops.push(() => clearTimeout(first))
      const hourly = setInterval(() => hour(s), HOUR_MS)
      s.stops.push(() => clearInterval(hourly))
      if (s.propagation) {
        const minutely = setInterval(() => propagationCheck(s), MINUTE_MS)
        s.stops.push(() => clearInterval(minutely))
      }
      let retry: ReturnType<typeof setTimeout> | undefined
      const scheduleRetry = () => {
        const fast = Date.now() - now < HISTORY_RETRY_FAST_FOR_MS
        retry = setTimeout(
          () => {
            if (!s.history.available) void findHistory(s)
            scheduleRetry()
          },
          fast ? HISTORY_RETRY_FAST_MS : HISTORY_RETRY_MS,
        )
      }
      scheduleRetry()
      s.stops.push(() => clearTimeout(retry))

      if (config.publishOverlay && !providerRegistered) {
        try {
          registerOverlayProvider(
            app as never,
            PLUGIN_ID,
            () => buildManifest(PLUGIN_ID, VERSION),
            () => state?.config.publishOverlay === true,
          )
          providerRegistered = true
        } catch (err) {
          log('registering the plotter overlay failed', err)
        }
      }

      app.setPluginStatus('Started, waiting for AIS data')
    },

    async stop() {
      const s = state
      state = undefined
      if (!s) return
      for (const stop of s.stops) {
        try {
          stop()
        } catch {
          // keep stopping the rest
        }
      }
      // Flush the open state (SPEC 8): coverage file and a last delta.
      try {
        const values = buildValues(s.agg, Date.now())
        if (s.sources) values.push(...s.sources.values())
        values.push(...ratioValue(s))
        publish(app, PLUGIN_ID, values, Date.now())
        // No alert outlives the plugin.
        if (s.propagation) notify(s, false, 'AIS propagation alerts stopped')
      } catch {
        // the server may already be shutting down
      }
      await s.coverage
        .flush()
        .catch((err: unknown) => log('writing coverage failed', err))
      s.longRange.enrich((mmsi) => s.agg.vessel(mmsi))
      await s.longRange
        .flush()
        .catch((err: unknown) => log('writing the long-range log failed', err))
    },

    registerWithRouter(router) {
      registerRoutes(router as unknown as RouterLike, {
        query: () => state?.query,
        sourceQuery: (label) => state?.sourceQueries.get(label),
        sources: () =>
          state
            ? (state.sources?.list ?? []).map((src) => ({
                label: src.label,
                event: src.event,
              }))
            : undefined,
        coverage: () => state?.coverage,
        longRange: () => state?.longRange,
        retentionDays: () => state?.config.coverageRetentionDays,
        status,
        saveSettings,
        propagation: () => {
          const s = state
          if (!s) return undefined
          if (!s.propagation) return { enabled: false }
          return {
            enabled: true,
            ...s.propagation.status(
              s.mode.current(Date.now()),
              s.config.propagationSuppressUnderway,
            ),
          }
        },
        overlaySectors: async () => {
          const s = state
          if (!s) return []
          // One class after the other: history requests go out one at a time.
          const own = s.own.last()
          const out: object[] = []
          for (const cls of SECTOR_CLASSES)
            out.push(
              ...sectorFeatures(
                await s.query.sectors('24h', cls, Date.now()),
                own,
              ),
            )
          return out
        },
      })
    },
  }
  return plugin
}
