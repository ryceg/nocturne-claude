// Draws the backdrop: a quiet night sky, with the numbers that matter in the
// two gutters beside the conversation and a small sparkline under the message
// box. Nothing sits behind the conversation's text.
// Pure: data in, SVG markup out, so it can be previewed outside the app.

import type { Reading, Sky, Thresholds } from '../types'

export type Settings = {
  units: 'mg/dL' | 'mmol/L'
  // Width of the conversation column, in px: the gutters start past it.
  chatWidth: number
  // The app's sidebar, which the backdrop runs under: the conversation is
  // centered in the room to its right.
  sidebarWidth: number
  // 'sky' draws the night sky; 'plain' draws the data alone on a neutral ground.
  look: 'sky' | 'plain'
}

const DEFAULT_THRESHOLDS: Thresholds = { low: 70, high: 180, veryLow: 54, veryHigh: 250 }

// Sparkline window, in minutes: three hours behind, seventy-five ahead.
const PAST = 180
const AHEAD = 75
const SPAN = PAST + AHEAD
// Its glucose window in mg/dL; y = TOP - value.
const TOP = 300
const BOTTOM = 40
const RANGE = TOP - BOTTOM

const GAP = 56 // between the conversation column and a gutter column
const COL = 210 // a gutter column's width
// The message box's own layout rules, mirrored so the sparkline appears to
// hang from its bottom edge: centered in the room right of the sidebar, at
// most chatWidth wide, with side padding once the window is narrower.
const BOX_PAD = 24 // the box's side padding in a narrow window
const SPARK_LIFT = 12 // the sparkline's baseline above the window's foot
const SPARK_H = 22
const SPARK_W = 300 // the graph's width when the box is at full width

