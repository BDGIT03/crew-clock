import ICAL from 'ical.js'
import './style.css'

const API = 'https://crew-clock.delangeaudio.workers.dev'

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <header>
    <div class="brand">CREW CLOCK</div>
    <span class="subtitle">Your shift companion</span>
  </header>
  <main>
    <section id="setup" class="panel">
      <h2>Connect your calendar</h2>
      <p>Connect your personal LASSO calendar to get started.</p>
      
      <label for="calendar-url">LASSO calendar subscription link</label>
      <input id="calendar-url" type="url"
        placeholder="webcal://m4.lasso.io/...">
      <label for="invite-code">Beta invitation code</label>
      <input id="invite-code" type="password"
        placeholder="Invitation code">
      <button id="register">Create account</button>
      <p>Already have an access token?</p>
      <input id="token" type="password" placeholder="Access token">
      <button id="connect">Connect calendar</button>
    </section>
    <div id="status"></div>
    <section class="panel" id="clock-controls" hidden>
      <h2>Time clock</h2>
      <button id="clock-in">Clock in ↗</button>
      <button id="clock-out">Clock out ↗</button>
      <p id="punch-status">Confirm your punch after completing it in LASSO.</p>
      <button id="confirm-in" class="secondary">Confirm clocked in</button>
      <button id="confirm-out" class="secondary">Confirm clocked out</button>
    </section>
    <section id="next"></section>
    <section id="shifts"></section>
    <button id="refresh" hidden>Refresh schedule</button>
    <section class="panel">
      <h2>Settings</h2>

      <div class="setting-row">
        <div>
          <strong>Enable reminders</strong>
          <p id="reminder-state">Reminders are off</p>
        </div>
        <input type="checkbox" id="reminders-enabled" class="toggle">
      </div>

      <div id="reminder-options">
        <label>Clock-in reminder</label>
        <select id="reminder-before">
          <option value="0">At shift start</option>
          <option value="5">5 minutes before</option>
          <option value="10">10 minutes before</option>
          <option value="15">15 minutes before</option>
          <option value="30">30 minutes before</option>
        </select>

        <label>Clock-out reminder</label>
        <select id="reminder-after">
          <option value="0">At scheduled finish</option>
          <option value="5">5 minutes after</option>
          <option value="10">10 minutes after</option>
          <option value="15">15 minutes after</option>
        </select>

        <label>Repeat reminder</label>
        <select id="reminder-repeat">
          <option value="0">Do not repeat</option>
          <option value="5">Every 5 minutes</option>
          <option value="10">Every 10 minutes</option>
          <option value="15">Every 15 minutes</option>
        </select>
      </div>

      <hr>

      <label for="clock-url">LASSO time clock URL</label>
      <input id="clock-url" type="url" placeholder="Paste your LASSO clock link">
      <button id="save-settings">Save settings</button>
    </section>
    <button id="disconnect" hidden>Disconnect calendar</button>
  </main>
