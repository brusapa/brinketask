self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

async function show(title, options) {
  try {
    await self.registration.showNotification(title, options)
  } catch (error) {
    console.warn('Notification display failed', error.name)
  }
}

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let payload
    try {
      payload = event.data?.json()
    } catch {
      return
    }
    if (!payload?.tag || !payload.title) return
    const {title, body, tag, token, actions} = payload
    const cache = await caches.open('push-observations')
    await cache.put('/last-push', new Response(tag))
    await show(title, {body, tag, renotify: true, actions, data: {token}})
  })())
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    if (!event.action) {
      const [client] = await self.clients.matchAll({type: 'window', includeUncontrolled: true})
      if (client) return client.focus()
      return self.clients.openWindow('/')
    }
    try {
      const response = await fetch('/api/v1/notification-actions', {
        method: 'POST', credentials: 'omit', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({token: event.notification.data.token, action: event.action})
      })
      if (response.ok) return
    } catch {
      // A lost connection can leave the outcome unknown.
    }
    await show('Action could not be confirmed', {body: 'Open the app to check your reminder.'})
  })())
})
