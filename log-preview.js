(function () {

  const list = document.querySelector('.log-preview-list')
  const source = new URL('log/', location.href)

  fetch(source)
    .then(response => response.text())
    .then(html => {
      const page = new DOMParser().parseFromString(html, 'text/html')
      for (const entry of page.querySelectorAll('.chat > *')) {
        for (const attr of ['src', 'href']) {
          entry.querySelectorAll(`[${attr}]`).forEach(el => el.setAttribute(attr, new URL(el.getAttribute(attr), source)))
        }
        list.append(document.importNode(entry, true))
      }
    })

})()