`

const el = (id: string) => document.getElementById(id)!
const tokenInput = el('token') as HTMLInputElement

let activeShift: ICAL.Event | undefined
let countdownStart = 0
let countdownEnd = 0
let token = localStorage.getItem('crew-token') || ''
let accountMode = localStorage.getItem('crew-account-mode') || 'registered'

function node(tag: string, text: string, cls = '') {
  const n = document.createElement(tag)
  n.textContent = text
  n.className = cls
  return n
}

async function loadCalendar() {
  el('status').textContent = 'Syncing calendar…'
  el('next').replaceChildren()
  el('shifts').replaceChildren()

  try {
    const response = await fetch(`${API}${'/user/calendar'}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(90000)
    })

    if (!response.ok) {
      throw new Error(`Connection failed (${response.status})`)
    }

    const calendar = new ICAL.Component(
      ICAL.parse(await response.text())
    )

    const events = calendar.getAllSubcomponents('vevent')
      .map(component => new ICAL.Event(component))
      .filter(event =>
        event.component.getFirstPropertyValue('status') !== 'CANCELLED'
      )
      .sort((a, b) =>
        a.startDate.toJSDate().getTime() -
        b.startDate.toJSDate().getTime()
      )

    localStorage.setItem('crew-token', token)
    el('setup').hidden = true
    el('refresh').hidden = false
    el('disconnect').hidden = false


    await loadServerSettings()
    const now = new Date()

    const upcoming = events.filter(
      event => event.endDate.toJSDate() > now
    )

    el('status').textContent =
      `Synced · ${events.length} shifts found`


    const next = upcoming[0]

    activeShift = next
    el('clock-controls').hidden = !next
    updatePunchStatus()

    if (next) {
      const start = next.startDate.toJSDate()
      countdownStart = start.getTime()
      countdownEnd = next.endDate.toJSDate().getTime()
      const minutes = Math.ceil(
        (start.getTime() - Date.now()) / 60000
      )

      const panel = el('next')
      panel.className = 'panel featured'
      panel.append(
        node('small', minutes <= 0 ? 'CURRENT SHIFT' : 'NEXT SHIFT'),
        node('h2', next.summary),
        node('div', minutes <= 0
          ? 'Shift in progress'
          : `Starts in ${Math.floor(minutes / 60)}h ${minutes % 60}m`,
          'countdown'),
        node('p', start.toLocaleString())
      )
    }


    renderEmployers(events)
    el('shifts').append(node('h2', 'Shifts'))


    if (!upcoming.length) {
      el('shifts').append(node('p', 'No upcoming shifts.'))
    }

    for (const event of events.filter(
      event => event.endDate.toJSDate().getTime() > Date.now() - 3600000
    )) {
      const card = node('article', '', 'panel shift')
      const start = event.startDate.toJSDate()
      const end = event.endDate.toJSDate()

      card.append(
        node('small', start.toLocaleDateString('en-CA', {
          weekday: 'long', month: 'short', day: 'numeric'
        })),
        node('h3', event.summary),
        node('div', `${start.toLocaleTimeString([], {
          hour: '2-digit', minute: '2-digit'
        })} – ${end.toLocaleTimeString([], {
          hour: '2-digit', minute: '2-digit'
        })}`),
        node('p', event.location || '')
      )


      addShiftControls(card, event)
      el('shifts').append(card)

    }
  } catch (error) {
    el('status').textContent =
      error instanceof Error ? error.message : 'Sync failed'
    el('setup').hidden = false
  }
}


el('connect').onclick = () => {
  token = tokenInput.value.trim()
  accountMode = 'registered'
  localStorage.setItem('crew-account-mode', accountMode)
  if (token) void loadCalendar()
}

el('refresh').onclick = () => void loadCalendar()


el('disconnect').onclick = async () => {
  if (!confirm('Disconnect this account and disable its reminders?')) return
  try {
    await accountRequest('/user/settings', {
      enabled: false, before: 15, after: 0, repeat: 10
    })
    const reg = await navigator.serviceWorker.getRegistration()
    const sub = await reg?.pushManager.getSubscription()
    await sub?.unsubscribe()
    clearCrewStorage()
    location.reload()
  } catch {
    el('status').textContent = 'Could not disconnect safely. Try again.'
  }
}

const clockInput = el('clock-url') as HTMLInputElement
clockInput.value = localStorage.getItem('crew-clock-url') || ''

el('save-settings').onclick = () => {
  try {
    const url = new URL(clockInput.value.trim())
    if (url.origin !== 'https://m4.lasso.io' ||
        !url.pathname.startsWith('/app/timeclock/')) {
      throw new Error('Invalid URL')
    }
    localStorage.setItem('crew-clock-url', url.href)
    el('status').textContent = 'Settings saved'
    el('save-settings').textContent = '✓ Saved'
    setTimeout(() => {
      el('save-settings').textContent = 'Save settings'
    }, 2000)
  } catch {
    el('status').textContent = 'Enter a valid LASSO time clock URL'
  }
}

