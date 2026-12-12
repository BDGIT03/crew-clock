import ICAL from 'ical.js'
import { sendPush } from './push.js'
import { decrypt, fetchCalendar } from './accounts.js'

export async function runScheduler(env) {
  const db = env.crew_clock_db
  const now = Math.floor(Date.now() / 1000)

  const { results: users } = await db.prepare(`
    SELECT * FROM users
    WHERE reminders_enabled = 1
    AND EXISTS (
      SELECT 1 FROM subscriptions
      WHERE subscriptions.user_id = users.id
    )
    LIMIT 10
  `).all()

  for (const user of users) {
    try {
      const calendar = new ICAL.Component(ICAL.parse(
        await fetchCalendar(
          await decrypt(user.calendar_encrypted, env)
        )
      ))

      const { results: devices } = await db.prepare(
        'SELECT * FROM subscriptions WHERE user_id = ? LIMIT 3'
      ).bind(user.id).all()

      for (const component of calendar.getAllSubcomponents('vevent')) {
        if (component.getFirstPropertyValue('status') === 'CANCELLED')
          continue

        const event = new ICAL.Event(component)
        const start = Math.floor(event.startDate.toJSDate().getTime() / 1000)
        const end = Math.floor(event.endDate.toJSDate().getTime() / 1000)
        const shiftId = event.uid + ':' + start
        const employer = event.summary.match(/\[([^\]]+)\]\s*$/)?.[1] || 'Other'

        const employerSetting = await db.prepare(`
          SELECT reminders_enabled FROM employers
          WHERE user_id = ? AND name = ?
        `).bind(user.id, employer).first()

        if (employerSetting?.reminders_enabled === 0) continue

        for (const [action, due] of [
          ['in', start - user.reminder_before * 60],
          ['out', end + user.reminder_after * 60]
        ]) {
          if (now < due || now > due + 3600) continue
          if (action === 'in' && now >= end) continue

          await db.prepare(`
            INSERT INTO reminders
            (user_id, shift_id, action, due_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id, shift_id, action)
            DO UPDATE SET due_at = excluded.due_at
          `).bind(user.id, shiftId, action, due).run()

          const reminder = await db.prepare(`
            SELECT * FROM reminders
            WHERE user_id = ? AND shift_id = ? AND action = ?
          `).bind(user.id, shiftId, action).first()

          if (reminder.acknowledged || reminder.skipped) continue
          if (reminder.snoozed_until > now) continue

          if (reminder.last_sent &&
              !(reminder.snoozed_until > reminder.last_sent)) {
            if (!user.reminder_repeat) continue
            if (now - reminder.last_sent < user.reminder_repeat * 60)
              continue
          }

          const claimed = await db.prepare(`
            UPDATE reminders SET last_sent = ?
            WHERE user_id = ? AND shift_id = ? AND action = ?
            AND acknowledged = 0 AND skipped = 0
            AND COALESCE(last_sent, 0) = ?
            AND COALESCE(snoozed_until, 0) <= ?
            AND EXISTS (
              SELECT 1 FROM users
              WHERE id = ? AND reminders_enabled = 1
            )
          `).bind(
            now, user.id, shiftId, action,
            reminder.last_sent || 0, now, user.id
          ).run()

          if (!claimed.meta.changes) continue

          for (const device of devices) {
            try {
              const status = await sendPush(
                JSON.parse(device.subscription_json),
                {
                  title: action === 'in'
                    ? 'Time to clock in'
                    : 'Time to clock out',
                  body: 'Open Crew Clock to check your shift.',
                  tag: shiftId + ':' + action
                },
                env
              )

              if (status === 404 || status === 410) {
                await db.prepare(
                  'DELETE FROM subscriptions WHERE id = ?'
                ).bind(device.id).run()
              }
            } catch {
              console.error('Scheduled push failed')
            }
          }
        }
      }
    } catch {
      console.error('Calendar reminder sync failed')
    }
  }
}
