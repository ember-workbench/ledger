// The Ledger site: the tabs and the copy button of the landing page. The search of the header and
// the footer is the palette of the Workbench, on ember-workbench.dev.
;(function () {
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
      var code = button.closest('.win').querySelector('code')
      if (!code || !navigator.clipboard) return
      navigator.clipboard.writeText(code.textContent.trim()).then(function () {
        button.textContent = 'Copied'
        setTimeout(function () {
          button.textContent = 'Copy'
        }, 1500)
      })
    })
  }

  document.querySelectorAll('[data-tabs]').forEach(tabs)
  document.querySelectorAll('[data-copy]').forEach(copyButton)
})()