function openClock() {
  const url = localStorage.getItem('crew-clock-url')
  if (!url) {
    clockInput.focus()
    clockInput.scrollIntoView({ behavior: 'smooth' })
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

el('clock-in').onclick = openClock
el('clock-out').onclick = openClock

function punchKey() {
  return activeShift
    ? 'crew-punch-' + activeShift.uid + '-' + activeShift.startDate.toString()
    : ''
}

function updatePunchStatus() {
  const key = punchKey()
  const state = key ? localStorage.getItem(key) : null
  el('punch-status').textContent = state
    ? state
    : 'No punch confirmed for this shift'
}

async function confirmPunch(action: string) {
  const key = punchKey()
  if (!key) return

  if (!activeShift) return
  try {
    await accountRequest('/user/reminder', {
      shiftId: shiftIdentifier(activeShift),
      action: action === 'Clock-in' ? 'in' : 'out',
      command: 'confirm'
    })
  } catch {
    el('punch-status').textContent = 'Confirmation failed. Try again.'
    return
  }
  localStorage.setItem(key,
    action + ' confirmed at ' + new Date().toLocaleTimeString())
  updatePunchStatus()
}

el('confirm-in').onclick = () => confirmPunch('Clock-in')
el('confirm-out').onclick = () => confirmPunch('Clock-out')

setInterval(() => {
  const display = document.querySelector('.countdown')
  if (!display || !countdownStart) return
  const now = Date.now()
  const started = now >= countdownStart
  const target = started ? countdownEnd : countdownStart
  const mins = Math.max(0, Math.ceil((target - now) / 60000))
  const duration = Math.floor(mins / 60) + 'h ' + mins % 60 + 'm'
  display.textContent = now >= countdownEnd
    ? 'Scheduled shift ended'
    : started ? 'Ends in ' + duration : 'Starts in ' + duration
}, 1000)


const reminderToggle = el('reminders-enabled') as HTMLInputElement
const reminderBefore = el('reminder-before') as HTMLSelectElement
const reminderAfter = el('reminder-after') as HTMLSelectElement
const reminderRepeat = el('reminder-repeat') as HTMLSelectElement

reminderToggle.checked =
  localStorage.getItem('crew-reminders-enabled') === 'true'

reminderBefore.value =
  localStorage.getItem('crew-reminder-before') || '15'

reminderAfter.value =
  localStorage.getItem('crew-reminder-after') || '0'

reminderRepeat.value =
  localStorage.getItem('crew-reminder-repeat') || '10'


function renderReminderSettings() {
  const enabled = reminderToggle.checked
  el('reminder-state').textContent = enabled
    ? 'Automatic reminders enabled'
    : 'All reminders disabled'
  reminderBefore.disabled = !enabled
  reminderAfter.disabled = !enabled
  reminderRepeat.disabled = !enabled
  el('reminder-options').style.opacity = enabled ? '1' : '0.4'
}

async function saveReminderPreferences() {
  if (!token) {
    reminderToggle.checked = false
    renderReminderSettings()
    return
  }

  try {
    await accountRequest('/user/settings', {
      enabled: reminderToggle.checked,
      before: Number(reminderBefore.value),
      after: Number(reminderAfter.value),
      repeat: Number(reminderRepeat.value)
    })
    renderReminderSettings()
  } catch {
    el('reminder-state').textContent = 'Settings not saved'
    await loadServerSettings().catch(() => {})
  }
}

reminderToggle.onchange = () => void saveReminderPreferences()
reminderBefore.onchange = () => void saveReminderPreferences()
reminderAfter.onchange = () => void saveReminderPreferences()
reminderRepeat.onchange = () => void saveReminderPreferences()

reminderToggle.checked = false
renderReminderSettings()

el('register').onclick = async () => {
  const calendarUrl = (el('calendar-url') as HTMLInputElement).value.trim()
  const inviteCode = (el('invite-code') as HTMLInputElement).value.trim()
  const button = el('register') as HTMLButtonElement

  if (!calendarUrl || !inviteCode) {
    el('status').textContent = 'Enter your calendar link and invitation code.'
    return
  }

  button.disabled = true
  button.textContent = 'Connecting…'
  el('status').textContent = 'Creating your private account…'

  try {
    const response = await fetch(`${API}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ calendarUrl, inviteCode }),
      signal: AbortSignal.timeout(90000)
    })

    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Registration failed')


    clearCrewStorage()
    clockInput.value = ''
    token = result.token

    accountMode = 'registered'

    localStorage.setItem('crew-token', token)
    localStorage.setItem('crew-account-mode', accountMode)
    localStorage.setItem('crew-reminders-enabled', 'false')

    reminderToggle.checked = false
    renderReminderSettings()

    ;(el('calendar-url') as HTMLInputElement).value = ''
    ;(el('invite-code') as HTMLInputElement).value = ''

    await loadCalendar()
  } catch (error) {
    el('status').textContent =
      error instanceof Error ? error.message : 'Registration failed'
  } finally {
    button.disabled = false
    button.textContent = 'Create account'
  }
}

const pushPanel = document.createElement('section')
pushPanel.className = 'panel'
pushPanel.innerHTML = `
  <h2>Notifications</h2>
  <p id="push-status">Connect notifications on this device.</p>
  <button id="enable-push">Enable device notifications</button>
  <button id="test-push" class="secondary">Send test notification</button>
  <p>iPhone: open in Safari and use Share → Add to Home Screen.
  Open Lazy Clock from your Home Screen before enabling notifications.</p>
  <p>Android: open in Chrome and choose Install app or Add to Home Screen.</p>
`

document.querySelector('main')!.append(pushPanel)

async function accountRequest(path: string, body?: unknown) {
  const response = await fetch(API + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })

  const result = await response.json()

  if (!response.ok) {
    throw new Error(result.error || 'Request failed')
  }

  return result
}

function pushMessage(message: string) {
  el('push-status').textContent = message
}

function decodePushKey(key: string) {
  const padded = key + '='.repeat((4 - key.length % 4) % 4)
  return Uint8Array.from(
    atob(padded.replace(/-/g, '+').replace(/_/g, '/')),
    c => c.charCodeAt(0)
  )
}

if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.register(
    import.meta.env.BASE_URL + 'sw.js'
  ).catch(() => pushMessage('Service worker registration failed'))
}

el('enable-push').onclick = async () => {
  try {
    if (accountMode !== 'registered' || !token) {
      throw new Error('Create your Lazy Clock account first.')
    }

    if (!('Notification' in window) ||
        !('PushManager' in window)) {
      throw new Error(
        'Install Lazy Clock on your Home Screen and open it there.'
      )
    }

    const permission = await Notification.requestPermission()

    if (permission !== 'granted') {
      throw new Error('Notification permission was not granted.')
    }

    const registration = await navigator.serviceWorker.ready

    const { publicKey } = await accountRequest('/vapid-key')

    let subscription =
      await registration.pushManager.getSubscription()

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodePushKey(publicKey)
      })
    }

    await accountRequest('/user/subscribe', subscription.toJSON())

    pushMessage('Device notifications connected.')
  } catch (error) {
    pushMessage(error instanceof Error ? error.message : 'Setup failed')
  }
}

el('test-push').onclick = async () => {
  try {
    pushMessage('Sending test notification…')

    const result = await accountRequest('/user/test-push', {})

    pushMessage(
      result.delivered > 0
        ? 'Test accepted by push service. Check your notifications.'
        : 'Delivery failed: ' + JSON.stringify(result.statuses)
    )
  } catch (error) {
    pushMessage(error instanceof Error ? error.message : 'Test failed')
  }
}


type ReminderState = {
  shift_id: string
  action: string
  acknowledged: number
  skipped: number
  snoozed_until: number | null
}

let reminderStates: ReminderState[] = []
let employerStates: {name: string, reminders_enabled: number}[] = []

function clearCrewStorage() {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('crew-')) localStorage.removeItem(key)
  }
}

function shiftIdentifier(event: ICAL.Event) {
  return event.uid + ':' +
    Math.floor(event.startDate.toJSDate().getTime() / 1000)
}

async function loadServerSettings() {
  const [settings, reminders, employers] = await Promise.all([
    accountRequest('/user/settings'),
    accountRequest('/user/reminders'),
    accountRequest('/user/employers')
  ])

  reminderToggle.checked = settings.enabled
  reminderBefore.value = String(settings.before)
  reminderAfter.value = String(settings.after)
  reminderRepeat.value = String(settings.repeat)

  reminderStates = reminders
  employerStates = employers
  renderReminderSettings()
}

function addShiftControls(card: HTMLElement, event: ICAL.Event) {
  const shiftId = shiftIdentifier(event)

  for (const action of ['in', 'out']) {
    const state = reminderStates.find(
      r => r.shift_id === shiftId && r.action === action
    )

    const label = action === 'in' ? 'Clock in' : 'Clock out'

    const status = state?.acknowledged ? 'Confirmed'
      : state?.skipped ? 'Skipped'
      : (state?.snoozed_until || 0) > Date.now() / 1000
        ? 'Snoozed' : 'Pending'

    card.append(node('p', label + ' · ' + status))

    for (const [command, title] of [
      ['confirm', 'Confirm'],
      ['snooze', 'Snooze 10 min'],
      ['skip', 'Skip'],
      ['reset', 'Reset']
    ]) {
      const button = node('button', title, 'secondary')
      button.onclick = async () => {
        try {
          await accountRequest('/user/reminder', {
            shiftId, action, command
          })
          await loadCalendar()
        } catch {
          el('status').textContent = 'Could not save reminder action'
        }
      }
      card.append(button)
    }
  }
}

function renderEmployers(events: ICAL.Event[]) {
  document.getElementById('employer-settings')?.remove()

  const panel = node('section', '', 'panel')
  panel.id = 'employer-settings'
  panel.append(node('h2', 'Employer reminders'))

  const names = [...new Set(events.map(event =>
    event.summary.match(/\[([^\]]+)\]\s*$/)?.[1] || 'Other'
  ))]

  for (const name of names) {
    const row = node('div', '', 'setting-row')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.className = 'toggle'
    checkbox.checked = employerStates.find(
      e => e.name === name
    )?.reminders_enabled !== 0

    checkbox.onchange = async () => {
      try {
        await accountRequest('/user/employers', {
          name, enabled: checkbox.checked
        })
      } catch {
        checkbox.checked = !checkbox.checked
      }
    }

    row.append(node('span', name), checkbox)
    panel.append(row)
  }

  el('disconnect').before(panel)
}

const deleteButton = node('button', 'Delete my account', 'secondary')
deleteButton.onclick = async () => {
  if (!confirm('Permanently delete your Lazy Clock account?')) return

  try {
    const response = await fetch(API + '/user/account', {
      method: 'DELETE',
      headers: {Authorization: 'Bearer ' + token}
    })

    if (!response.ok) throw new Error('Deletion failed')

    const reg = await navigator.serviceWorker.getRegistration()
    const sub = await reg?.pushManager.getSubscription()
    await sub?.unsubscribe().catch(() => {})

    clearCrewStorage()
    location.reload()
  } catch {
    el('status').textContent = 'Account deletion failed. Try again.'
  }
}

el('disconnect').after(deleteButton)

const recoveryButton = node('button', 'Copy private access token', 'secondary')
recoveryButton.onclick = async () => {
  if (!token) return
  await navigator.clipboard.writeText(token)
  el('status').textContent = 'Private token copied. Keep it secure.'
}

el('disconnect').after(recoveryButton)

setInterval(() => {
  if (token && !document.hidden) void loadCalendar()
}, 15 * 60 * 1000)

if (token) void loadCalendar()
