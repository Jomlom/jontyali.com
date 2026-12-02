(function () {

  const form = document.querySelector('.chat-form')
  const list = document.querySelector('.log-preview-list')
  const note = document.querySelector('.chat-note')
  const input = form.elements.message
  const button = form.querySelector('button')

  const API = 'https://chat.jontyali.com/messages'
  const KEY = 'chat-key'
  const shown = new Set()

  let key = null
  try { key = localStorage.getItem(KEY) } catch (e) {}

  function makeKey() {
    key = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('')
    try { localStorage.setItem(KEY, key) } catch (e) {}
  }

  function show(message) {
    if (shown.has(message.id)) return
    shown.add(message.id)

    const text = document.createElement('p')
    text.textContent = message.body
    const time = document.createElement('span')
    time.className = 'time'
    time.textContent = new Date(message.created).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

    const inner = document.createElement('div')
    inner.append(text, time)
    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    bubble.append(inner)
    if (message.fromOwner) {
      const tag = document.createElement('span')
      tag.className = 'tag tag-direct'
      tag.textContent = 'To you directly'
      bubble.prepend(tag)
    }
    const entry = document.createElement('div')
    entry.className = message.fromOwner ? 'entry sent' : 'entry sent mine'
    entry.append(bubble)

    list.prepend(entry)
  }

  function warn(text) {
    note.textContent = text
    note.hidden = !text
  }

  async function load() {
    const response = await fetch(API, { headers: key ? { Authorization: 'Bearer ' + key } : {} })
    if (!response.ok) return
    form.hidden = false
    const data = await response.json()
    data.messages.forEach(show)
  }

  form.addEventListener('submit', async e => {
    e.preventDefault()
    const body = input.value.trim()
    if (!body) return
    if (!key) makeKey()

    button.disabled = true
    warn('')
    try {
      const response = await fetch(API, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body })
      })
      if (response.status === 429) {
        warn('Too many messages, try again later.')
      } else if (!response.ok) {
        throw new Error(response.status)
      } else {
        show((await response.json()).message)
        input.value = ''
        list.scrollTop = 0
      }
    } catch (err) {
      warn("Couldn't send, try again.")
    }
    button.disabled = false
  })

  if (['localhost', '127.0.0.1'].includes(location.hostname)) form.hidden = false
  load().catch(() => {})
  setInterval(() => {
    if (key && !document.hidden) load().catch(() => {})
  }, 20000)

})()
