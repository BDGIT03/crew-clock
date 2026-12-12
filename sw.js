self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', event => {
  let data = {}

  try {
    data = event.data.json()
  } catch {}

  event.waitUntil(
    self.registration.showNotification(
      data.title || 'Lazy Clock',
      {
        body: data.body || 'Check your shift.',
        icon: './icon-192.png',
        badge: './icon-192.png',
        tag: data.tag || 'crew-clock',
        data: { url: self.registration.scope }
      }
    )
  )
})

self.addEventListener('notificationclick', event => {
  event.notification.close()

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    })

    for (const client of windows) {
      if (client.url.startsWith(self.registration.scope)) {
        return client.focus()
      }
    }

    return self.clients.openWindow(self.registration.scope)
  })())
})
