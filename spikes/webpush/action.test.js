import test from 'node:test'
import assert from 'node:assert/strict'
import {createECDH, randomBytes} from 'node:crypto'
import webpush from 'web-push'
import {fork, spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'

const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/fixture', keys: {auth: 'fixture', p256dh: 'fixture'}
}
async function fixture(t, status = 201) {
  const server = fork('server.js', [], {
    silent: true, execArgv: ['--import', './test/capture-push.js'], env: {...process.env, PORT: '0', SEND_DELAY_MS: '0', FIXTURE_STATUS: String(status)}
  })
  const closed = once(server, 'close')
  t.after(async () => { server.kill(); await closed })
  const origin = (await once(server.stdout, 'data'))[0].toString().trim().split(' ').at(-1)
  const post = (path, body) => fetch(origin + path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
  const logs = []
  server.stdout.on('data', chunk => logs.push(chunk.toString()))
  const {id} = await (await post('/subscriptions', subscription)).json()
  return {server, origin, post, id, logs}
}

test('worker payload and competing cookie-free actions', async t => {
  const {server, origin, post, id, logs} = await fixture(t)
  const capture = once(server, 'message')
  assert.equal((await post('/send', {id})).status, 202)
  const [payload] = await capture
  const handlers = {}
  let notification
  const results = []
  const navigation = []
  let windows = [{focus: () => navigation.push('focus')}]
  runInNewContext(await readFile('sw.js', 'utf8'), {
    Response,
    caches: {open: async () => ({put: async () => {}})},
    self: {
      clients: {matchAll: async () => windows, openWindow: path => navigation.push(path)},
      addEventListener: (type, handler) => { handlers[type] = handler },
      registration: {showNotification: async (title, options) => { notification = options }}
    },
    fetch: async (path, options) => {
      assert.equal(options.credentials, 'omit')
      const response = await fetch(origin + path, options)
      assert.equal(response.status, 200)
      results.push(await response.clone().text())
      return response
    }
  })
  function dispatch(type, data) {
    let pending
    handlers[type]({...data, waitUntil: promise => { pending = promise }})
    return pending
  }
  await dispatch('push', {data: null})
  await dispatch('push', {data: {json: () => JSON.parse('{')}})
  assert.equal(notification, undefined)
  await dispatch('push', {data: {json: () => payload}})
  assert.equal(notification.tag, payload.tag)
  assert.equal(notification.renotify, true)
  assert.deepEqual(notification.actions.map(a => a.action), ['complete', 'snooze'])
  const endpoint = '/api/v1/notification-actions'
  assert.equal((await post(endpoint, {token: 'unknown', action: 'complete'})).status, 401)
  assert.equal((await post(endpoint, {token: payload.token, action: 'other'})).status, 400)
  await Promise.all(notification.actions.map(({action}) => dispatch('notificationclick', {
    action, notification: {...notification, close() {}}
  })))
  assert.deepEqual(results.sort(), ['already handled', 'handled'])
  const effects = [...logs.join('').matchAll(/(?:already handled|handled) (\{[^}]+\}) cookie present: false/g)]
  assert.equal(effects.length, 2)
  assert.equal(effects[0][1], effects[1][1])
  const click = {action: '', notification: {...notification, close() {}}}
  await dispatch('notificationclick', click)
  windows = []
  await dispatch('notificationclick', click)
  assert.deepEqual(navigation, ['focus', '/'])
})

for (const status of [404, 410]) {
  test('provider ' + status + ' removes subscription and cancels repeat', async t => {
    const {server, post, id} = await fixture(t, status)
    const attempts = []
    server.on('message', payload => attempts.push(payload.body))
    const first = once(server, 'message')
    assert.equal((await post('/send', {id, twice: true})).status, 202)
    await first
    assert.equal((await post('/send', {id})).status, 404)
    await new Promise(resolve => setTimeout(resolve, 5200))
    assert.deepEqual(attempts, ['Test delivery 1'])
  })
}

test('expired unused token is rejected', async t => {
  const {server, post, id} = await fixture(t)
  const capture = once(server, 'message')
  assert.equal((await post('/send', {id})).status, 202)
  const [{token}] = await capture
  const advanced = once(server, 'message')
  server.send('expire')
  await advanced
  assert.equal((await post('/api/v1/notification-actions', {token, action: 'complete'})).status, 401)
})

test('malformed bodies and invalid subscriptions return 400', async t => {
  const {origin, post} = await fixture(t)
  for (const path of ['/subscriptions', '/send', '/api/v1/notification-actions']) {
    assert.equal((await fetch(origin + path, {method: 'POST', body: '{'})).status, 400)
  }
  for (const sub of [{}, {endpoint: 'invalid'}, ...['auth', 'p256dh'].map(key =>
    ({...subscription, keys: {...subscription.keys, [key]: 1}}))]) {
    assert.equal((await post('/subscriptions', sub)).status, 400)
  }
})

test('partial VAPID configuration explains the required pair', () => {
  for (const key of ['VAPID_PRIVATE_KEY', 'VAPID_PUBLIC_KEY']) {
    const env = {...process.env}
    delete env.VAPID_PRIVATE_KEY
    delete env.VAPID_PUBLIC_KEY
    env[key] = 'partial'
    const result = spawnSync(process.execPath, ['server.js'], {env, encoding: 'utf8', timeout: 5000})
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY or neither/)
  }
})

test('Web Push encrypts the action token and signs the provider request offline', () => {
  const device = createECDH('prime256v1')
  const keys = {p256dh: device.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url')}
  const token = randomBytes(32).toString('base64url')
  const request = webpush.generateRequestDetails({...subscription, keys}, JSON.stringify({token}), {
    vapidDetails: {subject: 'mailto:admin@example.org', ...webpush.generateVAPIDKeys()}
  })
  assert.equal(request.headers['Content-Encoding'], 'aes128gcm')
  assert.match(request.headers.Authorization, /^vapid t=[^,]+,\s*k=/)
  assert.ok(request.body.length > token.length)
  assert.equal(request.body.includes(token), false)
})

test('failed actions show feedback and display failures settle the worker event', async () => {
  const handlers = {}
  const titles = []
  const warnings = []
  let rejectNetwork = false
  runInNewContext(await readFile('sw.js', 'utf8'), {
    console: {warn: (...args) => warnings.push(args)},
    self: {
      addEventListener: (type, handler) => { handlers[type] = handler },
      registration: {showNotification: async title => {
        titles.push(title)
        if (rejectNetwork) throw new Error('Display unavailable')
      }}
    },
    fetch: async () => {
      if (rejectNetwork) throw new Error('Offline')
      return new Response(null, {status: 401})
    }
  })
  for (const offline of [false, true]) {
    rejectNetwork = offline
    let pending
    handlers.notificationclick({
      notification: {close() {}, data: {token: 'fixture'}}, action: 'complete',
      waitUntil: promise => { pending = promise }
    })
    await pending
  }
  assert.deepEqual(titles, ['Action could not be confirmed', 'Action could not be confirmed'])
  assert.deepEqual(warnings, [['Notification display failed', 'Error']])
})
