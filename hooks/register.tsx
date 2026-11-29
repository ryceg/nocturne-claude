import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register, ThemeSetArgs, Timer } from 'claude-code'

import type { Forecast, Range24, Reading, Sky, Therapy, Thresholds } from '../types'
import { accessToken, disconnect, expireAccess, pollDevice, readGrant, readPending, startDevice } from './auth'
import type { Pending } from './auth'
import { makeColors } from './make-colors.js'
import { REALTIME_HELPER } from './realtime-helper'
import { buildScene, format, textSparkline } from './scene'
import type { Settings } from './scene'

const DEMO = 'https://demo.nocturne.run'
const SCENE = 'nocturne-sky'
const POLL_MS = 60_000
// The day's range and the pump's state change slowly: every fifth poll.
const SLOW_EVERY = 5

const EMPTY: Sky = {
  readings: [],
  forecast: null,
  range24: null,
  thresholds: null,
  therapy: null,
  error: null,
  isDemo: false,
  checkedAt: 0,
  link: null,
  needsLink: false,
  isLive: false,
}

const sky = atom({ plugin: 'nocturne-sky', key: 'sky' } as const, EMPTY, { shape: 'sky-3' })
// The last theme another mod set this session, so plain mode can sit on it.
const otherTheme = atom({ plugin: 'nocturne-sky', key: 'otherTheme' } as const, null)

// Indigo night by default, a pale dawn in light mode; the grays carry the
// sky's hue so the frosted panels read as part of it.
const { theme, problems } = makeColors({
  label: 'Nocturne sky',
  roles: { accent: '#7c8cff', danger: '#ff6b7a', success: '#3fcfa4', warning: '#f2b24c', pro: '#b38cff' },
  light: {
    gray: {
      anchors: {
        'surface-0': '#e9ebf3',
        'surface-1': '#f0f1f7',
        'surface-2': '#f7f7fb',
        'surface-3': '#f7f7fb',
        'text-primary': '#171a2c',
        'text-secondary': '#3b3f5e',
        'text-muted': '#555978',
      },
    },
  },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#0c0e20',
        'surface-1': '#12152b',
        'surface-2': '#171a33',
        'surface-3': '#1c1f3b',
        'text-primary': '#eceefb',
        'text-secondary': '#c4c7e2',
        'text-muted': '#9ea2c4',
      },
    },
  },
})

// "Night sky": the mod's own palette and sky. Nothing data-bearing sits
// behind the conversation, so the panels need no blur, only a light veil.
const SKY_LOOK: ThemeSetArgs = {
  colors: theme,
  backdrop: { scene: SCENE, glass: { blur: 0, opacity: 0.18 } },
}

// "Plain": the data alone, on a neutral ground. No palette, so the app's
// own colors (or another mod's theme) stay; the panels take more of their
// own color over it.
const PLAIN_BACKDROP: ThemeSetArgs['backdrop'] = { scene: SCENE, glass: { blur: 0, opacity: 0.5 } }

function plainLook(other: ThemeSetArgs | null): ThemeSetArgs {
  return { ...(other ?? {}), backdrop: PLAIN_BACKDROP }
}

const isOurs = (plugin: string) => /^nocturne-sky(@|$)/.test(plugin)

async function applyLook($: EngineInterface, cfg: Config): Promise<void> {
  const look = cfg.settings.look === 'plain' ? plainLook(await read($, otherTheme)) : SKY_LOOK
  const set = await $.theme.set(look)
  if (!set.isDrawn) $.ui.log(`nocturne-sky: ${set.reason}`)
}

type ApiReading = { mills: number; mgdl: number; direction?: string | null; delta?: number | null }
type ApiForecast = {
  timestamp: string
  intervalMinutes: number
  eventualBg: number
  iob?: number
  cob?: number
  predictions: Forecast['curves']
}
type ApiSummary = {
  iob?: number | null
  iobKnown?: boolean
  cob?: number | null
  cobKnown?: boolean
  trackers?: { name: string; ageHours: number; percentElapsed?: number | null }[]
}
type ApiTherapyState = {
  currentPumpMode?: string | null
  reservoir?: number | null
  pumpBatteryPercent?: number | null
  thresholds?: Partial<Thresholds> | null
}
type ApiBolus = { insulin?: number | null; automatic?: boolean | null; mills: number }
type ApiCarbs = { carbs?: number | null; mills: number }

