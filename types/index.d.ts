export type Reading = {
  mills: number
  mgdl: number
  direction: string | null
  delta: number | null
}

export type Forecast = {
  timestamp: string
  intervalMinutes: number
  eventualBg: number
  curves: {
    default?: number[] | null
    iobOnly?: number[] | null
    uam?: number[] | null
    cob?: number[] | null
    zeroTemp?: number[] | null
  }
}

// Time in range over the last 24 hours, as fractions of the readings.
export type Range24 = { low: number; inRange: number; high: number; average: number; count: number }

export type Thresholds = { low: number; high: number; veryLow: number; veryHigh: number }

export type Therapy = {
  iob: number | null
  cob: number | null
  lastBolus: { units: number; mills: number } | null
  lastCarbs: { grams: number; mills: number } | null
  pumpMode: string | null
  reservoir: number | null
  battery: number | null
  // Sensor, site and the like: how far through their life they are.
  trackers: { name: string; ageHours: number; percent: number | null }[]
}

export type Sky = {
  readings: Reading[]
  forecast: Forecast | null
  range24: Range24 | null
  thresholds: Thresholds | null
  therapy: Therapy | null
  error: string | null
  isDemo: boolean
  // When the scene was last drawn from fresh data, so "min ago" moves on.
  checkedAt: number
  // A device code waiting for approval in Nocturne.
  link: { userCode: string; uri: string; expiresAt: number } | null
  // No grant yet: the person needs to run /nocturne-connect.
  needsLink: boolean
  // The realtime socket is connected, so new readings arrive as they land.
  isLive?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'nocturne-sky': { sky: Shaped<Sky>; otherTheme: ThemeSetArgs | null }
  }
}
