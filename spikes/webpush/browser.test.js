import {before, after, test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {once} from 'node:events'
import {chromium, firefox} from 'playwright'

let server, origin
before(async () => {
  server = spawn(process.execPath, ['server.js'], {env: {...process.env, PORT: '0'}, stdio: ['ignore','pipe','inherit']})
  origin = (await once(server.stdout, 'data'))[0].toString().trim().split(' ').at(-1)
  server.stdout.on('data', chunk => process.stdout.write(chunk))
})
after(() => server?.kill())
for (const engine of [chromium, firefox]) {
  test(engine.name() + ' localhost probes', async t => {
    await mkdir('.cache', {recursive: true})
    const profile = await mkdtemp('.cache/profile-')
    const options = engine === firefox
      ? {firefoxUserPrefs: {'dom.push.connection.enabled': true, 'dom.push.serverURL': 'wss://push.services.mozilla.com/'}}
      : {channel: 'chromium', ignoreDefaultArgs: ['--disable-background-networking']}
    const ctx = await engine.launchPersistentContext(profile, options)
    t.after(async () => {
      await ctx.close()
      await rm(profile, {recursive: true, force: true})
    })
    await ctx.grantPermissions(['notifications'], {origin})
    const browser = ctx.browser()
    const page = await ctx.newPage()
    await page.goto(origin)
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    assert.ok(await page.evaluate(() => isSecureContext))
    console.log(engine.name(), browser.version(), await page.locator('#features').innerText(), 'SW ready')
    const cookies = await page.evaluate(async () => {
      await fetch('/cookie-test')
      return (await fetch('/cookies')).text()
    })
    console.log('Cookie echo:', cookies)
    for (const name of ['secure-sid', '__Host-sid']) {
      const cookie = (await ctx.cookies()).find(c => c.name === name)
      assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Lax' && cookie.path === '/')
      assert.ok(cookies.split('; ').includes(name + '=spike'))
    }
    const visible = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready
      const options = {tag: 'replacement-probe', renotify: true, actions: [
        {action: 'complete', title: 'Complete'}, {action: 'snooze', title: 'Snooze 10 min'}
      ]}
      try {
        for (const body of ['first', 'second']) await reg.showNotification('Replacement probe', {...options, body})
      } catch (error) { return {error: String(error), permission: Notification.permission} }
      const notifications = await reg.getNotifications({tag: options.tag})
      const snapshot = notifications.map(n => ({body: n.body, actions: n.actions?.map(a => a.action), renotify: n.renotify}))
      notifications.forEach(n => n.close())
      return snapshot
    })
    console.log('Same-tag notifications:', JSON.stringify(visible))
    const replacement = [{body: 'second', actions: ['complete', 'snooze'], renotify: true}]
    if (engine === chromium) {
      assert.ok(await page.evaluate(() => Notification.maxActions >= 2))
      assert.deepEqual(visible, replacement)
    } else {
      await t.test('same-tag notification display', t => {
        if (visible.permission === 'granted' && visible.error?.includes('NS_ERROR_FAILURE')) {
          t.todo('Headless Firefox cannot display the native notification')
          return
        }
        assert.deepEqual(visible, replacement)
      })
    }
    await page.click('#subscribe')
    try {
      await page.waitForFunction(() => document.querySelector('#status').textContent, null, {timeout: 30000})
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error
      if (process.env.ALLOW_OFFLINE_SKIP === '1') return t.skip('Subscription unresolved after 30s')
      throw error
    }
    const status = await page.locator('#status').innerText()
    console.log('Subscription:', status)
    if (status !== 'Subscribed') {
      if (process.env.ALLOW_OFFLINE_SKIP === '1') return t.skip(status)
      assert.fail(status)
    }
    await page.click('#send')
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Queued'))
    const tag = (await page.locator('#status').innerText()).match(/Queued ([a-f0-9-]+)\./)[1]
    await page.close()
    await new Promise(resolve => setTimeout(resolve, 20000))
    const reopened = await ctx.newPage()
    await reopened.goto(origin)
    const received = await reopened.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(n => n.body))
    const observed = await reopened.evaluate(async () => (await caches.match('/last-push'))?.text())
    console.log('After tab closure: push event', observed === tag, 'notifications', received)
    assert.equal(observed, tag)
    if (engine === chromium) assert.ok(received.includes('Test delivery 1'))
  })
}
