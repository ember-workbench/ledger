// The Ledger site: the theme toggle, the tabs and the copy buttons.
// The file loads in <head>, so the pinned theme applies before the first paint.
;(function () {
  var root = document.documentElement
  var KEY = 'ledger-theme'

  // A page from file:// or a private window can refuse storage.
  function stored() {
    try {
      return localStorage.getItem(KEY)
    } catch (e) {
      return null
    }
  }

  var pinned = stored()
  if (pinned === 'light' || pinned === 'dark') root.dataset.theme = pinned

  function theme() {
    return root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  }

  function themeToggle(button) {
    function show() {
      var next = theme() === 'dark' ? 'light' : 'dark'
      button.textContent = next === 'dark' ? 'Dark' : 'Light'
      button.setAttribute('aria-label', 'Change to the ' + next + ' theme')
    }
    button.addEventListener('click', function () {
      root.dataset.theme = theme() === 'dark' ? 'light' : 'dark'
      try {
        localStorage.setItem(KEY, root.dataset.theme)
      } catch (e) {
        // The theme then applies to this page only.
      }
      show()
    })
    show()
  }

  // Tabs: the arrow keys move between the tabs, as the ARIA pattern says.
  function tabs(box) {
    var buttons = Array.prototype.slice.call(box.querySelectorAll('[role="tab"]'))
    function select(button, focus) {
      buttons.forEach(function (b) {
        var on = b === button
        b.setAttribute('aria-selected', String(on))
        b.tabIndex = on ? 0 : -1
        document.getElementById(b.getAttribute('aria-controls')).hidden = !on
      })
      if (focus) button.focus()
    }
    buttons.forEach(function (button, i) {
      button.addEventListener('click', function () {
        select(button)
      })
      button.addEventListener('keydown', function (event) {
        var step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (!step) return
        event.preventDefault()
        select(buttons[(i + step + buttons.length) % buttons.length], true)
      })
    })
    box.classList.add('js')
    select(buttons[0])
  }

  function copyButton(button) {
    button.addEventListener('click', function () {
      var code = button.parentElement.querySelector('code')
      if (!code || !navigator.clipboard) return
      navigator.clipboard.writeText(code.textContent.trim()).then(function () {
        button.textContent = 'Copied'
        setTimeout(function () {
          button.textContent = 'Copy'
        }, 1500)
      })
    })
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-theme-toggle]').forEach(themeToggle)
    document.querySelectorAll('[data-tabs]').forEach(tabs)
    document.querySelectorAll('[data-copy]').forEach(copyButton)
  })
})()
