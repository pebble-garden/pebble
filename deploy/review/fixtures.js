/* global document, location, MutationObserver, window, URL, Request, Response */
// Injected only by the static review host. No session or remote requests.
const notice = document.createElement('aside')
notice.style.cssText = 'position:fixed;z-index:2147483647;bottom:0;right:0;background:#19191b;color:white;padding:6px;font:14px sans-serif'
const pr = location.hostname.split('.')[0].split('-')[1]
const link = document.createElement('a')
link.href = 'https://github.com/pebble-garden/pebble/pull/' + pr
link.style.color = 'white'
link.textContent = 'PR #' + pr
notice.append('Fictional preview · No sign-in · ', link)
document.addEventListener('DOMContentLoaded', () => document.body.append(notice))
if (location.hostname.startsWith('mobile-')) {
  const disable = () => document.querySelectorAll('form input, form button').forEach(control => {
    control.disabled = true
  })
  new MutationObserver(disable).observe(document, { childList: true, subtree: true })
}
const sample = {
  id: '9754c3b7-0a5e-4d15-89d2-8448c4831741', title: 'Fictional chess night',
  description: 'Practice with the example club.', category: 'Social', locationName: 'Sample Hall',
  startsAt: '2030-04-18T20:00:00Z', endsAt: null, address: null, city: null, imageUrl: null,
  source: 'fixture', sourceUrl: null, status: 'active', distanceMiles: null,
}
const request = window.fetch.bind(window)
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href)
  if (url.origin === location.origin && url.pathname === '/api/events') {
    const category = url.searchParams.get('category')
    return Promise.resolve(Response.json({
      items: category && category !== sample.category ? [] : [sample],
      nextCursor: null, categories: [sample.category],
    }))
  }
  if (url.pathname === '/api/events/' + sample.id) return Promise.resolve(Response.json(sample))
  return request(input, init)
}
