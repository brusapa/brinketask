import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { readFile } from 'node:fs/promises'
import { randomBytes, createHash, randomUUID } from 'node:crypto'
import webpush from 'web-push'

const {VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY} = process.env
if ((VAPID_PUBLIC_KEY === undefined) !== (VAPID_PRIVATE_KEY === undefined)) {
  throw new Error('Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY or neither')
}
const sendDelay = Number(process.env.SEND_DELAY_MS ?? 10000)
const keys = VAPID_PUBLIC_KEY !== undefined
  ? {publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY}
  : webpush.generateVAPIDKeys()
webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.org', keys.publicKey, keys.privateKey)
const devices = new Map()
const tokens = new Map()
const hash = token => createHash('sha256').update(token).digest('hex')
const actions = [{action: 'complete', title: 'Complete'}, {action: 'snooze', title: 'Snooze 10 min'}]
const app = new Hono()
app.use('*', async (c, next) => {
  const url = new URL(c.req.url)
  if (!['localhost', '127.0.0.1'].includes(url.hostname) ||
      (c.req.header('Origin') && c.req.header('Origin') !== url.origin)) return c.text('Forbidden', 403)
  if (c.req.method === 'POST') {
    const body = await c.req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return c.text('Expected a JSON object', 400)
    c.set('body', body)
  }
  await next()
})
for (const [route, file, type] of [['/', 'index.html', 'text/html'], ['/sw.js', 'sw.js', 'text/javascript']]) {
  app.get(route, async c => c.body(await readFile(new URL(file, import.meta.url)), 200, {'Content-Type': type}))
}
app.get('/key', c => c.text(keys.publicKey))
app.get('/cookie-test', c => {
  for (const name of ['secure-sid', '__Host-sid']) c.header('Set-Cookie', name + '=spike; Secure; HttpOnly; SameSite=Lax; Path=/', {append: true})
  return c.text('Cookies issued')
})
app.get('/cookies', c => c.text(c.req.header('Cookie') || ''))
app.post('/subscriptions', async c => {
  const sub = c.get('body')
  if (typeof sub.endpoint !== 'string' || !URL.canParse(sub.endpoint)) return c.text('Invalid endpoint', 400)
  const url = new URL(sub.endpoint)
  if (url.protocol !== 'https:' || !['jmt17.google.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(url.hostname) ||
      url.port || url.username || url.password || !['auth', 'p256dh'].every(key => typeof sub.keys?.[key] === 'string' && sub.keys[key].trim())) return c.text('Invalid subscription', 400)
  console.log('Subscription provider', url.hostname.includes('mozilla') ? 'Mozilla' : 'Google')
  const id = devices.get(sub.endpoint)?.id || randomUUID()
  devices.set(sub.endpoint, {id, sub})
  return c.json({id})
})
app.post('/send', async c => {
  const {id, twice = false} = c.get('body')
  const device = [...devices.values()].find(d => d.id === id)
  if (!device) return c.text('Subscribe first', 404)
  const token = randomBytes(32).toString('base64url')
  const tag = randomUUID()
  tokens.set(hash(token), {tag, expires: Date.now() + 86400000})
  const send = async attempt => {
    if (devices.get(device.sub.endpoint) !== device) return
    try {
      const result = await webpush.sendNotification(device.sub, JSON.stringify({
        title: 'BrinkeTask reminder', body: 'Test delivery ' + attempt, tag, token, actions
      }), {TTL: 120, timeout: 15000})
      console.log('Push accepted', tag, attempt, result.statusCode)
    } catch (error) {
      if ([404, 410].includes(error.statusCode) && devices.get(device.sub.endpoint) === device) devices.delete(device.sub.endpoint)
      console.log('Push failed', tag, attempt, error.statusCode || error.code || error.name)
    }
  }
  setTimeout(async () => {
    await send(1)
    if (twice && devices.get(device.sub.endpoint) === device) setTimeout(() => send(2), 5000)
  }, sendDelay)
  return c.json({tag, delaySeconds: sendDelay / 1000}, 202)
})
app.post('/api/v1/notification-actions', async c => {
  const {token, action} = c.get('body')
  const job = typeof token === 'string' && tokens.get(hash(token))
  if (!job || job.expires <= Date.now()) return c.text('Invalid or expired token', 401)
  if (!actions.some(item => item.action === action)) return c.text('Invalid action', 400)
  // No await between checking and applying the effect in this single Node process.
  const result = job.effect ? 'already handled' : 'handled'
  if (!job.effect) job.effect = action === 'complete' ? {completed: true} : {snoozedUntil: new Date(Date.now() + 600000)}
  console.log('Action', job.tag, action, result, job.effect, 'cookie present:', Boolean(c.req.header('Cookie')))
  return c.text(result)
})
serve({fetch: app.fetch, hostname: '127.0.0.1', port: Number(process.env.PORT ?? 8080)}, info => console.log('Listening on http://localhost:' + info.port))
