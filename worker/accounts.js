import { pushRoutes } from './push.js'
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function hex(bytes) {
  return Array.from(bytes, b =>
    b.toString(16).padStart(2, '0')
  ).join('')
}

async function hash(value) {
  return hex(new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(value))
  ))
}

function randomToken() {
  return hex(crypto.getRandomValues(new Uint8Array(32)))
}

async function encryptionKey(env) {
  const bytes = Uint8Array.from(
    atob(env.DATA_ENCRYPTION_KEY.trim()),
    c => c.charCodeAt(0)
  )
  return crypto.subtle.importKey(
    'raw', bytes, 'AES-GCM', false,
    ['encrypt', 'decrypt']
  )
}

async function encrypt(value, env) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      await encryptionKey(env),
      encoder.encode(value)
    )
  )
  return btoa(String.fromCharCode(...iv, ...encrypted))
}

export async function decrypt(value, env) {
  const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0))
  const result = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12) },
    await encryptionKey(env),
    bytes.slice(12)
  )
  return decoder.decode(result)
}

function validateFeed(value) {
  const url = new URL(
    String(value).trim().replace(/^webcal:/i, 'https:')
  )
  if (
    url.origin !== 'https://m4.lasso.io' ||
    !/^\/calendars\/feed\/[a-f0-9-]+\/lasso(?:_user)?\.ics$/i.test(url.pathname) ||
    url.username || url.password || url.search || url.hash
  ) throw new Error('Invalid calendar link')
  return url.href
}

export async function fetchCalendar(feed) {
  const response = await fetch(validateFeed(feed), {
    redirect: 'manual'
  })
  if (!response.ok) throw new Error('Calendar unavailable')
  const calendar = await response.text()
  if (!calendar.includes('BEGIN:VCALENDAR')) {
    throw new Error('Invalid calendar data')
  }
  return calendar
}

export async function accountRoutes(request, env, headers) {
  const path = new URL(request.url).pathname
  const method = request.method
  const db = env.crew_clock_db
  const json = (data, status = 200) =>
    Response.json(data, { status, headers })

  try {
    if (path === '/vapid-key' && method === 'GET') {
      return json({ publicKey: env.VAPID_PUBLIC_KEY })
    }

    if (path === '/register' && method === 'POST') {
      const body = await request.json()

      if (!env.INVITE_CODE ||
          body.inviteCode !== env.INVITE_CODE) {
        return json({ error: 'Invalid invitation code' }, 403)
      }

      let feed
      try {
        feed = validateFeed(body.calendarUrl)
        await fetchCalendar(feed)
      } catch {
        return json({ error: 'Unable to connect calendar' }, 400)
      }

      const token = randomToken()
      const id = crypto.randomUUID()

      await db.prepare(
        `INSERT INTO users
         (id, token_hash, calendar_encrypted)
         VALUES (?, ?, ?)`
      ).bind(
        id, await hash(token), await encrypt(feed, env)
      ).run()

      return json({ token, remindersEnabled: false }, 201)
    }

    const authorization = request.headers.get('Authorization') || ''
    const token = authorization.replace(/^Bearer /, '')

    if (!/^[a-f0-9]{64}$/.test(token)) {
      return json({ error: 'Unauthorized' }, 401)
    }

    const user = await db.prepare(
      'SELECT * FROM users WHERE token_hash = ?'
    ).bind(await hash(token)).first()

    if (!user) {
      return json({ error: 'Unauthorized' }, 401)
    }


    const pushResponse = await pushRoutes(
      request, env, user, headers
    )
    if (pushResponse) return pushResponse

    if (path === '/user/calendar' && method === 'GET') {
      const feed = await decrypt(user.calendar_encrypted, env)
      const calendar = await fetchCalendar(feed)
      return new Response(calendar, {
        headers: {
          ...headers,
          'Content-Type': 'text/calendar; charset=utf-8'
        }
      })
    }

    if (path === '/user/settings' && method === 'GET') {
      return json({
        enabled: Boolean(user.reminders_enabled),
        before: user.reminder_before,
        after: user.reminder_after,
        repeat: user.reminder_repeat
      })
    }

    if (path === '/user/settings' && method === 'POST') {
      const body = await request.json()

      if (
        typeof body.enabled !== 'boolean' ||
        ![0,5,10,15,30].includes(body.before) ||
        ![0,5,10,15].includes(body.after) ||
        ![0,5,10,15].includes(body.repeat)
      ) {
        return json({ error: 'Invalid settings' }, 400)
      }

      await db.prepare(
        `UPDATE users SET
         reminders_enabled = ?,
         reminder_before = ?,
         reminder_after = ?,
         reminder_repeat = ?
         WHERE id = ?`
      ).bind(
        Number(body.enabled),
        body.before,
        body.after,
        body.repeat,
        user.id
      ).run()

      return json({ saved: true })
    }


    if (path === '/user/reminder' && method === 'POST') {
      const body = await request.json()
      if (typeof body.shiftId !== 'string' ||
          body.shiftId.length > 500 ||
          !['in', 'out'].includes(body.action) ||
          !['confirm', 'skip', 'snooze', 'reset'].includes(body.command)) {
        return json({ error: 'Invalid reminder action' }, 400)
      }

      const now = Math.floor(Date.now() / 1000)

      await db.prepare(`
        INSERT INTO reminders
        (user_id, shift_id, action, due_at)
        VALUES (?, ?, ?, 0)
        ON CONFLICT DO NOTHING
      `).bind(user.id, body.shiftId, body.action).run()

      await db.prepare(`
        UPDATE reminders
        SET acknowledged = ?, skipped = ?, snoozed_until = ?
        WHERE user_id = ? AND shift_id = ? AND action = ?
      `).bind(
        Number(body.command === 'confirm'),
        Number(body.command === 'skip'),
        body.command === 'snooze' ? now + 600 : null,
        user.id, body.shiftId, body.action
      ).run()

      return json({ saved: true })
    }

    if (path === '/user/reminders' && method === 'GET') {
      const { results } = await db.prepare(`
        SELECT shift_id, action, acknowledged, skipped, snoozed_until
        FROM reminders WHERE user_id = ?
      `).bind(user.id).all()

      return json(results)
    }

    if (path === '/user/employers' && method === 'GET') {
      const { results } = await db.prepare(`
        SELECT name, reminders_enabled FROM employers
        WHERE user_id = ?
      `).bind(user.id).all()

      return json(results)
    }

    if (path === '/user/employers' && method === 'POST') {
      const body = await request.json()

      if (typeof body.name !== 'string' ||
          !body.name || body.name.length > 200 ||
          typeof body.enabled !== 'boolean') {
        return json({ error: 'Invalid employer' }, 400)
      }

      await db.prepare(`
        INSERT INTO employers
        (user_id, name, clock_url_encrypted, reminders_enabled)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, name) DO UPDATE SET
        reminders_enabled = excluded.reminders_enabled
      `).bind(
        user.id, body.name, await encrypt('', env),
        Number(body.enabled)
      ).run()

      return json({ saved: true })
    }

    if (path === '/user/account' && method === 'DELETE') {
      await db.batch([
        db.prepare('DELETE FROM reminders WHERE user_id = ?').bind(user.id),
        db.prepare('DELETE FROM subscriptions WHERE user_id = ?').bind(user.id),
        db.prepare('DELETE FROM employers WHERE user_id = ?').bind(user.id),
        db.prepare('DELETE FROM users WHERE id = ?').bind(user.id)
      ])
      return json({ deleted: true })
    }

    return json({ error: 'Not found' }, 404)

  } catch {
    return json({ error: 'Request could not be completed' }, 500)
  }
}