type Config = {
  host: string
  isDemo: boolean
  settings: Settings
  demoToken?: { value: string; until: number }
  // The poller for a device code being approved, while there is one.
  linking?: Timer
  polls: number
  // Realtime: whether to try it, whether the socket is up, when the last
  // full fetch ran, and the pending debounced refresh.
  realtime: boolean
  isLive: boolean
  lastFetch: number
  refresh?: Timer
}

// "you.nocturne.run", "https://you.nocturne.run/" or a pasted page URL all
// become "https://you.nocturne.run". Undefined for something that is no URL.
function normalizeHost(input: string): string | undefined {
  const text = input.trim()
  if (text === '') return undefined
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return undefined

    return `${url.protocol}//${url.host}`
  } catch {
    return undefined
  }
}

function configure(options: PluginOptions): Config {
  const host = normalizeHost(String(options.url ?? ''))

  return {
    host: host ?? DEMO,
    isDemo: host === undefined,
    settings: {
      units: options.units === 'mmol/L' ? 'mmol/L' : 'mg/dL',
      chatWidth: Number(options.chatWidth) || 768,
      sidebarWidth: typeof options.sidebarWidth === 'number' ? options.sidebarWidth : 288,
      look: options.look === 'Plain' ? 'plain' : 'sky',
    },
    polls: 0,
    realtime: options.realtime !== false,
    isLive: false,
    lastFetch: 0,
  }
}

// The demo hands out anonymous sessions; a real instance needs a linked grant.
async function bearer($: EngineInterface, cfg: Config): Promise<string | undefined> {
  if (!cfg.isDemo) return accessToken($, cfg.host)
  const now = await $.clock.now()
  if (cfg.demoToken && now < cfg.demoToken.until) return cfg.demoToken.value
  const res = await $.http.fetch(`${DEMO}/api/v4/demo/session?format=json`)
  if (!res.ok) throw new Error(`demo refused a session (${res.status})`)
  const body = JSON.parse(res.text) as { accessToken: string; expiresInSeconds: number }
  cfg.demoToken = { value: body.accessToken, until: now + (body.expiresInSeconds - 60) * 1000 }

  return body.accessToken
}

function linkOf(pending: Pending | undefined): Sky['link'] {
  return pending ? { userCode: pending.userCode, uri: pending.uri, expiresAt: pending.expiresAt } : null
}

function json<T>(res: { ok: boolean; text: string } | undefined): T | undefined {
  if (!res?.ok) return undefined
  try {
    return JSON.parse(res.text) as T
  } catch {
    return undefined
  }
}

const num = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) ? n : null)

function toReadings(list: ApiReading[] | undefined): Reading[] {
  return (list ?? [])
    .filter(r => typeof r.mgdl === 'number' && r.mgdl > 0)
    .map(r => ({ mills: r.mills, mgdl: r.mgdl, direction: r.direction ?? null, delta: r.delta ?? null }))
}

function rangeOf(readings: Reading[], t: Thresholds): Range24 {
  const count = readings.length
  if (count === 0) return { low: 0, inRange: 0, high: 0, average: 0, count: 0 }
  let low = 0
  let high = 0
  let sum = 0
  for (const r of readings) {
    if (r.mgdl < t.low) low++
    else if (r.mgdl > t.high) high++
    sum += r.mgdl
  }

  return { low: low / count, inRange: (count - low - high) / count, high: high / count, average: sum / count, count }
}

