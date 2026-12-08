// Plugin options (SPEC section 9). The schema is what the SignalK admin UI
// renders; `resolveConfig` fills defaults and clamps values that would make
// the statistics meaningless.

export interface Config {
  targetExpirySeconds: number
  h3Resolution: number
  coverageDistancePercentile: number
  ownPositionMaxAgeSeconds: number
  coverageRetentionDays: number
  publishIntervalMinutes: number
  publishOverlay: boolean
  sentenceEvents: string[]
  sourceStatistics: boolean
  jumpSpeedLimitKnots: number
  jumpSpeedLimitHighSpeedKnots: number
  jumpSpeedLimitAircraftKnots: number
  skipImplausibleJumps: boolean
  weatherPaths: string[]
  modeDriftRadiusMeters: number
  modeDriftMinutes: number
  propagationAlerts: boolean
  propagationFactor: number
  propagationMinVessels: number
  propagationSustainMinutes: number
  propagationWindowMinutes: number
  propagationNotificationState: NotificationState
  propagationNotificationMethods: NotificationMethod[]
  propagationSuppressUnderway: boolean
}

/** SignalK notification states an alert may raise (SPEC 2.10). */
export const NOTIFICATION_STATES = [
  'alert',
  'warn',
  'alarm',
  'emergency',
] as const
export type NotificationState = (typeof NOTIFICATION_STATES)[number]
export const NOTIFICATION_METHODS = ['visual', 'sound'] as const
export type NotificationMethod = (typeof NOTIFICATION_METHODS)[number]

export const DEFAULT_CONFIG: Config = {
  targetExpirySeconds: 3600,
  h3Resolution: 6,
  coverageDistancePercentile: 99,
  ownPositionMaxAgeSeconds: 60,
  coverageRetentionDays: 14,
  publishIntervalMinutes: 5,
  publishOverlay: true,
  sentenceEvents: ['nmea0183', 'N2KAnalyzerOut'],
  sourceStatistics: false,
  jumpSpeedLimitKnots: 60,
  jumpSpeedLimitHighSpeedKnots: 120,
  jumpSpeedLimitAircraftKnots: 600,
  skipImplausibleJumps: false,
  weatherPaths: [
    'environment.outside.pressure',
    'environment.outside.temperature',
    'environment.outside.relativeHumidity',
    'environment.water.temperature',
  ],
  modeDriftRadiusMeters: 200,
  modeDriftMinutes: 10,
  propagationAlerts: false,
  propagationFactor: 2,
  propagationMinVessels: 3,
  propagationSustainMinutes: 15,
  propagationWindowMinutes: 15,
  propagationNotificationState: 'warn',
  propagationNotificationMethods: ['visual'],
  propagationSuppressUnderway: true,
}

/**
 * Weather paths read at most; eight keep the read to one history request
 * and the series selector short enough for a phone.
 */
export const MAX_WEATHER_PATHS = 8

/** A dotted SignalK path name, without wildcards. */
const PATH_NAME = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/

/** Trimmed, valid and unique weather paths, at most MAX_WEATHER_PATHS. */
export function weatherPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_CONFIG.weatherPaths]
  const out = new Set<string>()
  for (const v of value) {
    if (typeof v !== 'string') continue
    const p = v.trim()
    if (PATH_NAME.test(p)) out.add(p)
    if (out.size === MAX_WEATHER_PATHS) break
  }
  return [...out]
}

/** Divisors of an hour, so every interval ends on the hour too. */
export const PUBLISH_INTERVALS = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60]

/** The allowed interval nearest to the value, or the default. */
function interval(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return PUBLISH_INTERVALS.reduce((best, i) =>
    Math.abs(i - value) < Math.abs(best - value) ? i : best,
  )
}

