// Test transport: capture the payload before encryption without contacting a provider.
import webpush from 'web-push'
webpush.sendNotification = async (_subscription, payload) => {
  process.send(JSON.parse(payload))
  return {statusCode: 201}
}
