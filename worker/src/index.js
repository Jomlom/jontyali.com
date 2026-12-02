import PostalMime from 'postal-mime'
import { handleRequest, handleReply } from './chat.js'

const MAX_EMAIL_BYTES = 5 * 1024 * 1024

export default {
  fetch: handleRequest,

  async email(message, env) {
    if (!/^reply\+[0-9a-f]{32}@/i.test(message.to)) return message.setReject('Unknown address')
    if (message.rawSize > MAX_EMAIL_BYTES) return message.setReject('Email too large')

    const email = await PostalMime.parse(message.raw)
    const refused = await handleReply(email, message.to, env)
    if (refused) message.setReject(refused)
  }
}