export const configSchema = {
  type: 'object',
  properties: {
    targetExpirySeconds: {
      type: 'number',
      title: 'Target expiry (seconds)',
      description:
        'A target is dropped from live tracking after this long without a message.',
      default: DEFAULT_CONFIG.targetExpirySeconds,
      minimum: 60,
    },
    h3Resolution: {
      type: 'number',
      title: 'Coverage cell resolution (H3)',
      description:
        'H3 resolution of coverage cells. 5 is about 20 km across (10 km edges), 6 about 7 km (3.7 km edges), 7 about 3 km (1.4 km edges). Finer cells make larger files and overlays.',
      default: DEFAULT_CONFIG.h3Resolution,
      minimum: 3,
      maximum: 8,
    },
    coverageDistancePercentile: {
      type: 'number',
      title: 'Coverage distance percentile cap',
      description:
        'Coverage skips cells with fewer than 3 reports that lie farther than this percentile of the distances in the window, so bogus positions do not inflate the footprint. 100 disables the cap.',
      default: DEFAULT_CONFIG.coverageDistancePercentile,
      minimum: 50,
      maximum: 100,
    },
    ownPositionMaxAgeSeconds: {
      type: 'number',
      title: 'Own position maximum age (seconds)',
      description:
        'Older own positions are treated as unknown; reports received then count toward rates but not toward distance, sectors or coverage.',
      default: DEFAULT_CONFIG.ownPositionMaxAgeSeconds,
      minimum: 1,
    },
    coverageRetentionDays: {
      type: 'number',
      title: 'Coverage retention (days)',
      description:
        'How long the daily coverage cell files are kept. The map and the plotter overlay show up to 7 days.',
      default: DEFAULT_CONFIG.coverageRetentionDays,
      minimum: 1,
    },
    publishIntervalMinutes: {
      type: 'number',
      title: 'Publish interval (minutes)',
      description:
        'How often the statistics paths are published to the server and its history provider. Counters stay exact at any interval; charts read from history are no finer than this. The sector distances are published once an hour regardless. The paths declare a stale data timeout of twice this interval the first time the plugin starts; the server keeps that value, so after choosing a longer interval, raise the timeout of the paths in the Data Browser metadata, or they show as stale between publishes.',
      default: DEFAULT_CONFIG.publishIntervalMinutes,
      enum: PUBLISH_INTERVALS,
    },
    publishOverlay: {
      type: 'boolean',
      title: 'Offer the coverage and sector overlays to chart plotters',
      description:
        'Registers two Plotter Extensions overlays, coverage cells and sectors, for example for Freeboard-SK.',
      default: DEFAULT_CONFIG.publishOverlay,
    },
    sentenceEvents: {
      type: 'array',
      title: 'Server events to read AIS from',
      description:
        'nmea0183 is NMEA 0183 input and N2KAnalyzerOut is NMEA 2000 input, as the server decodes it. Events carrying raw NMEA 0183 sentences also work, such as nmea0183AISout from converter plugins like signalk-n2kais-to-nmea0183, which NMEA 2000 input no longer needs. If the same receiver reaches two of these events, every message counts twice.',
      items: { type: 'string' },
      uniqueItems: true,
      default: DEFAULT_CONFIG.sentenceEvents,
    },
    sourceStatistics: {
      type: 'boolean',
      title: 'Statistics per server event',
      description:
        'Also count messages, positions, distances and message health for each server event above, to compare antennas or receivers. Each event adds 43 counter paths at every publish interval, about 12,000 history rows a day at 5 minutes, so with two events the history load about doubles.',
      default: DEFAULT_CONFIG.sourceStatistics,
    },
    jumpSpeedLimitKnots: {
      type: 'number',
      title: 'Implausible jump speed (knots)',
      description:
        'A position that implies a faster speed from the previous one counts as an implausible jump in the message health figures.',
      default: DEFAULT_CONFIG.jumpSpeedLimitKnots,
      minimum: 10,
    },
    jumpSpeedLimitHighSpeedKnots: {
      type: 'number',
      title: 'Implausible jump speed, high-speed and WIG craft (knots)',
      description:
        'The same for ship types 40 to 49 (high-speed craft, such as hovercraft ferries) and 20 to 29 (wing in ground craft).',
      default: DEFAULT_CONFIG.jumpSpeedLimitHighSpeedKnots,
      minimum: 10,
    },
    jumpSpeedLimitAircraftKnots: {
      type: 'number',
      title: 'Implausible jump speed, SAR aircraft (knots)',
      description: 'The same for SAR aircraft (message 9).',
      default: DEFAULT_CONFIG.jumpSpeedLimitAircraftKnots,
      minimum: 10,
    },
    skipImplausibleJumps: {
      type: 'boolean',
      title: 'Leave implausible jumps out of distance and the long-range log',
      description:
        "A position counted as an implausible jump still counts as a message and a position, but not toward distance, sectors, coverage, the long-range log or propagation alerts. One bogus position is two jumps, out and back, so the real position after it is left out too. A vessel's first position is never a jump.",
      default: DEFAULT_CONFIG.skipImplausibleJumps,
    },
    weatherPaths: {
      type: 'array',
      title: 'Weather paths for range vs weather',
      description: `Numeric paths of this vessel to chart against the reception range, read back from the history provider as hourly averages. The provider must record them. At most ${MAX_WEATHER_PATHS}; wildcards are not accepted.`,
      items: { type: 'string' },
      uniqueItems: true,
      maxItems: MAX_WEATHER_PATHS,
      default: DEFAULT_CONFIG.weatherPaths,
    },
    modeDriftRadiusMeters: {
      type: 'number',
      title: 'Stationary drift radius (metres)',
      description:
        'Without a navigation.state, the vessel counts as stationary while its own position stays within this distance for the drift time below, and as underway once it leaves. The default allows for a boat swinging at anchor. Coverage cells are kept per mode.',
      default: DEFAULT_CONFIG.modeDriftRadiusMeters,
      minimum: 50,
      maximum: 2000,
    },
    modeDriftMinutes: {
      type: 'number',
      title: 'Stationary drift time (minutes)',
      description:
        'How long the own position must stay within the drift radius to count as stationary.',
      default: DEFAULT_CONFIG.modeDriftMinutes,
      minimum: 2,
      maximum: 60,
    },
    propagationAlerts: {
      type: 'boolean',
      title: 'Propagation alerts',
      description:
        'Raise a notification while the reception range is well above normal, as in a tropospheric ducting opening. Normal is the median hourly p99 distance of the last 7 days, so alerts start once 24 hours with at least 20 reports are known. Adds one path, propagation.ratio.',
      default: DEFAULT_CONFIG.propagationAlerts,
    },
    propagationFactor: {
      type: 'number',
      title: 'Propagation alert: range factor',
      description:
        'The p99 distance of the recent window must be at least this many times the normal p99.',
      default: DEFAULT_CONFIG.propagationFactor,
      minimum: 1.2,
      maximum: 10,
    },
    propagationMinVessels: {
      type: 'number',
      title: 'Propagation alert: vessels beyond normal',
      description:
        'At least this many vessels must have been received beyond the normal p99 distance in the recent window, so one bogus position cannot raise the alert.',
      default: DEFAULT_CONFIG.propagationMinVessels,
      minimum: 1,
      maximum: 50,
    },
    propagationSustainMinutes: {
      type: 'number',
      title: 'Propagation alert: duration (minutes)',
      description:
        'Both conditions must hold this long before the alert is raised, and fail this long before it clears.',
      default: DEFAULT_CONFIG.propagationSustainMinutes,
      minimum: 1,
      maximum: 60,
    },
    propagationWindowMinutes: {
      type: 'number',
      title: 'Propagation alert: recent window (minutes)',
      description:
        'The recent p99 distance and the vessels beyond normal are taken over this many minutes.',
      default: DEFAULT_CONFIG.propagationWindowMinutes,
      minimum: 5,
      maximum: 60,
    },
    propagationNotificationState: {
      type: 'string',
      title: 'Propagation alert: notification state',
      description:
        'The SignalK notification state the alert is raised with; displays rank alarm and emergency above warn and alert.',
      default: DEFAULT_CONFIG.propagationNotificationState,
      enum: [...NOTIFICATION_STATES],
    },
    propagationNotificationMethods: {
      type: 'array',
      title: 'Propagation alert: notification methods',
      description:
        'How displays should present the alert. Visual alone asks them to stay silent.',
      items: { type: 'string', enum: [...NOTIFICATION_METHODS] },
      uniqueItems: true,
      default: DEFAULT_CONFIG.propagationNotificationMethods,
    },
    propagationSuppressUnderway: {
      type: 'boolean',
      title: 'Propagation alert: quiet while underway',
      description:
        'No alert while the vessel is underway, when range changes with the position anyway. While the mode is unknown, alerts are not held back.',
      default: DEFAULT_CONFIG.propagationSuppressUnderway,
    },
  },
}

