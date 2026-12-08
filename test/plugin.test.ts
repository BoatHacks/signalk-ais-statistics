import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { destination } from '../src/geo'
import { PROPAGATION_NOTIFICATION_PATH, paths } from '../src/paths'
import { PLUGIN_ID, createPlugin } from '../src/plugin'
import { asOwn, classA, classB, OWN, staticA } from './fixtures/ais'
import { fakeApp } from './fixtures/app'
import { classAPgn, staticAPgn } from './fixtures/n2k'
import { FakeHistory } from './fixtures/history'
import { fakeRouter } from './fixtures/router'

const T0 = Date.UTC(2030, 0, 1, 12, 0, 30)

function sentenceAt(mmsi: number, bearing: number, nm: number, b = false) {
  const p = destination(OWN, bearing, nm)
  return b ? classB(mmsi, p.lat, p.lon) : classA(mmsi, p.lat, p.lon)
}

describe('plugin', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'setInterval',
        'clearTimeout',
        'clearInterval',
      ],
    })
    vi.setSystemTime(T0)
  })
  afterEach(() => vi.useRealTimers())

  it('ingests sentences, publishes every interval and serves routes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ais-plugin-'))
    const f = fakeApp(dir, new FakeHistory())
    const plugin = createPlugin(f.app as never)
    const r = fakeRouter()
    plugin.registerWithRouter!(r.router as never)
    await plugin.start({}, () => undefined)

    f.position(OWN.lat, OWN.lon)
    f.app.emit('nmea0183', sentenceAt(999000001, 50, 12))
    f.app.emit('nmea0183', sentenceAt(999000002, 205, 25, true))
    f.app.emit('nmea0183', asOwn(sentenceAt(999000003, 0, 1)))
    f.app.emit('nmea0183', '!AIVDM,garbage')
    f.app.emit('nmea0183', 42)

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(f.deltas.length).toBe(1)
    expect(f.deltas[0]!.id).toBe(PLUGIN_ID)
    const values = new Map(
      f.deltas[0]!.delta.updates[0]!.values.map((v) => [v.path, v.value]),
    )
    expect(values.get(paths.messagesTotal)).toBe(2)
    expect(values.get(paths.positionsClassB)).toBe(1)
    expect(values.get(paths.coverageCellsToday)).toBe(2)
    expect(values.get(paths.distanceMax)).toBeCloseTo(25 * 1852, -1)
    expect(f.metadata.get(paths.distanceMax)?.units).toBe('m')
    expect(f.metadata.get(paths.distanceMax)?.timeout).toBe(600)
    expect(f.metadata.get(paths.messagesTotal)?.timeout).toBe(600)
    expect(f.metadata.get(paths.sectorP99(0, 'a'))?.timeout).toBe(7200)

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(f.deltas.length).toBe(2)

    const status = (await r.call('/status')).body as Record<string, unknown>
    expect(status).toMatchObject({
      running: true,
      noData: false,
      trackedTargets: 2,
      ownSentencesSkipped: 1,
      historyAvailable: true,
    })
    const summary = (await r.call('/summary', { window: '1h' })).body as {
      messages: number
    }
    expect(summary.messages).toBe(2)
    type Overlay = { features: { properties: { kind: string } }[] }
    const kinds = async (path: string) =>
      ((await r.call(path)).body as Overlay).features.map(
        (x) => x.properties.kind,
      )
    expect(await kinds('/overlay/cells.geojson')).toEqual(['cell', 'cell'])
    // One report per sector is too sparse for a sector wedge.
    expect(await kinds('/overlay/sectors.geojson')).not.toContain('sector')

    await plugin.stop()
    expect(f.app.listenerCount('nmea0183')).toBe(0)
    expect(f.positionListeners.size).toBe(0)
    expect((await readdir(dir)).sort()).toEqual([
      'coverage-2030-01-01.json',
      'longrange-2030-01-01.json',
    ])
    expect((await r.call('/summary')).status).toBe(503)
    expect(f.errors).toEqual([])
  })

  it('files coverage under the own vessel mode at reception', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ais-plugin-'))
    const f = fakeApp(dir)
    const plugin = createPlugin(f.app as never)
    const r = fakeRouter()
    plugin.registerWithRouter!(r.router as never)
    await plugin.start({}, () => undefined)
    type Cov = { cells: number }
    const cells = async (mode: string) =>
      ((await r.call('/coverage', { mode })).body as Cov).cells

    f.position(OWN.lat, OWN.lon)
    expect((await r.call('/status')).body).toMatchObject({
      mode: 'unknown',
      modeSource: null,
    })
    f.app.emit('nmea0183', sentenceAt(999000001, 50, 12))
    f.navState('moored')
    expect((await r.call('/status')).body).toMatchObject({
      mode: 'stationary',
      modeSource: 'state',
    })
    f.app.emit('nmea0183', sentenceAt(999000002, 150, 12))
    f.navState('sailing')
    f.app.emit('nmea0183', sentenceAt(999000003, 250, 12))
    f.app.emit('nmea0183', sentenceAt(999000004, 320, 12))
    expect(await cells('all')).toBe(4)
    expect(await cells('stationary')).toBe(1)
    expect(await cells('underway')).toBe(2)

    // Without a state, ten minutes in one place make it stationary by drift.
    f.navState('default')
    for (let i = 0; i < 11 * 60; i++) {
      await vi.advanceTimersByTimeAsync(1000)
      f.position(OWN.lat, OWN.lon)
    }
    expect((await r.call('/status')).body).toMatchObject({
      mode: 'stationary',
      modeSource: 'drift',
    })

    await plugin.stop()
    expect(f.selfListeners.get('navigation.state')?.size).toBe(0)
  })

  it('sets stale timeouts from the configured publish interval (#48)', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    await plugin.start({ publishIntervalMinutes: 15 }, () => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.metadata.get(paths.messagesTotal)?.timeout).toBe(1800)
    expect(f.metadata.get(paths.distanceP99)?.timeout).toBe(1800)
    expect(f.metadata.get(paths.sectorCount(5, 'b'))?.timeout).toBe(7200)
    await plugin.stop()
  })

  it('saves live settings into the stored config and applies them', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const options = {
      publishIntervalMinutes: 10,
      coverageDistancePercentile: 99,
      sentenceEvents: ['nmea0183'],
      someFutureOption: 'kept',
    }
    f.stored.configuration = options
    const plugin = createPlugin(f.app as never)
    const r = fakeRouter()
    plugin.registerWithRouter!(r.router as never)
    await plugin.start(options, () => undefined)
    const res = await r.post('/settings', { coverageDistancePercentile: 95 })
    expect(res).toMatchObject({
      status: 200,
      body: { settings: { coverageDistancePercentile: 95 } },
    })
    // Merged, not replaced: the server stores the whole object it is given.
    expect(f.saves).toEqual([{ ...options, coverageDistancePercentile: 95 }])
    const status = (await r.call('/status')).body as {
      config: Record<string, unknown>
    }
    expect(status.config).toMatchObject({
      coverageDistancePercentile: 95,
      publishIntervalMinutes: 10,
    })
    await plugin.stop()
  })

  it('counts AIS from NMEA 2000 by default', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    const r = fakeRouter()
    plugin.registerWithRouter!(r.router as never)
    await plugin.start({}, () => undefined)
    f.position(OWN.lat, OWN.lon)
    const p = destination(OWN, 90, 10)
    f.app.emit('N2KAnalyzerOut', classAPgn(999000001, p.lat, p.lon))
    f.app.emit('N2KAnalyzerOut', staticAPgn(999000001, 'Tanker'))
    f.app.emit(
      'N2KAnalyzerOut',
      classAPgn(999000002, p.lat, p.lon, 'Channel A VDL transmission'),
    )
    f.app.emit('N2KAnalyzerOut', { pgn: 127250, fields: {} })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    const values = new Map(
      f.deltas[0]!.delta.updates[0]!.values.map((v) => [v.path, v.value]),
    )
    expect(values.get(paths.messagesTotal)).toBe(2)
    expect(values.get(paths.distanceMax)).toBeCloseTo(10 * 1852, -1)
    expect((await r.call('/status')).body).toMatchObject({
      sentences: 3,
      ownSentencesSkipped: 1,
      decodeErrors: 0,
    })
    await plugin.stop()
    expect(f.app.listenerCount('N2KAnalyzerOut')).toBe(0)
  })

  it('also counts AIS from nmea0183AISout, decoding each source apart', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    const r = fakeRouter()
    plugin.registerWithRouter!(r.router as never)
    await plugin.start(
      { sentenceEvents: ['nmea0183', 'nmea0183AISout'] },
      () => undefined,
    )
    f.app.emit('nmea0183AISout', sentenceAt(999000001, 50, 12))
    // The same multipart message on both events, interleaved.
    const [a1, a2] = staticA(999000002, 70)
    f.app.emit('nmea0183', a1)
    f.app.emit('nmea0183AISout', a1)
    f.app.emit('nmea0183', a2)
    f.app.emit('nmea0183AISout', a2)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    const values = new Map(
      f.deltas[0]!.delta.updates[0]!.values.map((v) => [v.path, v.value]),
    )
    expect(values.get(paths.messagesTotal)).toBe(3)
    expect((await r.call('/status')).body).toMatchObject({
      sentences: 5,
      decodeErrors: 0,
    })
    await plugin.stop()
    expect(f.app.listenerCount('nmea0183')).toBe(0)
    expect(f.app.listenerCount('nmea0183AISout')).toBe(0)
  })

  it('counts message health across events and keeps every message', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    const r = fakeRouter()
    plugin.registerWithRouter!(r.router as never)
    await plugin.start({}, () => undefined)
    f.position(OWN.lat, OWN.lon)
    const p = destination(OWN, 90, 10)
    // One receiver reaching both default events: a cross-event copy.
    f.app.emit('nmea0183', classA(999000001, p.lat, p.lon))
    f.app.emit('N2KAnalyzerOut', classAPgn(999000001, p.lat, p.lon))
    // The same sentence twice on one event.
    f.app.emit('nmea0183', classA(999000002, p.lat, p.lon))
    f.app.emit('nmea0183', classA(999000002, p.lat, p.lon))
    f.app.emit('nmea0183', '!AIVDM,1,1,,A,13u?etPv2;0n:dDPwUM1U1Cb069D,0*00')
    f.app.emit('nmea0183', classA(999000003, undefined, undefined))
    // A vessel 50 nm away ten seconds later.
    vi.advanceTimersByTime(10_000)
    const q = destination(OWN, 90, 60)
    f.app.emit('nmea0183', classA(999000002, q.lat, q.lon))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    const values = new Map(
      f.deltas[0]!.delta.updates[0]!.values.map((v) => [v.path, v.value]),
    )
    expect(values.get(paths.messagesTotal)).toBe(6)
    expect(values.get(paths.healthDuplicatesCrossEvent)).toBe(1)
    expect(values.get(paths.healthDuplicates)).toBe(1)
    expect(values.get(paths.healthDecodeErrors)).toBe(1)
    expect(values.get(paths.healthPositionInvalid)).toBe(1)
    expect(values.get(paths.healthImplausibleJumps)).toBe(1)
    expect(values.get(paths.healthNoOwnPosition)).toBe(0)
    const lr = (await r.call('/longrange', { window: '24h' })).body as {
      fastest: unknown[]
      implausibleJumps: { mmsi: string; implausible: boolean }[]
    }
    expect(lr.fastest).toEqual([])
    expect(lr.implausibleJumps).toMatchObject([
      { mmsi: '999000002', implausible: true },
    ])
    const summary = (await r.call('/summary', { window: '1h' })).body as {
      health: { received: number }
    }
    expect(summary.health.received).toBe(7)
    await plugin.stop()
  })

  describe('bogus positions (#44)', () => {
    // An own position well away from the equator, so latitude 0 is a glitch.
    const NORTH = { lat: 40, lon: -30 }

    async function started(options: Record<string, unknown> = {}) {
      const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
      const plugin = createPlugin(f.app as never)
      const r = fakeRouter()
      plugin.registerWithRouter!(r.router as never)
      await plugin.start(options, () => undefined)
      f.position(NORTH.lat, NORTH.lon)
      return { f, plugin, r }
    }

    function sendAt(
      f: Awaited<ReturnType<typeof started>>['f'],
      mmsi: number,
      nm: number,
    ) {
      const p = destination(NORTH, 90, nm)
      f.app.emit('nmea0183', classA(mmsi, p.lat, p.lon))
    }

    async function published(f: Awaited<ReturnType<typeof started>>['f']) {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      return new Map(
        f.deltas[0]!.delta.updates[0]!.values.map((v) => [v.path, v.value]),
      )
    }

    async function longRange(r: ReturnType<typeof fakeRouter>) {
      return (await r.call('/longrange', { window: '24h' })).body as {
        entries: { mmsi: string; distanceM: number }[]
        implausibleJumps: { mmsi: string }[]
      }
    }

    it('counts latitude 0 as an invalid position and not as a jump', async () => {
      const { f, plugin, r } = await started()
      sendAt(f, 999000011, 10)
      vi.advanceTimersByTime(10_000)
      const p = destination(NORTH, 90, 10)
      f.app.emit('nmea0183', classA(999000011, 0, p.lon))
      vi.advanceTimersByTime(10_000)
      sendAt(f, 999000011, 10.01)
      const values = await published(f)
      expect(values.get(paths.messagesTotal)).toBe(3)
      expect(values.get(paths.positionsClassA)).toBe(3)
      expect(values.get(paths.healthPositionInvalid)).toBe(1)
      expect(values.get(paths.healthImplausibleJumps)).toBe(0)
      expect(values.get(paths.distanceMax)).toBeCloseTo(10.01 * 1852, -1)
      const lr = await longRange(r)
      expect(lr.implausibleJumps).toEqual([])
      expect(lr.entries.map((e) => e.mmsi)).toEqual(['999000011'])
      expect(lr.entries[0]!.distanceM).toBeLessThan(20 * 1852)
      await plugin.stop()
    })

    it('leaves implausible jumps out of distance and the long-range log', async () => {
      const { f, plugin, r } = await started({ skipImplausibleJumps: true })
      sendAt(f, 999000012, 10)
      vi.advanceTimersByTime(10_000)
      sendAt(f, 999000012, 2000)
      vi.advanceTimersByTime(10_000)
      sendAt(f, 999000012, 10.01)
      const values = await published(f)
      expect(values.get(paths.messagesTotal)).toBe(3)
      expect(values.get(paths.positionsClassA)).toBe(3)
      // Out and back: two jumps, and the real report after the glitch is
      // left out too.
      expect(values.get(paths.healthImplausibleJumps)).toBe(2)
      expect(values.get(paths.healthPositionInvalid)).toBe(0)
      expect(values.get(paths.distanceMax)).toBeCloseTo(10 * 1852, -1)
      const lr = await longRange(r)
      expect(lr.entries).toHaveLength(1)
      expect(lr.entries[0]!.distanceM).toBeLessThan(20 * 1852)
      expect(lr.implausibleJumps.map((e) => e.mmsi)).toEqual(['999000012'])
      await plugin.stop()
    })

    it('keeps implausible jumps in distance with the setting off, the default', async () => {
      const { f, plugin, r } = await started()
      sendAt(f, 999000013, 10)
      vi.advanceTimersByTime(10_000)
      sendAt(f, 999000013, 2000)
      const values = await published(f)
      expect(values.get(paths.healthImplausibleJumps)).toBe(1)
      expect(values.get(paths.distanceMax)).toBeCloseTo(2000 * 1852, -3)
      const lr = await longRange(r)
      expect(lr.entries[0]!.distanceM).toBeCloseTo(2000 * 1852, -3)
      await plugin.stop()
    })
  })

  it('listens only on the configured sentence events', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    await plugin.start({ sentenceEvents: ['myAisOut'] }, () => undefined)
    expect(f.app.listenerCount('nmea0183')).toBe(0)
    expect(f.app.listenerCount('nmea0183AISout')).toBe(0)
    f.app.emit('nmea0183', sentenceAt(999000001, 50, 12))
    f.app.emit('myAisOut', sentenceAt(999000002, 50, 12))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    const values = new Map(
      f.deltas[0]!.delta.updates[0]!.values.map((v) => [v.path, v.value]),
    )
    expect(values.get(paths.messagesTotal)).toBe(1)
    await plugin.stop()
    expect(f.app.listenerCount('myAisOut')).toBe(0)
  })

  it('starts and stops in an app shaped like the registry harness', async () => {
    // The registry's shim: no-op events, a stream whose onValue returns the
    // bus rather than an unsubscribe function, no History API, and no call
    // to registerWithRouter.
    const dir = await mkdtemp(join(tmpdir(), 'ais-plugin-'))
    const errors: string[] = []
    const bus = { onValue: () => bus }
    const app = {
      on: () => undefined,
      removeListener: () => undefined,
      streambundle: { getSelfStream: () => bus },
      handleMessage: () => undefined,
      getDataDirPath: () => dir,
      registerResourceProvider: () => undefined,
      setPluginStatus: () => undefined,
      setPluginError: (s: string) => errors.push(s),
      error: (s: string) => errors.push(s),
      debug: () => undefined,
    }
    const plugin = createPlugin(app as never)
    expect(typeof plugin.schema).toBe('function')
    await plugin.start({}, () => undefined)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await plugin.stop()
    expect(errors).toEqual([])
  })

  it('publishes every 5 minutes, with sector paths once an hour', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    await plugin.start({}, () => undefined)
    const hasSectors = (i: number) =>
      f.deltas[i]!.delta.updates[0]!.values.some((v) =>
        v.path.includes('.sectors.'),
      )
    // T0 is 12:00:30; ticks fall at 12:04:59, 12:09:59 ... 12:59:59.
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(f.deltas).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.deltas).toHaveLength(1)
    expect(hasSectors(0)).toBe(true)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(f.deltas).toHaveLength(2)
    expect(hasSectors(1)).toBe(false)
    await vi.advanceTimersByTimeAsync(50 * 60_000)
    expect(f.deltas).toHaveLength(12)
    expect(hasSectors(10)).toBe(false)
    // The tick that closes the hour carries them again.
    expect(hasSectors(11)).toBe(true)
    await plugin.stop()
  })

  it('publishes at the configured interval', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    await plugin.start({ publishIntervalMinutes: 1 }, () => undefined)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(f.deltas).toHaveLength(3)
    await plugin.stop()
  })

  it('counts reports without own position toward rates only', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    await plugin.start({}, () => undefined)
    f.app.emit('nmea0183', sentenceAt(999000001, 50, 12))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    const values = new Map(
      f.deltas[0]!.delta.updates[0]!.values.map((v) => [v.path, v.value]),
    )
    expect(values.get(paths.positionsClassA)).toBe(1)
    expect(values.has(paths.distanceP99)).toBe(false)
    expect(values.get(paths.coverageCellsToday)).toBe(0)
    await plugin.stop()
  })

  it('finds a history provider that registers after the plugin starts', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    let ready = false
    const history = new FakeHistory()
    ;(f.app as Record<string, unknown>).getHistoryApi = () =>
      ready ? Promise.resolve(history) : Promise.reject(new Error('none'))
    const plugin = createPlugin(f.app as never)
    const r = fakeRouter()
    plugin.registerWithRouter!(r.router as never)
    await plugin.start({}, () => undefined)
    await vi.advanceTimersByTimeAsync(1000)
    expect((await r.call('/status')).body).toMatchObject({
      historyAvailable: false,
    })
    ready = true
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await r.call('/status')).body).toMatchObject({
      historyAvailable: true,
    })
    await plugin.stop()
  })

  it('serves the overlay manifest only while running', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    await plugin.start({}, () => undefined)
    expect(f.providers).toHaveLength(1)
    const p = f.providers[0]!
    expect(p.type).toBe('plotterExtensions')
    const list = (await p.methods.listResources!()) as Record<string, unknown>
    expect(Object.keys(list)).toEqual([PLUGIN_ID])
    await expect(p.methods.setResource!()).rejects.toThrow()
    await plugin.stop()
    expect(await p.methods.listResources!()).toEqual({})
    await expect(p.methods.getResource!(PLUGIN_ID)).rejects.toThrow()
    // A restart does not register a second provider.
    await plugin.start({}, () => undefined)
    expect(f.providers).toHaveLength(1)
    await plugin.stop()
  })

  it('does not offer the overlay when disabled', async () => {
    const f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
    const plugin = createPlugin(f.app as never)
    await plugin.start({ publishOverlay: false }, () => undefined)
    expect(f.providers).toHaveLength(0)
    await plugin.stop()
  })

  it('has a config schema with defaults', () => {
    const plugin = createPlugin({} as never)
    const schema = (plugin.schema as () => { properties: object })()
    expect(Object.keys(schema.properties)).toContain('h3Resolution')
  })

  describe('propagation alerts', () => {
    type Delta = (typeof f.deltas)[number]
    let f: ReturnType<typeof fakeApp>
    const notifications = (deltas: Delta[]) =>
      deltas
        .flatMap((d) => d.delta.updates.flatMap((u) => u.values))
        .filter((v) => v.path === PROPAGATION_NOTIFICATION_PATH)
        .map((v) => v.value as unknown as { state: string; method: string[] })

    /** A minute of reports: `near` senders at 10 nm, `far` at 40 nm. */
    function minute(near: number, far: number) {
      f.position(OWN.lat, OWN.lon)
      for (let i = 0; i < near; i++)
        f.app.emit('nmea0183', sentenceAt(999000000 + i, 200, 10))
      for (let i = 0; i < far; i++)
        f.app.emit('nmea0183', sentenceAt(999100000 + i, 40, 40))
    }

    async function minutes(n: number, near: number, far: number) {
      for (let m = 0; m < n; m++) {
        minute(near, far)
        await vi.advanceTimersByTimeAsync(60_000)
      }
    }

    it('publishes nothing while off, the default', async () => {
      f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
      const plugin = createPlugin(f.app as never)
      const r = fakeRouter()
      plugin.registerWithRouter!(r.router as never)
      await plugin.start({}, () => undefined)
      await minutes(10, 25, 5)
      await plugin.stop()
      expect(notifications(f.deltas)).toEqual([])
      const all = f.deltas.flatMap((d) =>
        d.delta.updates.flatMap((u) => u.values.map((v) => v.path)),
      )
      expect(all).not.toContain(paths.propagationRatio)
    })

    it('learns the normal range live, alerts, holds back while underway and clears on stop', async () => {
      f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
      const plugin = createPlugin(f.app as never)
      const r = fakeRouter()
      plugin.registerWithRouter!(r.router as never)
      await plugin.start(
        {
          propagationAlerts: true,
          propagationNotificationState: 'alarm',
          sentenceEvents: ['nmea0183'],
        },
        () => undefined,
      )
      type P = { enabled: boolean; state: string; baselineHours: number }
      // 25 hours of near reports, one per sender and minute; no history.
      for (let h = 0; h < 25; h++) await minutes(60, 1, 0)
      const learnt = (await r.call('/propagation')).body as P
      expect(learnt).toMatchObject({ enabled: true, state: 'normal' })
      expect(learnt.baselineHours).toBeGreaterThanOrEqual(24)
      expect(notifications(f.deltas)).toEqual([])

      await minutes(17, 25, 5)
      expect(notifications(f.deltas)).toEqual([
        expect.objectContaining({ state: 'alarm', method: ['visual'] }),
      ])
      const ratios = f.deltas
        .flatMap((d) => d.delta.updates.flatMap((u) => u.values))
        .filter((v) => v.path === paths.propagationRatio)
      expect(ratios.at(-1)!.value).toBeGreaterThanOrEqual(2)
      expect(f.metadata.get(paths.propagationRatio)?.units).toBe('ratio')

      // Underway holds the alert back; stationary brings it back.
      f.navState('sailing')
      await minutes(1, 25, 5)
      expect(notifications(f.deltas).at(-1)).toMatchObject({ state: 'normal' })
      expect(((await r.call('/propagation')).body as P).state).toBe(
        'suppressed',
      )
      f.navState('moored')
      await minutes(1, 25, 5)
      expect(notifications(f.deltas).at(-1)).toMatchObject({ state: 'alarm' })

      await plugin.stop()
      expect(notifications(f.deltas).at(-1)).toMatchObject({
        state: 'normal',
        method: [],
      })
    })

    it('applies saved alert settings to the running detector', async () => {
      f = fakeApp(await mkdtemp(join(tmpdir(), 'ais-plugin-')))
      const plugin = createPlugin(f.app as never)
      const r = fakeRouter()
      plugin.registerWithRouter!(r.router as never)
      await plugin.start({ propagationAlerts: true }, () => undefined)
      const res = await r.post('/settings', {
        propagationFactor: 3,
        propagationMinVessels: 5,
        propagationSustainMinutes: 30,
      })
      expect(res.status).toBe(200)
      const p = (await r.call('/propagation')).body as {
        rule: Record<string, number>
      }
      expect(p.rule).toEqual({
        factor: 3,
        minVessels: 5,
        sustainMinutes: 30,
        windowMinutes: 15,
      })
      await plugin.stop()
    })
  })
})
