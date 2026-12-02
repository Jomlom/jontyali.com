const MAX_LENGTH = 1000
const MAX_REPLY_LENGTH = 4000
const MAX_REQUEST_BYTES = 8192
const HISTORY = 20
const THREAD_DAILY_LIMIT = 20
const SENDER_DAILY_LIMIT = 30
const TOTAL_DAILY_LIMIT = 100
const DAY = 24 * 60 * 60 * 1000

const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')
const hash = async text => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
const toMessage = row => ({ id: row.id, fromOwner: !!row.from_owner, body: row.body, created: row.created_at })
const date = ms => new Date(ms).toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const indent = text => text.split('\n').map(line => '    ' + line).join('\n')

export function clean(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B\u200E\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function network(ip) {
  if (!ip.includes(':')) return ip
  const [head, tail] = ip.split('::').map(part => part ? part.split(':') : [])
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : [...head, ...Array(8 - head.length).fill('0')]
  return groups.slice(0, 4).map(g => parseInt(g, 16).toString(16)).join(':')
}

async function readText(request) {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_REQUEST_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return new Blob(chunks).text()
}

function notification(thread, message, earlier) {
  const past = earlier.map(m => `${m.from_owner ? 'You' : 'Them'}, ${date(m.created_at)}\n${indent(m.body)}`)
  return [
    'New message from the chat box on jontyali.com',
    `Conversation #${thread.reply_token.slice(0, 6)}, started ${date(thread.created_at)}`,
    '',
    `NEW MESSAGE, ${date(message.created_at)}`,
    indent(message.body),
    '',
    past.length ? `EARLIER IN THIS CONVERSATION\n\n${past.join('\n\n')}` : 'This is their first message.',
    '',
    '-- ',
    'Reply to this email to answer.'
  ].join('\n')
}

export async function handleRequest(request, env) {
  const origin = request.headers.get('Origin')
  if (!env.ALLOWED_ORIGINS.split(',').includes(origin)) return new Response('forbidden', { status: 403 })

  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }
  const reply = (body, status = 200) => Response.json(body, { status, headers })

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...headers,
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '86400'
      }
    })
  }

  if (new URL(request.url).pathname !== '/messages') return reply({ error: 'not found' }, 404)
  if (request.method !== 'GET' && request.method !== 'POST') return reply({ error: 'method not allowed' }, 405)

  const from = network(request.headers.get('CF-Connecting-IP') || 'unknown')
  const limiter = request.method === 'GET' ? env.READ_LIMITER : env.LIMITER
  if (limiter && !(await limiter.limit({ key: from })).success) return reply({ error: 'too many requests' }, 429)

  const key = (request.headers.get('Authorization') || '').replace(/^Bearer /, '')
  const validKey = /^[0-9a-f]{64}$/.test(key)

  if (request.method === 'GET') {
    if (!validKey) return reply({ messages: [] })
    const { results } = await env.DB.prepare(
      'SELECT messages.* FROM messages JOIN threads ON threads.id = messages.thread_id WHERE visitor_hash = ? ORDER BY messages.id DESC LIMIT 200'
    ).bind(await hash(key)).all()
    return reply({ messages: results.reverse().map(toMessage) })
  }

  if (!validKey) return reply({ error: 'bad key' }, 401)

  const text = await readText(request)
  if (text === null) return reply({ error: 'too large' }, 413)
  let input = null
  try { input = JSON.parse(text) } catch (e) {}
  const raw = typeof input?.body === 'string' ? input.body : ''
  const body = raw.length <= MAX_LENGTH ? clean(raw) : ''
  if (!body) return reply({ error: 'bad message' }, 400)

  const now = Date.now()
  const since = now - DAY
  const sender = await hash(`${env.IP_SALT}|${new Date(now).toISOString().slice(0, 10)}|${from}`)
  await env.DB.prepare('UPDATE messages SET sender = NULL WHERE sender IS NOT NULL AND created_at < ?').bind(since).run()

  const used = await env.DB.prepare(
    'SELECT COUNT(*) AS total, COALESCE(SUM(sender = ?), 0) AS mine FROM messages WHERE from_owner = 0 AND created_at > ?'
  ).bind(sender, since).first()
  if (used.total >= TOTAL_DAILY_LIMIT || used.mine >= SENDER_DAILY_LIMIT) return reply({ error: 'daily limit reached' }, 429)

  const visitor = await hash(key)
  await env.DB.prepare('INSERT OR IGNORE INTO threads (visitor_hash, reply_token, created_at) VALUES (?, ?, ?)')
    .bind(visitor, hex(crypto.getRandomValues(new Uint8Array(16))), now).run()
  const thread = await env.DB.prepare('SELECT * FROM threads WHERE visitor_hash = ?').bind(visitor).first()

  const row = await env.DB.prepare(
    `INSERT INTO messages (thread_id, from_owner, body, created_at, sender)
     SELECT ?, 0, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM messages WHERE from_owner = 0 AND created_at > ? AND thread_id = ?) < ?
       AND (SELECT COUNT(*) FROM messages WHERE from_owner = 0 AND created_at > ? AND sender = ?) < ?
       AND (SELECT COUNT(*) FROM messages WHERE from_owner = 0 AND created_at > ?) < ?
     RETURNING *`
  ).bind(thread.id, body, now, sender,
    since, thread.id, THREAD_DAILY_LIMIT,
    since, sender, SENDER_DAILY_LIMIT,
    since, TOTAL_DAILY_LIMIT).first()
  if (!row) return reply({ error: 'daily limit reached' }, 429)

  const { results: earlier } = await env.DB.prepare(
    'SELECT * FROM messages WHERE thread_id = ? AND id < ? ORDER BY id DESC LIMIT ?'
  ).bind(thread.id, row.id, HISTORY).all()

  try {
    await env.EMAIL.send({
      to: env.OWNER_EMAIL,
      from: env.FROM_ADDRESS,
      replyTo: `reply+${thread.reply_token}@${env.REPLY_DOMAIN}`,
      subject: `Chat box message #${thread.reply_token.slice(0, 6)}`,
      text: notification(thread, row, earlier.reverse())
    })
  } catch (error) {
    console.error('email failed', error.code, error.message)
    await env.DB.prepare('DELETE FROM messages WHERE id = ?').bind(row.id).run()
    return reply({ error: 'could not send' }, 502)
  }

  return reply({ message: toMessage(row) }, 201)
}

