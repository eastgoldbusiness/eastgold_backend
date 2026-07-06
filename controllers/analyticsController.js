/**
 * Contact-button analytics — records clicks on Call / WhatsApp / Contact
 * buttons and serves the admin dashboard aggregates (today vs. lifetime).
 */
import { randomUUID } from 'node:crypto'
import { ClickEvent, CLICK_TYPES } from '../models/ClickEvent.js'
import { asyncHandler } from '../middleware/async-handler.js'

const startOfToday = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

/* ── Duplicate suppression ────────────────────────────────────────────────────
 * The same visitor reloading the page or coming back later must not inflate the
 * counts. We dedupe on two layers:
 *
 *   1. A first-party `eg_vid` cookie (visitorId) — the reliable identity when
 *      the browser keeps it. A returning visitor is counted at most once per
 *      TYPE per VISITOR_WINDOW (a day). Note: the site and API are on different
 *      origins, so this is a *third-party* cookie — Safari blocks it and some
 *      Chrome configs restrict it, in which case it simply never comes back.
 *   2. Client IP — the fallback for the very first click (before the cookie
 *      round-trips) and for any browser that drops the cookie. Counted at most
 *      once per TYPE per IP_WINDOW. Coarser: visitors sharing an IP (office /
 *      mobile NAT) collapse into one within the window.
 *
 * A short in-memory guard collapses truly simultaneous double-fires that could
 * both slip past the DB check before either insert lands (the query-before-
 * insert below is not atomic). None of this is a security control — it just
 * keeps the numbers honest.
 */
const VISITOR_COOKIE = 'eg_vid'
const VISITOR_COOKIE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000 // ~6 months
const VISITOR_WINDOW_MS = 24 * 60 * 60 * 1000 // one click per type per day
const IP_WINDOW_MS = 30 * 60 * 1000 // one click per type per 30 min
const RACE_WINDOW_MS = 2000

const recentInMemory = new Map()

/** True if `key` was seen within the last RACE_WINDOW_MS (and records it now). */
const isRaceDuplicate = (key) => {
  const now = Date.now()
  const prev = recentInMemory.get(key)
  recentInMemory.set(key, now)
  // Opportunistically drop stale keys to keep the map bounded.
  if (recentInMemory.size > 5000) {
    for (const [k, t] of recentInMemory) {
      if (now - t > RACE_WINDOW_MS) recentInMemory.delete(k)
    }
  }
  return prev !== undefined && now - prev < RACE_WINDOW_MS
}

/** Best-effort client IP, honouring a proxy's forwarded header. */
const clientIp = (req) => {
  const fwd = req.headers['x-forwarded-for']
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim()
  return req.ip || req.socket?.remoteAddress || ''
}

/** Read a single cookie value from the raw `Cookie` header (no parser dep). */
const readCookie = (req, name) => {
  const raw = req.headers.cookie
  if (!raw) return ''
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() === name) {
      return decodeURIComponent(part.slice(eq + 1).trim())
    }
  }
  return ''
}

/**
 * POST /api/analytics/click (public) → record a contact-button click.
 * Returns 200 quickly; a deduped repeat is acknowledged without storing.
 */
export const track = asyncHandler(async (req, res) => {
  const type = String(req.body?.type || '').toLowerCase()
  if (!CLICK_TYPES.includes(type)) {
    return res.status(400).json({ message: `type must be one of: ${CLICK_TYPES.join(', ')}.` })
  }

  const ip = clientIp(req)

  // Identify the visitor. A returning visitor already carries `eg_vid`; a new
  // one gets a fresh id and a Set-Cookie so their *next* click can be matched.
  let visitorId = readCookie(req, VISITOR_COOKIE)
  const hasVisitorCookie = Boolean(visitorId)
  if (!hasVisitorCookie) {
    visitorId = randomUUID()
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https'
    res.cookie(VISITOR_COOKIE, visitorId, {
      httpOnly: true,
      // Cross-site (site ≠ API origin) requires SameSite=None; Secure. Over
      // plain-HTTP dev the browser won't keep a Secure cookie, so dev relies on
      // the IP fallback — that's fine.
      sameSite: secure ? 'none' : 'lax',
      secure,
      path: '/api/analytics',
      maxAge: VISITOR_COOKIE_MAX_AGE_MS,
    })
  }

  // Layer 1 — collapse simultaneous double-fires before the DB check can help.
  const identity = hasVisitorCookie ? `v:${visitorId}` : `ip:${ip}`
  if (isRaceDuplicate(`${identity}|${type}`)) {
    return res.json({ ok: true, deduped: true })
  }

  // Layer 2 — durable window dedupe against already-stored clicks. Prefer the
  // cookie identity (per-day) when present; otherwise fall back to IP (30 min).
  const since = new Date(Date.now() - (hasVisitorCookie ? VISITOR_WINDOW_MS : IP_WINDOW_MS))
  const dupeFilter = hasVisitorCookie
    ? { visitorId, type, createdAt: { $gte: since } }
    : { ip, type, createdAt: { $gte: since } }
  if (await ClickEvent.exists(dupeFilter)) {
    return res.json({ ok: true, deduped: true })
  }

  await ClickEvent.create({
    type,
    ip,
    visitorId,
    userAgent: String(req.headers['user-agent'] || '').slice(0, 512),
  })
  res.status(201).json({ ok: true })
})

/**
 * GET /api/analytics/dashboard (auth) → click counts for today and lifetime.
 * `contact` is the combined total across every contact-button type.
 */
export const dashboard = asyncHandler(async (_req, res) => {
  const groupByType = [{ $group: { _id: '$type', n: { $sum: 1 } } }]
  const [totalRows, todayRows] = await Promise.all([
    ClickEvent.aggregate(groupByType),
    ClickEvent.aggregate([{ $match: { createdAt: { $gte: startOfToday() } } }, ...groupByType]),
  ])

  const summarise = (rows) => {
    const byType = Object.fromEntries(rows.map((r) => [r._id, r.n]))
    const call = byType.call || 0
    const whatsapp = byType.whatsapp || 0
    // "contact" is the aggregate of every tracked click (call + whatsapp + any
    // generic contact button), so it always equals the grand total.
    const contact = rows.reduce((sum, r) => sum + r.n, 0)
    return { call, whatsapp, contact }
  }

  res.json({ today: summarise(todayRows), total: summarise(totalRows) })
})
