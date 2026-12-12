import { generateRequestDetails } from 'web-push'

export function validSubscription(sub) {
  try {
    const url = new URL(sub.endpoint)
    const host = url.hostname
    return url.protocol === 'https:' &&
      !url.username && !url.password && !url.port &&
      (
        host === 'fcm.googleapis.com' ||
        host === 'web.push.apple.com' ||
        host.endsWith('.push.apple.com') ||
        host === 'updates.push.services.mozilla.com'
      ) &&
      typeof sub.keys?.p256dh === 'string' &&
      typeof sub.keys?.auth === 'string' &&
      sub.keys.p256dh.length <= 100 &&
      sub.keys.auth.length <= 50
  } catch {
    return false
  }
}

export async function sendPush(sub, payload, env) {
  if (!validSubscription(sub)) {
    throw new Error('Unsupported push endpoint')
  }

  const details = generateRequestDetails(
    sub,
    JSON.stringify(payload),
    {
      TTL: 300,
      urgency: 'high',
      vapidDetails: {
        subject: 'https://bdgit03.github.io/crew-clock/',
        publicKey: env.VAPID_PUBLIC_KEY,
        privateKey: env.VAPID_PRIVATE_KEY
      }
    }
  )

  const response = await fetch(details.endpoint, {
    method: details.method || 'POST',
    headers: details.headers,
    body: details.body,
    redirect: 'error'
  })

  return response.status
}

export async function pushRoutes(request, env, user, headers) {
  const path = new URL(request.url).pathname
  const db = env.crew_clock_db
  const json = (data, status = 200) =>
    Response.json(data, { status, headers })

  if (path === '/user/subscribe' && request.method === 'POST') {
    const sub = await request.json()

    if (!validSubscription(sub)) {
      return json({ error: 'Unsupported subscription' }, 400)
    }

    const existing = await db.prepare(
      'SELECT user_id FROM subscriptions WHERE endpoint = ?'
    ).bind(sub.endpoint).first()

    if (existing && existing.user_id !== user.id) {
      return json({ error: 'Device already registered' }, 409)
    }

    await db.prepare(`
      INSERT INTO subscriptions
      (id, user_id, endpoint, subscription_json)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET
      subscription_json = excluded.subscription_json
      WHERE subscriptions.user_id = excluded.user_id
    `).bind(
      crypto.randomUUID(), user.id,
      sub.endpoint, JSON.stringify(sub)
    ).run()

    return json({ subscribed: true })
  }

  if (path === '/user/test-push' && request.method === 'POST') {
    const { results } = await db.prepare(
      'SELECT * FROM subscriptions WHERE user_id = ? LIMIT 5'
    ).bind(user.id).all()

    let delivered = 0
    const statuses = []

    for (const row of results) {
      try {
        const status = await sendPush(
          JSON.parse(row.subscription_json),
          {
            title: 'Crew Clock',
            body: 'Test notification successful!',
            tag: 'crew-test'
          },
          env
        )

        statuses.push(status)

        if (status >= 200 && status < 300) delivered++

        if (status === 404 || status === 410) {
          await db.prepare(
            'DELETE FROM subscriptions WHERE id = ?'
          ).bind(row.id).run()
        }
      } catch (error) {
        console.error('Push delivery failed:', error.name, error.message)
        statuses.push('delivery-error')
      }
    }

    return json({ delivered, statuses })
  }

  return null
}