export function stripQuoted(text) {
  const markers = [
    /^On [\s\S]{0,300}?wrote:[ \t]*$/m,
    /^>/m,
    /^-- ?$/m,
    /^-{2,} ?Original Message ?-{2,}/mi,
    /^_{10,}/m,
    /^From: .+$/m,
    /^Sent from my .+$/m
  ]
  const body = text.replace(/\r\n/g, '\n')
  const end = Math.min(body.length, ...markers.map(marker => body.search(marker)).filter(i => i >= 0))
  return body.slice(0, end).trim()
}

export async function handleReply(email, to, env) {
  const token = /^reply\+([0-9a-f]{32})@/i.exec(to)?.[1].toLowerCase()
  if (!token) return 'Unknown address'

  const header = name => email.headers.filter(h => h.key.toLowerCase() === name).map(h => h.value)
  const owner = env.OWNER_EMAIL.toLowerCase()

  const auth = header('authentication-results')[0] || ''
  const dmarc = auth.split(';').slice(1).map(part => part.trim()).filter(part => /^dmarc\s*=/i.test(part))
  const checked = dmarc.map(part => /\bheader\.from=([^\s;]+)/i.exec(part)?.[1].toLowerCase()).filter(Boolean)
  if (!/^\s*mx\.cloudflare\.net\s*;/i.test(auth) || !dmarc.length || !dmarc.every(part => /^dmarc\s*=\s*pass\b/i.test(part)) ||
      checked.some(domain => domain !== owner.split('@')[1])) return 'Sender could not be verified'

  if (header('from').length !== 1 || email.from?.address?.toLowerCase() !== owner) return 'Sender not allowed'

  if (header('auto-submitted').some(v => v.trim().toLowerCase() !== 'no') ||
      header('precedence').some(v => /auto|bulk|junk/i.test(v)) ||
      header('x-autoreply').length) return 'Automatic replies are ignored'

  const thread = await env.DB.prepare('SELECT id FROM threads WHERE reply_token = ?').bind(token).first()
  if (!thread) return 'Unknown conversation'

  const body = clean(stripQuoted(email.text || '')).slice(0, MAX_REPLY_LENGTH)
  if (!body) return 'No plain text reply found'

  await env.DB.prepare('INSERT OR IGNORE INTO messages (thread_id, from_owner, body, created_at, email_id) VALUES (?, 1, ?, ?, ?)')
    .bind(thread.id, body, Date.now(), email.messageId || null).run()
  return null
}