// One look at the server: readings, forecast, what's on board and the kit.
async function poll($: EngineInterface, cfg: Config, isRetry = false): Promise<void> {
  const { host, isDemo } = cfg
  const now = await $.clock.now()
  cfg.lastFetch = now
  try {
    const token = await bearer($, cfg)
    if (token === undefined) {
      const link = linkOf(await readPending($, host))
      await update($, sky, prev => ({ ...prev, error: null, isDemo, checkedAt: now, needsLink: true, link }))

      return
    }
    const prev = await read($, sky)
    const isSlow = cfg.polls % SLOW_EVERY === 0 || prev.range24 === null || prev.isDemo !== isDemo
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    const get = (path: string) => $.http.fetch(`${host}${path}`, { headers })
    const optional = (path: string) => get(path).catch(() => undefined)
    const from = new Date(now - (isSlow ? 24.25 : 3.25) * 3600000).toISOString()

    // The time window decides which readings come back. The limit only has to
    // be high enough that the API's paging never cuts the window short, even
    // for a sensor that uploads every minute.
    const [g, p, sum, bolus, carbs, state] = await Promise.all([
      get(`/api/v4/glucose/sensor?from=${encodeURIComponent(from)}&limit=${isSlow ? 3000 : 500}&sort=timestamp_desc`),
      optional('/api/v4/predictions'),
      optional('/api/v4/summary'),
      optional('/api/v4/insulin/boluses?limit=20&sort=timestamp_desc'),
      optional('/api/v4/nutrition/carbs?limit=10&sort=timestamp_desc'),
      isSlow ? optional('/api/v4/current-therapy-state') : Promise.resolve(undefined),
    ])
    if (g.status === 401 && !isDemo && !isRetry) {
      // The access token lapsed early: refresh it and look again, once.
      await expireAccess($, host)

      return poll($, cfg, true)
    }
    if (g.status === 401) throw new Error('Nocturne turned the link away (401)')
    if (g.status === 403) throw new Error('the link lacks glucose access (403)')
    if (!g.ok) throw new Error(`server answered ${g.status}`)
    cfg.polls++

    const all = toReadings(json<{ data: ApiReading[] }>(g)?.data)
    const readings = all.filter(r => now - r.mills <= 3.25 * 3600000)

    const f = json<ApiForecast>(p)
    const forecast: Forecast | null = f?.predictions
      ? { timestamp: f.timestamp, intervalMinutes: f.intervalMinutes || 5, eventualBg: f.eventualBg, curves: f.predictions }
      : null

    const st = json<ApiTherapyState>(state)
    const thresholds: Thresholds | null = st?.thresholds
      ? {
          low: num(st.thresholds.low) ?? 70,
          high: num(st.thresholds.high) ?? 180,
          veryLow: num(st.thresholds.veryLow) ?? 54,
          veryHigh: num(st.thresholds.veryHigh) ?? 250,
        }
      : prev.thresholds
    const range24 = isSlow
      ? rangeOf(all, thresholds ?? { low: 70, high: 180, veryLow: 54, veryHigh: 250 })
      : prev.range24

    const s = json<ApiSummary>(sum)
    const lastBolus = json<{ data: ApiBolus[] }>(bolus)?.data?.find(b => !b.automatic && (b.insulin ?? 0) > 0)
    const lastCarbs = json<{ data: ApiCarbs[] }>(carbs)?.data?.find(c => (c.carbs ?? 0) > 0)
    const was = prev.therapy
    const therapy: Therapy = {
      iob: s && s.iobKnown !== false ? num(s.iob) : num(f?.iob),
      cob: s && s.cobKnown !== false ? num(s.cob) : num(f?.cob),
      lastBolus: lastBolus ? { units: lastBolus.insulin ?? 0, mills: lastBolus.mills } : (was?.lastBolus ?? null),
      lastCarbs: lastCarbs ? { grams: lastCarbs.carbs ?? 0, mills: lastCarbs.mills } : (was?.lastCarbs ?? null),
      pumpMode: st ? (st.currentPumpMode ?? null) : (was?.pumpMode ?? null),
      reservoir: st ? num(st.reservoir) : (was?.reservoir ?? null),
      battery: st ? num(st.pumpBatteryPercent) : (was?.battery ?? null),
      trackers: s?.trackers
        ? s.trackers.map(k => ({ name: k.name, ageHours: k.ageHours, percent: num(k.percentElapsed) }))
        : (was?.trackers ?? []),
    }

    await update($, sky, () => ({
      readings,
      forecast,
      range24,
      thresholds,
      therapy,
      error: null,
      isDemo,
      checkedAt: now,
      link: null,
      needsLink: false,
      isLive: cfg.isLive,
    }))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Keep the last readings on screen; the scene greys them as they age.
    await update($, sky, prev => ({ ...prev, error: message, isDemo, checkedAt: now }))
  }
}

// The minute tick: a full fetch, unless the socket is live and one ran in the
// last five minutes, in which case only redraw so "min ago" moves on.
const LIVE_FETCH_MS = 5 * 60_000

async function tick($: EngineInterface, cfg: Config): Promise<void> {
  const now = await $.clock.now()
  if (cfg.isLive && now - cfg.lastFetch < LIVE_FETCH_MS) {
    await update($, sky, prev => ({ ...prev, checkedAt: now }))

    return
  }
  await poll($, cfg)
}