/**
 * The order of the options in the server's config form, grouped as the
 * README's configuration table: AIS input, publishing, coverage, vessel
 * mode, message health, weather, propagation alerts. Every option appears
 * exactly once.
 */
export const CONFIG_ORDER: (keyof Config)[] = [
  'sentenceEvents',
  'sourceStatistics',
  'ownPositionMaxAgeSeconds',
  'targetExpirySeconds',
  'publishIntervalMinutes',
  'publishOverlay',
  'h3Resolution',
  'coverageDistancePercentile',
  'coverageRetentionDays',
  'modeDriftRadiusMeters',
  'modeDriftMinutes',
  'jumpSpeedLimitKnots',
  'jumpSpeedLimitHighSpeedKnots',
  'jumpSpeedLimitAircraftKnots',
  'skipImplausibleJumps',
  'weatherPaths',
  'propagationAlerts',
  'propagationFactor',
  'propagationMinVessels',
  'propagationSustainMinutes',
  'propagationWindowMinutes',
  'propagationNotificationState',
  'propagationNotificationMethods',
  'propagationSuppressUnderway',
]

/** How the server's admin UI renders the config form. */
export const configUiSchema = { 'ui:order': CONFIG_ORDER }

function num(
  value: unknown,
  fallback: number,
  min: number,
  max = Infinity,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function resolveConfig(options: unknown): Config {
  const o = (options && typeof options === 'object' ? options : {}) as Record<
    string,
    unknown
  >
  const d = DEFAULT_CONFIG
  return {
    targetExpirySeconds: num(o.targetExpirySeconds, d.targetExpirySeconds, 60),
    h3Resolution: Math.round(num(o.h3Resolution, d.h3Resolution, 3, 8)),
    coverageDistancePercentile: num(
      o.coverageDistancePercentile,
      d.coverageDistancePercentile,
      50,
      100,
    ),
    ownPositionMaxAgeSeconds: num(
      o.ownPositionMaxAgeSeconds,
      d.ownPositionMaxAgeSeconds,
      1,
    ),
    coverageRetentionDays: Math.round(
      num(o.coverageRetentionDays, d.coverageRetentionDays, 1),
    ),
    publishIntervalMinutes: interval(
      o.publishIntervalMinutes,
      d.publishIntervalMinutes,
    ),
    publishOverlay:
      typeof o.publishOverlay === 'boolean'
        ? o.publishOverlay
        : d.publishOverlay,
    sentenceEvents: Array.isArray(o.sentenceEvents)
      ? [
          ...new Set(
            o.sentenceEvents
              .filter((e): e is string => typeof e === 'string')
              .map((e) => e.trim())
              .filter((e) => e !== ''),
          ),
        ]
      : [...d.sentenceEvents],
    sourceStatistics:
      typeof o.sourceStatistics === 'boolean'
        ? o.sourceStatistics
        : d.sourceStatistics,
    jumpSpeedLimitKnots: num(o.jumpSpeedLimitKnots, d.jumpSpeedLimitKnots, 10),
    jumpSpeedLimitHighSpeedKnots: num(
      o.jumpSpeedLimitHighSpeedKnots,
      d.jumpSpeedLimitHighSpeedKnots,
      10,
    ),
    jumpSpeedLimitAircraftKnots: num(
      o.jumpSpeedLimitAircraftKnots,
      d.jumpSpeedLimitAircraftKnots,
      10,
    ),
    weatherPaths: weatherPaths(o.weatherPaths),
    modeDriftRadiusMeters: num(
      o.modeDriftRadiusMeters,
      d.modeDriftRadiusMeters,
      50,
      2000,
    ),
    modeDriftMinutes: num(o.modeDriftMinutes, d.modeDriftMinutes, 2, 60),
    propagationAlerts:
      typeof o.propagationAlerts === 'boolean'
        ? o.propagationAlerts
        : d.propagationAlerts,
    propagationFactor: num(o.propagationFactor, d.propagationFactor, 1.2, 10),
    propagationMinVessels: Math.round(
      num(o.propagationMinVessels, d.propagationMinVessels, 1, 50),
    ),
    propagationSustainMinutes: Math.round(
      num(o.propagationSustainMinutes, d.propagationSustainMinutes, 1, 60),
    ),
    propagationWindowMinutes: Math.round(
      num(o.propagationWindowMinutes, d.propagationWindowMinutes, 5, 60),
    ),
    propagationNotificationState: (
      NOTIFICATION_STATES as readonly unknown[]
    ).includes(o.propagationNotificationState)
      ? (o.propagationNotificationState as NotificationState)
      : d.propagationNotificationState,
    propagationNotificationMethods: Array.isArray(
      o.propagationNotificationMethods,
    )
      ? NOTIFICATION_METHODS.filter((m) =>
          (o.propagationNotificationMethods as unknown[]).includes(m),
        )
      : [...d.propagationNotificationMethods],
    skipImplausibleJumps:
      typeof o.skipImplausibleJumps === 'boolean'
        ? o.skipImplausibleJumps
        : d.skipImplausibleJumps,
    propagationSuppressUnderway:
      typeof o.propagationSuppressUnderway === 'boolean'
        ? o.propagationSuppressUnderway
        : d.propagationSuppressUnderway,
  }
}

/**
 * Options the web app may change while the user watches the result, and
 * save for users with write access (SPEC 6.1, 9). Every other option stays
 * in the server's config form. Each key needs `minimum` and `maximum` in
 * the schema, which bound what the web app sends.
 */
export const LIVE_SETTINGS = [
  'coverageDistancePercentile',
  'propagationFactor',
  'propagationMinVessels',
  'propagationSustainMinutes',
] as const
export type LiveSetting = (typeof LIVE_SETTINGS)[number]
export type LiveSettings = Pick<Config, LiveSetting>

export class InvalidSettings extends Error {}

/** Schema bounds of a live setting. */
export function liveBounds(key: LiveSetting): { min: number; max: number } {
  const p = configSchema.properties[key] as { minimum: number; maximum: number }
  return { min: p.minimum, max: p.maximum }
}

/**
 * Validates a set of live settings sent by the web app. Unknown keys,
 * wrong types and values out of the schema bounds are rejected rather than
 * clamped, so a save never stores something other than what was asked.
 */
export function parseLiveSettings(body: unknown): Partial<LiveSettings> {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new InvalidSettings('settings must be a JSON object')
  const out: Partial<LiveSettings> = {}
  for (const [key, value] of Object.entries(body)) {
    if (!(LIVE_SETTINGS as readonly string[]).includes(key))
      throw new InvalidSettings(
        `${key} cannot be changed here; live settings are ${LIVE_SETTINGS.join(', ')}`,
      )
    const k = key as LiveSetting
    const { min, max } = liveBounds(k)
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new InvalidSettings(`${key} must be a number`)
    if (value < min || value > max)
      throw new InvalidSettings(`${key} must be from ${min} to ${max}`)
    out[k] = value
  }
  if (Object.keys(out).length === 0)
    throw new InvalidSettings('no settings given')
  return out
}

export function pickLive(config: Config): LiveSettings {
  return Object.fromEntries(
    LIVE_SETTINGS.map((k) => [k, config[k]]),
  ) as LiveSettings
}
