// Test transport: capture the payload before encryption without contacting a provider.
import webpush from 'web-push'
webpush.sendNotification = async (_subscription, payload) => {
  process.send(JSON.parse(payload))
  const statusCode = Number(process.env.FIXTURE_STATUS)
  if (statusCode >= 400) throw Object.assign(new Error('Provider rejected push'), {statusCode})
  return {statusCode: 201}
}
process.on('message', message => {
  if (message === 'expire') {
    const now = Date.now()
    Date.now = () => now + 86400001
    process.send('advanced')
  }
})
