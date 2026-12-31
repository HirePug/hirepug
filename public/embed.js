// Shows a company's open jobs on its own website. Usage:
// <script src="https://…/embed.js" data-org="company" async></script>
;(() => {
  const script = document.currentScript
  const { org, target } = script.dataset
  const { origin } = new URL(script.src)

  const url = new URL(`/embed/${encodeURIComponent(org)}`, origin)
  for (const name of [
    'department',
    'location',
    'open',
    'theme',
    'accent',
    'link-color',
    'group-by',
    'layout',
  ]) {
    const value = script.getAttribute(`data-${name}`)
    if (value) url.searchParams.set(name, value)
  }

  const iframe = document.createElement('iframe')
  iframe.src = url.href
  iframe.title = 'Open jobs'
  // Without a fixed colour scheme, dark websites would give it a white
  // background.
  iframe.style.cssText =
    'display:block;width:100%;height:300px;border:0;color-scheme:light'

  window.addEventListener('message', ({ origin: from, source, data }) => {
    if (from !== origin || source !== iframe.contentWindow) return
    if (data?.type !== 'hirepug') return
    if (Number.isFinite(data.height)) iframe.style.height = `${data.height}px`
    if (Number.isFinite(data.show)) {
      // A page cannot scroll the website around it, so it asks for this.
      const y = iframe.getBoundingClientRect().top + data.show
      if (y < 0 || y > window.innerHeight) window.scrollBy(0, y - 80)
    }
  })

  function insert() {
    if (!target) return script.after(iframe)
    const element = document.querySelector(target)
    if (element) element.append(iframe)
    else console.error(`HirePug: there is no element "${target}".`)
  }
  if (target && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', insert)
  } else insert()
})()