async function setLive($: EngineInterface, cfg: Config, isLive: boolean): Promise<void> {
  if (cfg.isLive === isLive) return
  cfg.isLive = isLive
  await update($, sky, prev => ({ ...prev, isLive }))
}

// A change arrived: refresh once things settle, so a burst of writes (a
// reading, then the loop's device status) costs one fetch.
function scheduleRefresh($: EngineInterface, cfg: Config): void {
  cfg.refresh?.cancel()
  cfg.refresh = $.clock.after(1500, () => {
    cfg.refresh = undefined
    void poll($, cfg)
  })
}

// Holds the realtime connection for the session: starts the helper with the
// current token, reacts to what it prints, and starts it again when it ends
// (a dropped socket, an expired token), backing off between tries. Polling
// carries on underneath whatever happens here.
async function runRealtime($: EngineInterface, cfg: Config): Promise<void> {
  let backoff = 5_000
  for (;;) {
    try {
      const token = await bearer($, cfg).catch(() => undefined)
      if (token === undefined) {
        // Not linked yet: look again in a minute.
        await $.clock.sleep(60_000)
        continue
      }
      let wasReady = false
      let failure = ''
      let buffer = ''
      const helper = $.process.spawn({
        argv: ['node', '-e', REALTIME_HELPER],
        input: JSON.stringify({ host: cfg.host, token }),
      })
      for await (const { stream, text } of helper) {
        if (stream !== 'stdout') continue
        buffer += text
        let nl: number
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim()
          buffer = buffer.slice(nl + 1)
          let msg: { type?: string; col?: string | null; reason?: string }
          try {
            msg = JSON.parse(line)
          } catch {
            continue
          }
          if (msg.type === 'ready') {
            wasReady = true
            backoff = 5_000
            await setLive($, cfg, true)
          } else if (msg.type === 'change') {
            scheduleRefresh($, cfg)
          } else if (msg.type === 'error') {
            failure = msg.reason ?? 'unknown'
          }
        }
      }
      await setLive($, cfg, false)
      if (/node too old/.test(failure)) {
        $.ui.log(`nocturne-sky: realtime off: ${failure}`)

        return
      }
      if (/did not accept the token/.test(failure) && !cfg.isDemo) await expireAccess($, cfg.host)
      if (!wasReady) $.ui.log(`nocturne-sky: realtime unavailable: ${failure || 'helper ended'}`, { to: 'debug' })
    } catch (error) {
      // Node isn't installed, or the mod is unloading: either way, stop.
      await setLive($, cfg, false).catch(() => undefined)
      $.ui.log(`nocturne-sky: realtime off: ${error instanceof Error ? error.message : String(error)}`, { to: 'debug' })

      return
    }
    try {
      await $.clock.sleep(backoff)
    } catch {
      return
    }
    backoff = Math.min(backoff * 3, 5 * 60_000)
  }
}

// Polls the token endpoint at the server's pace until the code is approved,
// declined or expired.
async function watchLink($: EngineInterface, cfg: Config): Promise<void> {
  const pending = await readPending($, cfg.host)
  if (!pending || cfg.linking) return
  let wait = pending.interval * 1000
  let isBusy = false

  const tick = async () => {
    if (isBusy) return
    isBusy = true
    try {
      const step = await pollDevice($, cfg.host)
      if (step === 'pending') return
      if (step === 'slow') {
        // Back off: restart the timer five seconds slower.
        wait += 5000
        cfg.linking?.cancel()
        cfg.linking = $.clock.every(wait, () => void tick())

        return
      }
      cfg.linking?.cancel()
      cfg.linking = undefined
      if (step === 'done') {
        $.ui.toast('Linked to Nocturne')
        await poll($, cfg)
      } else {
        const now = await $.clock.now()
        await update($, sky, prev => ({ ...prev, link: null, needsLink: true, error: step.error, checkedAt: now }))
      }
    } catch (error) {
      $.ui.log(`nocturne-sky: link poll failed: ${String(error)}`)
    } finally {
      isBusy = false
    }
  }

  cfg.linking = $.clock.every(wait, () => void tick())
}