// The box narrows with the window; the graph narrows in steps so it stays
// in the left half of the row under the box. CSS can't size a nested svg by
// percentage, so the graph is squeezed with scaleX in steps; its strokes
// don't scale, so it stays crisp.
function sparkSteps(s: Settings): string {
  const boxAt = (graph: number) => 2 * (44 + graph + 52) // box width that fits a graph this wide
  let css = ''
  for (const graph of [220, 150, 90]) {
    const box = boxAt(graph + 80)
    css += `@media (max-width: ${s.sidebarWidth + 2 * BOX_PAD + box}px){.spark-fit{transform:scaleX(${(graph / SPARK_W).toFixed(3)})}}`
  }
  css += `@media (max-width: ${s.sidebarWidth + 2 * BOX_PAD + boxAt(60)}px){.spark-fit{display:none}}`

  return css
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const xOf = (t: number, now: number) => PAST + (t - now) / 60000
const yOf = (v: number) => TOP - clamp(v, BOTTOM, TOP)
const r1 = (n: number) => Math.round(n * 10) / 10
const esc = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function format(mgdl: number, units: Settings['units']): string {
  return units === 'mmol/L' ? (mgdl / 18.0182).toFixed(1) : String(Math.round(mgdl))
}

function formatDelta(mgdl: number, units: Settings['units']): string {
  const sign = mgdl > 0 ? '+' : mgdl < 0 ? '−' : '±'
  const size = Math.abs(mgdl)

  return sign + (units === 'mmol/L' ? (size / 18.0182).toFixed(1) : String(Math.round(size)))
}

type Zone = 'ulow' | 'low' | 'in' | 'high' | 'vhigh'

export function zone(mgdl: number, t: Thresholds): Zone {
  if (mgdl < t.veryLow) return 'ulow'
  if (mgdl < t.low) return 'low'
  if (mgdl <= t.high) return 'in'
  if (mgdl < t.veryHigh) return 'high'

  return 'vhigh'
}

// Trend arrows as the rotation of one drawn arrow, pointing up at 0.
const TREND: Record<string, { angle: number; double?: boolean }> = {
  DoubleUp: { angle: 0, double: true },
  SingleUp: { angle: 0 },
  FortyFiveUp: { angle: 45 },
  Flat: { angle: 90 },
  FortyFiveDown: { angle: 135 },
  SingleDown: { angle: 180 },
  DoubleDown: { angle: 180, double: true },
}

function trace(points: { x: number; y: number }[], gap: number): string {
  let d = ''
  let last: { x: number } | undefined

  for (const p of points) {
    d += `${last === undefined || p.x - last.x > gap ? 'M' : 'L'}${r1(p.x)} ${r1(p.y)}`
    last = p
  }

  return d
}

function ago(minutes: number): string {
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${Math.floor(minutes)} min ago`
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`

  return `${Math.floor(minutes / 1440)} d ago`
}

function age(hours: number): string {
  return hours < 48 ? `${Math.round(hours)} h` : `${(hours / 24).toFixed(1)} d`
}

function units(n: number, digits: number): string {
  return String(Number(n.toFixed(digits)))
}

// Fixed stars, scattered the same way every time.
function stars(): string {
  let seed = 7
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  let out = ''

  for (let i = 0; i < 70; i++) {
    const x = (rand() * 100).toFixed(2)
    const y = (rand() * 100).toFixed(2)
    const r = (0.4 + rand() * 1.1).toFixed(2)
    const delay = (rand() * 9).toFixed(1)
    const slow = i % 3 === 0 ? ' tw' : ''
    out += `<circle class="star${slow}" cx="${x}%" cy="${y}%" r="${r}" style="animation-delay:${delay}s"/>`
  }

  return out
}
const STARS = stars()

const STYLE = (s: Settings) => `
.sky-a{stop-color:#e7eaf4}.sky-b{stop-color:#f3f1f2}.sky-c{stop-color:#f6efe6}
.ink{fill:#1d2140}.soft{fill:#41466b}.faint{fill:#5d6288}
.rule{stroke:#1d2140;stroke-opacity:.14}.track{fill:#1d2140;fill-opacity:.08}
.band{fill:#0f9f86;fill-opacity:.12}
.z-ulow{stop-color:#c81e45}.z-low{stop-color:#d9475b}.z-in{stop-color:#0f9f86}.z-high{stop-color:#c27c12}.z-vhigh{stop-color:#c8571b}
.t-ulow{fill:#b81a3f}.t-low{fill:#c73e52}.t-in{fill:#0b7563}.t-high{fill:#8f5a0d}.t-vhigh{fill:#a64714}
.s-ulow{stroke:#c81e45}.s-low{stroke:#d9475b}.s-in{stroke:#0f9f86}.s-high{stroke:#c27c12}.s-vhigh{stroke:#c8571b}
.f-low{fill:#d9475b}.f-in{fill:#0f9f86}.f-high{fill:#c27c12}
.halo{stop-color:#7c8cff;stop-opacity:.12}.halo.end{stop-opacity:0}
.star{display:none}
.ground{fill:#f6f5f1}
@media (prefers-color-scheme: dark){
.sky-a{stop-color:#05061a}.sky-b{stop-color:#0b0d26}.sky-c{stop-color:#161538}
.ink{fill:#eef0ff}.soft{fill:#c3c7ea}.faint{fill:#9599c2}
.rule{stroke:#c8ccff;stroke-opacity:.14}.track{fill:#c8ccff;fill-opacity:.1}
.band{fill:#5eead4;fill-opacity:.1}
.z-ulow{stop-color:#ff4d6d}.z-low{stop-color:#ff7a88}.z-in{stop-color:#5eead4}.z-high{stop-color:#f6bd60}.z-vhigh{stop-color:#ff9156}
.t-ulow{fill:#ff6b84}.t-low{fill:#ff8f9b}.t-in{fill:#7ef0dc}.t-high{fill:#f8c877}.t-vhigh{fill:#ffa273}
.s-ulow{stroke:#ff4d6d}.s-low{stroke:#ff7a88}.s-in{stroke:#5eead4}.s-high{stroke:#f6bd60}.s-vhigh{stroke:#ff9156}
.f-low{fill:#ff7a88}.f-in{fill:#5eead4}.f-high{fill:#f6bd60}
.halo{stop-color:#6d5cff;stop-opacity:.2}.halo.end{stop-opacity:0}
.star{display:inline;fill:#dfe3ff;opacity:.5;animation:tw 9s ease-in-out infinite}
.star.tw{animation-duration:13s}
.ground{fill:#1c1c1f}
}
@keyframes tw{0%,100%{opacity:.5}50%{opacity:.15}}
@keyframes breathe{0%,100%{opacity:.4}50%{opacity:.12}}
.pulse{opacity:.4;animation:breathe 6s ease-in-out infinite}
.num{font-family:"Segoe UI Variable Display","SF Pro Display","Inter",system-ui,sans-serif;font-variant-numeric:tabular-nums}
.cap{font-family:"Segoe UI Variable Text","SF Pro Text","Inter",system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase}
.txt{font-family:"Segoe UI Variable Text","SF Pro Text","Inter",system-ui,sans-serif;font-variant-numeric:tabular-nums}
.compact{display:none}
@media (max-width: ${s.sidebarWidth + s.chatWidth + 2 * (GAP + COL) + 24}px){.cols{display:none}.compact{display:inline}}
.spark{transform-box:view-box;transform:translate(calc(${s.sidebarWidth}px + max(${BOX_PAD}px, (100% - ${s.sidebarWidth + s.chatWidth}px) / 2)), calc(100% - ${SPARK_LIFT + SPARK_H}px))}
.spark-fit{transform-box:view-box;transform-origin:0 0}
${sparkSteps(s)}
`

function zoneGradient(id: string, t: Thresholds): string {
  const off = (v: number) => (yOf(v) / RANGE).toFixed(4)
  const stops: [string, string][] = [
    ['0', 'z-vhigh'],
    [off(t.veryHigh), 'z-vhigh'],
    [off(t.veryHigh), 'z-high'],
    [off(t.high), 'z-high'],
    [off(t.high), 'z-in'],
    [off(t.low), 'z-in'],
    [off(t.low), 'z-low'],
    [off(t.veryLow), 'z-low'],
    [off(t.veryLow), 'z-ulow'],
    ['1', 'z-ulow'],
  ]

  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${RANGE}">${stops
    .map(([o, c]) => `<stop offset="${o}" class="${c}"/>`)
    .join('')}</linearGradient>`
}

// A small caption over a value, in a column. `anchor` is start or end.
function stat(y: number, label: string, value: string, anchor: string, size = 30, cls = 'ink'): string {
  return (
    `<text class="cap faint" y="${y}" font-size="10.5" text-anchor="${anchor}">${esc(label)}</text>` +
    `<text class="num ${cls}" y="${y + size + 6}" font-size="${size}" font-weight="300" text-anchor="${anchor}">${value}</text>`
  )
}

function small(y: number, text: string, anchor: string, cls = 'soft'): string {
  return `<text class="txt ${cls}" y="${y}" font-size="13" text-anchor="${anchor}">${esc(text)}</text>`
}

export function buildScene(sky: Sky, now: number, s: Settings): string {
  const t = sky.thresholds ?? DEFAULT_THRESHOLDS
  const u = s.units
  const readings = [...sky.readings].filter(r => now - r.mills <= PAST * 60000).sort((a, b) => a.mills - b.mills)
  const latest: Reading | undefined = readings[readings.length - 1]
  const minutesOld = latest === undefined ? Infinity : (now - latest.mills) / 60000
  const isStale = minutesOld > 15
  const fore = isStale ? null : sky.forecast
  const th = sky.therapy
  const link = sky.link && sky.link.expiresAt > now ? sky.link : null
  const z = latest ? zone(latest.mgdl, t) : 'in'
  const half = s.chatWidth / 2
  // Offset from the window's center to the conversation's.
  const mid = s.sidebarWidth / 2

  const status = esc(
    sky.error
      ? sky.error
      : sky.needsLink
        ? 'not linked'
        : latest === undefined
          ? 'waiting for readings'
          : isStale
            ? `no new readings · ${ago(minutesOld)}`
            : sky.isLive
              ? `live · ${ago(minutesOld)}`
              : ago(minutesOld),
  )
  const brand = sky.isDemo ? 'Nocturne demo' : 'Nocturne'

  // Trend arrow, drawn so its right edge sits at x = 0.
  const trend = latest?.direction ? TREND[latest.direction] : undefined
  const arrow = (y: number, size: number) =>
    trend
      ? `<g transform="translate(${-size * 0.6} ${y}) scale(${size / 30}) rotate(${trend.angle})" class="t-${z}">` +
        `<path d="M0 -15L10 -3H3V15H-3V-3H-10Z"/>` +
        (trend.double ? `<path d="M0 -27L8 -18H-8Z" opacity=".75"/>` : '') +
        `</g>`
      : ''

  // ---- Left gutter: glucose. Right-aligned against the conversation.
  let left = ''
  if (link) {
    left +=
      `<text class="cap faint" y="0" font-size="10.5" text-anchor="end">Link your Nocturne</text>` +
      `<text class="num ink" y="54" font-size="40" font-weight="300" letter-spacing="3" text-anchor="end">${esc(link.userCode)}</text>` +
      small(84, `Enter this code at`, 'end') +
      small(104, link.uri.replace(/^https?:\/\//, ''), 'end') +
      small(130, `expires in ${Math.max(1, Math.round((link.expiresAt - now) / 60000))} min`, 'end', 'faint')
  } else if (sky.needsLink && !latest) {
    left +=
      `<text class="cap faint" y="0" font-size="10.5" text-anchor="end">${brand}</text>` +
      `<text class="num faint" y="78" font-size="80" font-weight="200" text-anchor="end">—</text>` +
      small(112, 'Type /nocturne-connect', 'end') +
      small(132, 'and your address to link', 'end')
  } else {
    const value = latest ? format(latest.mgdl, u) : '—'
    const delta = latest?.delta != null ? `${formatDelta(latest.delta, u)} ${u}` : u
    left +=
      `<text class="cap faint" y="0" font-size="10.5" text-anchor="end">${brand} · ${status}</text>` +
      `<g opacity="${isStale ? 0.5 : 1}">` +
      `<text class="num t-${latest ? z : 'in'}" x="-46" y="80" font-size="84" font-weight="200" text-anchor="end">${value}</text>` +
      arrow(52, 30) +
      small(108, delta, 'end') +
      `</g>`
    let y = 160
    if (fore) {
      left += stat(y, 'Eventual', `${format(fore.eventualBg, u)} <tspan class="txt faint" font-size="13">${u}</tspan>`, 'end', 28)
      y += 76
    }
    const r = sky.range24
    if (r && r.count > 12) {
      const w = COL - 20
      const lowW = r.low * w
      const inW = r.inRange * w
      left +=
        stat(y, 'In range · 24 h', `${Math.round(r.inRange * 100)}<tspan class="txt faint" font-size="14">%</tspan>`, 'end', 28) +
        `<g transform="translate(${-w} ${y + 48})">` +
        `<rect class="track" width="${w}" height="4" rx="2"/>` +
        `<rect class="f-low" width="${r1(lowW)}" height="4" rx="2"/>` +
        `<rect class="f-in" x="${r1(lowW)}" width="${r1(inW)}" height="4"/>` +
        `<rect class="f-high" x="${r1(lowW + inW)}" width="${r1(r.high * w)}" height="4" rx="2"/>` +
        `</g>` +
        small(y + 72, `avg ${format(r.average, u)} · ${Math.round(r.low * 100)}% low · ${Math.round(r.high * 100)}% high`, 'end', 'faint')
    }
  }

  // ---- Right gutter: insulin, carbs and kit. Left-aligned against the conversation.
  let right = ''
  if (th) {
    let y = 0
    const has = (n: number | null): n is number => typeof n === 'number' && Number.isFinite(n)
    if (has(th.iob)) {
      right += stat(y, 'Insulin on board', `${units(th.iob, 2)} <tspan class="txt faint" font-size="13">U</tspan>`, 'start', 30)
      y += 78
    }
    if (has(th.cob)) {
      right += stat(y, 'Carbs on board', `${units(th.cob, 0)} <tspan class="txt faint" font-size="13">g</tspan>`, 'start', 30)
      y += 78
    }
    if (th.lastBolus) {
      right +=
        `<text class="cap faint" y="${y}" font-size="10.5">Last bolus</text>` +
        small(y + 22, `${units(th.lastBolus.units, 2)} U · ${ago((now - th.lastBolus.mills) / 60000)}`, 'start')
      y += 48
    }
    if (th.lastCarbs) {
      right +=
        `<text class="cap faint" y="${y}" font-size="10.5">Last carbs</text>` +
        small(y + 22, `${units(th.lastCarbs.grams, 0)} g · ${ago((now - th.lastCarbs.mills) / 60000)}`, 'start')
      y += 48
    }
    const pump = [
      th.pumpMode,
      has(th.reservoir) ? `${Math.round(th.reservoir)} U left` : null,
      has(th.battery) ? `${Math.round(th.battery)}%` : null,
    ].filter(Boolean)
    if (pump.length) {
      right += `<text class="cap faint" y="${y}" font-size="10.5">Pump</text>` + small(y + 22, pump.join(' · '), 'start')
      y += 48
    }
    const kit = th.trackers.slice(0, 4)
    if (kit.length) {
      y += 6
      right += `<line class="rule" x1="0" x2="${COL - 20}" y1="${y - 14}" y2="${y - 14}"/>`
      for (const k of kit) {
        const w = COL - 20
        const p = k.percent === null ? null : clamp(k.percent / 100, 0, 1)
        const late = p !== null && p >= 0.9
        right +=
          `<text class="txt soft" y="${y}" font-size="12.5">${esc(k.name)}</text>` +
          `<text class="txt ${late ? 't-high' : 'faint'}" x="${w}" y="${y}" font-size="12.5" text-anchor="end">${age(k.ageHours)}</text>` +
          (p === null
            ? ''
            : `<rect class="track" y="${y + 7}" width="${w}" height="3" rx="1.5"/>` +
              `<rect class="${late ? 'f-high' : 'f-in'}" y="${y + 7}" width="${r1(p * w)}" height="3" rx="1.5" opacity=".8"/>`)
        y += 32
      }
    }
  }

  // ---- Sparkline hanging under the message box, in the left half of the
  // row beneath it (the right half holds the app's model picker).
  const sparkPoints = readings.map(r => ({ x: xOf(r.mills, now), y: yOf(r.mgdl) }))
  const sparkLine = trace(sparkPoints, 16)
  const sparkLast = sparkPoints[sparkPoints.length - 1]
  let sparkDots = ''
  if (fore?.curves.default) {
    const start = Date.parse(fore.timestamp)
    sparkDots = trace(
      fore.curves.default
        .map((v, i) => ({ x: xOf(start + i * fore.intervalMinutes * 60000, now), y: yOf(v) }))
        .filter(p => p.x <= SPAN + 1),
      1e9,
    )
  }
  const spark = !latest
    ? ''
    : `<g class="spark">` +
      `<text class="num t-${z}" x="34" y="${SPARK_H / 2 + 5}" font-size="14" text-anchor="end"${isStale ? ' opacity=".5"' : ''}>${format(latest.mgdl, u)}</text>` +
      `<g transform="translate(44 0)"><g class="spark-fit"><svg x="0" y="0" width="${SPARK_W}" height="${SPARK_H}" viewBox="0 0 ${SPAN} ${RANGE}" preserveAspectRatio="none" overflow="visible">` +
      `<rect class="band" x="0" y="${yOf(t.high)}" width="${SPAN}" height="${t.high - t.low}"/>` +
      `<line class="rule" x1="${PAST}" x2="${PAST}" y1="0" y2="${RANGE}" vector-effect="non-scaling-stroke"/>` +
      `<g opacity="${isStale ? 0.45 : 1}">` +
      `<path d="${sparkLine}" fill="none" stroke="url(#zone)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` +
      (sparkDots
        ? `<path d="${sparkDots}" fill="none" stroke="url(#zone)" stroke-width="2.5" stroke-dasharray="0.1 6" stroke-linecap="round" opacity=".75" vector-effect="non-scaling-stroke"/>`
        : '') +
      (sparkLast && !isStale
        ? `<path class="pulse s-${z}" d="M${r1(sparkLast.x)} ${r1(sparkLast.y)}h0" stroke-width="14" stroke-linecap="round" vector-effect="non-scaling-stroke"/>` +
          `<path class="s-${z}" d="M${r1(sparkLast.x)} ${r1(sparkLast.y)}h0" stroke-width="6" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`
        : '') +
      `</g></svg></g></g></g>`

  // ---- Narrow windows: the gutters are slim, so one narrow stack in the
  // top right, each line short enough to stay clear of the conversation.
  const compactLines = [
    th?.iob != null ? `IOB ${units(th.iob, 2)} U` : null,
    th?.cob != null ? `COB ${units(th.cob, 0)} g` : null,
    fore ? `→ ${format(fore.eventualBg, u)} eventual` : null,
  ].filter((line): line is string => line !== null)
  const shortStatus = sky.error
    ? 'error'
    : sky.needsLink
      ? 'not linked'
      : latest === undefined
        ? 'waiting'
        : isStale
          ? 'stale'
          : sky.isLive
            ? `live · ${ago(minutesOld)}`
            : ago(minutesOld)
  const uri = link ? link.uri.replace(/^https?:\/\//, '') : ''
  const slash = uri.indexOf('/')
  const compact = link
    ? `<text class="cap faint" y="-34" font-size="9.5" text-anchor="end">Link code</text>` +
      `<text class="num ink" y="0" font-size="26" font-weight="300" letter-spacing="1" text-anchor="end">${esc(link.userCode)}</text>` +
      small(22, slash > 0 ? uri.slice(0, slash) : uri, 'end') +
      (slash > 0 ? small(39, uri.slice(slash), 'end', 'faint') : '')
    : `<text class="cap faint" y="-44" font-size="9.5" text-anchor="end">${esc(shortStatus)}</text>` +
      `<g opacity="${isStale ? 0.5 : 1}">` +
      `<text class="num t-${z}" x="-28" y="0" font-size="44" font-weight="200" text-anchor="end">${latest ? format(latest.mgdl, u) : '—'}</text>` +
      arrow(-15, 18) +
      `</g>` +
      compactLines.map((line, i) => small(24 + i * 18, line, 'end')).join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
<style>${STYLE(s)}</style>
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="sky-a"/><stop offset=".6" class="sky-b"/><stop offset="1" class="sky-c"/></linearGradient>
<radialGradient id="halo" cx=".5" cy=".35" r=".7"><stop offset="0" class="halo"/><stop offset="1" class="halo end"/></radialGradient>
${zoneGradient('zone', t)}
</defs>
${
  s.look === 'plain'
    ? `<rect class="ground" width="100%" height="100%"/>`
    : `<rect width="100%" height="100%" fill="url(#sky)"/><rect width="100%" height="100%" fill="url(#halo)"/><g>${STARS}</g>`
}
<g class="cols">
<svg x="50%" y="26%" overflow="visible"><g transform="translate(${mid - (half + GAP)} 0)">${left}</g></svg>
<svg x="50%" y="26%" overflow="visible"><g transform="translate(${mid + half + GAP} 0)">${right}</g></svg>
</g>
<g class="compact"><svg x="100%" y="0" overflow="visible"><g transform="translate(-24 116)">${compact}</g></svg></g>
${spark}
</svg>`
}

// The same for a terminal: one row of block characters, low to high.
export function textSparkline(sky: Sky, now: number, s: Settings): string | undefined {
  const readings = [...sky.readings].filter(r => now - r.mills <= PAST * 60000).sort((a, b) => a.mills - b.mills)
  const latest = readings[readings.length - 1]
  if (!latest) return undefined
  const bars = '▁▂▃▄▅▆▇█'
  const cells = 36
  let out = ''
  for (let i = 0; i < cells; i++) {
    const from = now - PAST * 60000 + (i * PAST * 60000) / cells
    const to = from + (PAST * 60000) / cells
    const inCell = readings.filter(r => r.mills >= from && r.mills < to)
    if (inCell.length === 0) {
      out += ' '
      continue
    }
    const v = inCell.reduce((sum, r) => sum + r.mgdl, 0) / inCell.length
    out += bars[Math.round(((clamp(v, BOTTOM, TOP) - BOTTOM) / RANGE) * (bars.length - 1))]
  }

  return `${out} ${format(latest.mgdl, s.units)}`
}
