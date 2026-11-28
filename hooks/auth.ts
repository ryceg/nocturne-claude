// Linking to Nocturne with the OAuth device flow (RFC 8628), and keeping the
// grant alive. The grant lives in the mod's store so every Claude session
// shares one; refresh tokens rotate, so refreshes are coordinated through a
// short lock in the same store (replaying an old refresh token revokes the
// whole grant).

import type { EngineInterface } from 'claude-code'

export const SCOPE = 'glucose.read devices.read treatments.read therapy.read'

const GRANT = 'grant'
const PENDING = 'pending'

export type Grant = {
  host: string
  clientId: string
  refreshToken: string
  accessToken: string
  expiresAt: number
  lock?: { owner: string; until: number }
}

export type Pending = {
  host: string
  clientId: string
  deviceCode: string
  userCode: string
  uri: string
  uriComplete: string
  interval: number
  expiresAt: number
}

type TokenAnswer = {
  access_token?: string
  refresh_token?: string | null
  expires_in?: number
  error?: string
  error_description?: string | null
}

const FORM = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }

function form(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
}

function parse<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}

export async function readGrant($: EngineInterface, host: string): Promise<Grant | undefined> {
  const grant = (await $.store.get(GRANT)) as Grant | undefined

  return grant && grant.host === host ? grant : undefined
}

export async function readPending($: EngineInterface, host: string): Promise<Pending | undefined> {
  const now = await $.clock.now()
  const pending = (await $.store.get(PENDING)) as Pending | undefined

  return pending && pending.host === host && pending.expiresAt > now ? pending : undefined
}

// Registers this install as a client and asks for a device code.
export async function startDevice($: EngineInterface, host: string): Promise<Pending> {
  const reg = await $.http.fetch(`${host}/api/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Nocturne sky for Claude',
      software_id: 'dev.claude.nocturne-sky',
      redirect_uris: [],
    }),
  })
  const client = parse<{ client_id?: string }>(reg.text)
  if (!reg.ok || !client?.client_id) throw new Error(`Nocturne refused to register the app (${reg.status})`)

  const dev = await $.http.fetch(`${host}/api/oauth/device`, {
    method: 'POST',
    headers: FORM,
    body: form({ client_id: client.client_id, scope: SCOPE }),
  })
  const code = parse<{
    device_code: string
    user_code: string
    verification_uri: string
    verification_uri_complete?: string | null
    expires_in: number
    interval: number
  }>(dev.text)
  if (!dev.ok || !code?.device_code) throw new Error(`Nocturne refused a device code (${dev.status})`)

  const now = await $.clock.now()
  const pending: Pending = {
    host,
    clientId: client.client_id,
    deviceCode: code.device_code,
    userCode: code.user_code,
    uri: code.verification_uri,
    uriComplete: code.verification_uri_complete ?? code.verification_uri,
    interval: Math.max(5, code.interval || 5),
    expiresAt: now + code.expires_in * 1000,
  }
  await $.store.set(PENDING, pending)

  return pending
}

export type DeviceStep = 'pending' | 'slow' | 'done' | { error: string }

// One poll of the token endpoint while the person approves on their device.
export async function pollDevice($: EngineInterface, host: string): Promise<DeviceStep> {
  const pending = await readPending($, host)
  if (!pending) {
    return (await readGrant($, host)) ? 'done' : { error: 'The link code expired. Run /nocturne-connect again.' }
  }
  const res = await $.http.fetch(`${host}/api/oauth/token`, {
    method: 'POST',
    headers: FORM,
    body: form({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: pending.deviceCode,
      client_id: pending.clientId,
    }),
  })
  const answer = parse<TokenAnswer>(res.text) ?? {}

  if (res.ok && answer.access_token && answer.refresh_token) {
    const now = await $.clock.now()
    await $.store.set(GRANT, {
      host,
      clientId: pending.clientId,
      refreshToken: answer.refresh_token,
      accessToken: answer.access_token,
      expiresAt: now + (answer.expires_in ?? 3600) * 1000,
    } satisfies Grant)
    await $.store.delete(PENDING)

    return 'done'
  }
  switch (answer.error) {
    case 'authorization_pending':
      return 'pending'
    case 'slow_down':
      return 'slow'
    case 'access_denied':
      await $.store.delete(PENDING)
      return { error: 'The link was declined in Nocturne.' }
    case 'expired_token':
      await $.store.delete(PENDING)
      return { error: 'The link code expired. Run /nocturne-connect again.' }
    default:
      // Another session may have claimed the code first.
      if (await readGrant($, host)) return 'done'
      return { error: `Nocturne answered ${answer.error ?? res.status}` }
  }
}

// A live access token, refreshing the shared grant when it is near expiry.
// Undefined when there is no grant (or it was revoked): the person must link.
export async function accessToken($: EngineInterface, host: string): Promise<string | undefined> {
  const now = await $.clock.now()
  let grant = await readGrant($, host)
  if (!grant) return undefined
  if (grant.expiresAt - now > 120_000) return grant.accessToken

  // Someone else is refreshing: wait for their result.
  if (grant.lock && grant.lock.until > now) {
    await $.clock.sleep(3000)
    grant = await readGrant($, host)

    return grant && grant.expiresAt > now ? grant.accessToken : undefined
  }

  const owner = `${now}-${Math.random().toString(36).slice(2)}`
  await $.store.set(GRANT, { ...grant, lock: { owner, until: now + 20_000 } })
  await $.clock.sleep(250)
  const mine = await readGrant($, host)
  if (!mine || mine.lock?.owner !== owner) {
    await $.clock.sleep(3000)
    const theirs = await readGrant($, host)

    return theirs && theirs.expiresAt > now ? theirs.accessToken : undefined
  }

  const res = await $.http.fetch(`${host}/api/oauth/token`, {
    method: 'POST',
    headers: FORM,
    body: form({ grant_type: 'refresh_token', refresh_token: mine.refreshToken, client_id: mine.clientId }),
  })
  const answer = parse<TokenAnswer>(res.text) ?? {}

  if (res.ok && answer.access_token) {
    const at = await $.clock.now()
    await $.store.set(GRANT, {
      host,
      clientId: mine.clientId,
      refreshToken: answer.refresh_token ?? mine.refreshToken,
      accessToken: answer.access_token,
      expiresAt: at + (answer.expires_in ?? 3600) * 1000,
    } satisfies Grant)

    return answer.access_token
  }
  if (answer.error === 'invalid_grant' || res.status === 401) {
    // Revoked or replayed: the grant is gone and the person must link again.
    await $.store.delete(GRANT)

    return undefined
  }
  // A passing failure (network, server): release the lock and try next time.
  await $.store.set(GRANT, { ...mine, lock: undefined })
  throw new Error(`token refresh failed (${answer.error ?? res.status})`)
}

// Marks the stored access token spent, so the next call refreshes it.
export async function expireAccess($: EngineInterface, host: string): Promise<void> {
  const grant = await readGrant($, host)
  if (grant) await $.store.set(GRANT, { ...grant, expiresAt: 0 })
}

export async function disconnect($: EngineInterface, host: string): Promise<boolean> {
  const grant = await readGrant($, host)
  await $.store.delete(PENDING)
  if (!grant) return false
  await $.http
    .fetch(`${host}/api/oauth/revoke`, {
      method: 'POST',
      headers: FORM,
      body: form({ token: grant.refreshToken, token_type_hint: 'refresh_token', client_id: grant.clientId }),
    })
    .catch(() => undefined)
  await $.store.delete(GRANT)

  return true
}
