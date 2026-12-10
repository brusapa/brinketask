import test from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'

test('worker payload and competing cookie-free actions', async t => {
  const server = fork('server.js', [], {
    silent: true, execArgv: ['--import', './test/capture-push.js'], env: {...process.env, PORT: '0'}
  })
  t.after(() => server.kill())
  const origin = (await once(server.stdout, 'data'))[0].toString().trim().split(' ').at(-1)
  const post = (path, body) => fetch(origin + path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
  const {id} = await (await post('/subscriptions', {
    endpoint: 'https://fcm.googleapis.com/fcm/send/fixture', keys: {auth: 'fixture', p256dh: 'fixture'}
  })).json()
  const capture = once(server, 'message')
  assert.equal((await post('/send', {id})).status, 202)
  const [payload] = await capture
  const handlers = {}
  let notification
  const results = []
  runInNewContext(await readFile('sw.js', 'utf8'), {
    Response,
    caches: {open: async () => ({put: async () => {}})},
    self: {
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
})