export const register: Register = (on, options) => {
  const cfg = configure(options)
  const settings = cfg.settings

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'nocturne-connect',
      description: 'Link the Nocturne sky backdrop to your Nocturne with a device code',
      argumentHint: 'your-nocturne-address',
    })
    await $.command.register({
      name: 'nocturne-disconnect',
      description: 'Unlink the Nocturne sky backdrop and revoke its access',
    })

    const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
    if (unpainted !== undefined) $.ui.log(unpainted)

    await $.command.register({
      name: 'nocturne-look',
      description: 'Switch the Nocturne backdrop between the night sky and plain (keeps your own theme)',
      argumentHint: 'sky | plain',
    })
    await $.command.register({
      name: 'nocturne-sidebar',
      description: 'Tell the Nocturne backdrop how wide your sidebar is, so the stats line up with the chat',
      argumentHint: 'wider | narrower | hidden | <px>',
    })
    // An earlier version put the reading in the status line: clear it.
    $.ui.status(undefined)
    await applyLook($, cfg)

    void poll($, cfg)
    void watchLink($, cfg)
    $.clock.every(POLL_MS, () => tick($, cfg))
    if (cfg.realtime) void runRealtime($, cfg)

    return next(e)
  })

  // Plain mode sits on whatever theme another mod sets: keep their colors,
  // style and sound, and put the data in as the backdrop.
  on('theme.set', async ($, e, next) => {
    if (isOurs(next.origin.plugin)) return next(e)
    await update($, otherTheme, () => e)
    if (cfg.settings.look !== 'plain') return next(e)

    return next(plainLook(e))
  })

  // /nocturne-sidebar: a mod can't see the app's sidebar, so the person tells
  // it, by number or by nudging until the sparkline sits under the box.
  on('command.run', { command: 'nocturne-sidebar' }, async ($, e) => {
    const typed = e.args.trim().toLowerCase().replace(/px$/, '')
    const now = cfg.settings.sidebarWidth
    const STEP = 16
    let want: number | undefined
    if (typed === 'wider' || typed === '+') want = now + STEP
    else if (typed === 'narrower' || typed === '-') want = Math.max(0, now - STEP)
    else if (typed === 'hidden' || typed === 'collapsed' || typed === 'off' || typed === 'none') want = 0
    else if (/^\d{1,4}$/.test(typed)) want = Number(typed)

    if (want === undefined) {
      return {
        text:
          `The backdrop assumes a ${now}px sidebar. If the sparkline sits left of the message box, use ` +
          '`/nocturne-sidebar wider`; if it sits right, `/nocturne-sidebar narrower` (16px a step). ' +
          '`/nocturne-sidebar hidden` when the sidebar is collapsed, or give a number like `/nocturne-sidebar 320`.',
      }
    }
    const row = (await $.config.list()).find(r => /^nocturne-sky(@[^.]*)?\.sidebarWidth$/.test(r.key))
    const saved = row ? await $.config.set({ key: row.key, value: want }) : { deny: 'no sidebarWidth setting found' }
    if ('deny' in saved) {
      // Couldn't save: apply for this session by redrawing with the new width.
      cfg.settings.sidebarWidth = want
      const at = await $.clock.now()
      await update($, sky, prev => ({ ...prev, checkedAt: at }))
    }

    return { text: want === 0 ? 'Sidebar set to hidden.' : `Sidebar set to ${want}px.` }
  })

  // /nocturne-look [sky|plain]: saves the choice, which reloads the mod.
  on('command.run', { command: 'nocturne-look' }, async ($, e) => {
    const typed = e.args.trim().toLowerCase()
    const want: Settings['look'] =
      typed === 'sky' || typed === 'night sky' ? 'sky' : typed === 'plain' ? 'plain' : cfg.settings.look === 'sky' ? 'plain' : 'sky'
    if (typed !== '' && typed !== 'sky' && typed !== 'night sky' && typed !== 'plain') {
      return { text: 'Use `/nocturne-look sky` or `/nocturne-look plain`, or `/nocturne-look` alone to switch.' }
    }
    const row = (await $.config.list()).find(r => /^nocturne-sky(@[^.]*)?\.look$/.test(r.key))
    const saved = row ? await $.config.set({ key: row.key, value: want === 'plain' ? 'Plain' : 'Night sky' }) : { deny: 'no look setting found' }
    if ('deny' in saved) {
      // Couldn't save: switch for this session anyway.
      cfg.settings.look = want
      await applyLook($, cfg)
    }

    return {
      text:
        want === 'plain'
          ? 'Plain: the numbers stay, the sky goes, and your own theme shows through. `/nocturne-look sky` brings the sky back.'
          : 'Night sky is back. `/nocturne-look plain` keeps just the numbers over your own theme.',
    }
  })

  // /nocturne-connect [address]: the address comes first, then the device code.
  on('command.run', { command: 'nocturne-connect' }, async ($, e) => {
    const typed = e.args.trim()
    const host = typed === '' ? (cfg.isDemo ? undefined : cfg.host) : normalizeHost(typed)

    if (host === undefined) {
      return {
        text:
          typed === ''
            ? 'Which Nocturne? Type `/nocturne-connect` followed by its address, for example `/nocturne-connect you.nocturne.run`.'
            : `\`${typed}\` doesn't look like a web address. Try \`/nocturne-connect you.nocturne.run\`.`,
      }
    }
    const isNewHost = host !== cfg.host || cfg.isDemo

    if (!isNewHost && (await readGrant($, host))) {
      return { text: `Already linked to ${host}. Run /nocturne-disconnect to unlink.` }
    }
    try {
      // Asking for a code first also proves the address is a Nocturne.
      const pending = (await readPending($, host)) ?? (await startDevice($, host))

      if (isNewHost) {
        // Leave the old instance cleanly, then save the address. Saving reloads
        // the mod, and the reloaded copy picks up the waiting code.
        if (!cfg.isDemo) await disconnect($, cfg.host)
        cfg.linking?.cancel()
        cfg.linking = undefined
        const row = (await $.config.list()).find(r => /^nocturne-sky(@[^.]*)?\.url$/.test(r.key))
        const saved = row
          ? await $.config.set({ key: row.key, value: host })
          : { deny: 'no url setting row found' }
        if ('deny' in saved) {
          // Couldn't save: link for this session anyway.
          cfg.host = host
          cfg.isDemo = false
          $.ui.log(`nocturne-sky: the address wasn't saved (${saved.deny})`)
        }
      }

      const now = await $.clock.now()
      await update($, sky, prev => ({
        ...prev,
        ...(isNewHost ? EMPTY : {}),
        isDemo: false,
        link: linkOf(pending),
        needsLink: true,
        error: null,
        checkedAt: now,
      }))
      if (cfg.host === host) void watchLink($, cfg)

      return {
        text:
          `Open ${pending.uriComplete} and approve, or go to ${pending.uri} and enter **${pending.userCode}**. ` +
          `The code lasts ${Math.round((pending.expiresAt - now) / 60000)} minutes; the backdrop fills in once you approve.`,
      }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)

      return { text: `Couldn't reach a Nocturne at ${host}: ${why}` }
    }
  })

  on('command.run', { command: 'nocturne-disconnect' }, async $ => {
    cfg.linking?.cancel()
    cfg.linking = undefined
    const wasLinked = !cfg.isDemo && (await disconnect($, cfg.host))
    await update($, sky, () => ({ ...EMPTY, isDemo: cfg.isDemo, needsLink: !cfg.isDemo }))

    return { text: wasLinked ? 'Unlinked from Nocturne and revoked access.' : 'Nothing was linked.' }
  })

  // In a terminal there is no backdrop, so the sparkline rides in the band
  // above the prompt as a row of block characters. The apps draw it in the
  // backdrop instead, hanging under the message box.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.hasSurvey) return next(e)
    const value: Sky = await read($, sky)
    const line = textSparkline(value, value.checkedAt || Date.now(), settings)
    if (!line) return next(e)
    const { Text } = $.ui.resolve(e)

    return <Text dimColor>{line}</Text>
  })

  on('ui.render', { component: 'Backdrop' }, async ($, e, next) => {
    if ((e.surface !== 'desktop' && e.surface !== 'mobile') || e.props.scene !== SCENE) {
      return next(e)
    }
    const { Svg } = $.ui.resolve(e)
    const value: Sky = await read($, sky)
    const latest = [...value.readings].sort((a, b) => b.mills - a.mills)[0]
    const alt = value.link
      ? `Link Nocturne: enter code ${value.link.userCode} at ${value.link.uri}`
      : latest
        ? `Glucose ${format(latest.mgdl, settings.units)} ${settings.units}, trend ${latest.direction ?? 'unknown'}, with the last three hours and the forecast`
        : 'A night sky waiting for glucose readings'

    return <Svg source={buildScene(value, value.checkedAt || Date.now(), settings)} alt={alt} isInteractive />
  })
}
