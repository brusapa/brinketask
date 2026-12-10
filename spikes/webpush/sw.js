self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('push', event => {
  const {title, body, tag, token, actions} = event.data.json()
  event.waitUntil((async () => {
    const cache = await caches.open('push-observations')
    await cache.put('/last-push', new Response(tag))
    await self.registration.showNotification(title, {
      body, tag, renotify: true, actions, data: {token}
    })
  })())
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(event.action ? fetch('/api/v1/notification-actions', {
    method: 'POST', credentials: 'omit', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({token: event.notification.data.token, action: event.action})
  }).then(async response => console.log('Action response', response.status, await response.text()))
    : self.clients.openWindow('/'))
})
