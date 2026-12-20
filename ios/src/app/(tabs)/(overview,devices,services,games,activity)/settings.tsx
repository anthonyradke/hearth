import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import Constants from 'expo-constants'
import { Group, Row } from '@/components/Row'
import { Txt } from '@/components/Txt'
import { confirm } from '@/lib/actions'
import { api, type Session } from '@/lib/api'
import { queryClient, useAlerts, useOverview, useSessions } from '@/lib/data'
import { ago } from '@/lib/format'
import { toast } from '@/lib/toast'
import { useServer } from '@/lib/server'
import { page, space, useTheme } from '@/theme'

export default function Settings() {
  const { c } = useTheme()
  const url = useServer((s) => s.url)
  const disconnect = useServer((s) => s.disconnect)
  const host = useOverview().data?.host

  const web = process.env.EXPO_OS === 'web'
  const leave = async () => {
    const ok = await confirm(web ? 'Sign out of Hearth?' : 'Disconnect from Hearth?',
      web ? 'You’ll need a new code from another device to sign in here again.'
        : 'The token is removed from this phone. You’ll need it again to reconnect.', web ? 'Sign out' : 'Disconnect', true)
    if (!ok) return
    if (web) { // forget this browser on the server too
      const mine = (await api.sessions().catch(() => null))?.sessions.find((x) => x.current)
      if (mine) await api.signOut(mine.id).catch(() => {})
    }
    queryClient.clear()
    disconnect()
  }

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.bg }}
      contentContainerStyle={page}>
      <View style={{ gap: space.section - 4 }}>
        <Group header="Server" footer="Hearth is only reachable over Tailscale, and only answers your own Tailscale login.">
          <Row label="Address" sub={web ? window.location.origin : url} />
          {host && <Row label="Host" value={host.hostname} sub={`${host.os} · kernel ${host.kernel}`} />}
          <Row label={web ? 'Sign out' : 'Disconnect'} destructive onPress={leave} />
        </Group>
        <SessionsGroup />
        <AlertsGroup />
        <Txt variant="foot" tone="label3" style={{ textAlign: 'center' }}>
          Hearth {Constants.expoConfig?.version ?? ''}
        </Txt>
      </View>
    </ScrollView>
  )
}

/** Browsers signed in to the web app, and a code to add another. */
function SessionsGroup() {
  const q = useSessions()
  const [code, setCode] = useState<string | null>(null)
  const fail = (e: unknown) => toast({ text: e instanceof Error ? e.message : 'That didn’t work', tone: 'error' })
  const add = async () => { try { setCode((await api.newCode()).code) } catch (e) { fail(e) } }
  const remove = async (s: Session) => {
    if (!await confirm(`Sign out ${s.label}?`, 'That browser needs a new code to get back in.', 'Sign out', true)) return
    try { await api.signOut(s.id) } catch (e) { fail(e) }
    queryClient.invalidateQueries({ queryKey: ['sessions'] })
  }
  return (
    <Group header="Signed-in browsers" footer={code ? 'Open Hearth on the other device and type this code. It works once, for ten minutes.'
      : 'To use Hearth like an app on an iPhone, open it in Safari, tap Share, then Add to Home Screen.'}>
      {(q.data?.sessions ?? []).map((s) => (
        <Row key={s.id} label={s.label} sub={s.current ? 'This one' : `Last used ${ago(s.seen)}`} onPress={s.current ? undefined : () => remove(s)}
          value={s.current ? undefined : 'Sign out'} chevron={false} />
      ))}
      <Row label={code ?? 'Add a device'} sub={code ? 'Tap for a new code' : undefined} onPress={add} chevron={false} />
    </Group>
  )
}

/** "23:00-08:00" → "11 PM to 8 AM" */
function hours(q: string): string {
  const f = (t: string) => {
    const [h, m] = t.split(':').map(Number)
    const d = new Date(2000, 0, 1, h, m)
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: m ? '2-digit' : undefined })
  }
  const [a, b] = q.split('-')
  return `${f(a)} to ${f(b)}`
}

function AlertsGroup() {
  const q = useAlerts()
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | string>('idle')
  const [copied, setCopied] = useState(false)
  const d = q.data
  const send = async () => {
    setState('sending')
    try {
      await api.testAlert()
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      setState('sent')
      queryClient.invalidateQueries({ queryKey: ['audit'] })
    } catch (e) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {})
      setState(e instanceof Error ? e.message : 'Failed')
    }
  }
  const copy = () => {
    if (!d?.ntfy) return
    Clipboard.setStringAsync(d.ntfy.topic).catch(() => {})
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <Group header="Alerts" footer={d?.ntfy
      ? 'In the ntfy app, tap + and subscribe to this topic (server ntfy.sh). Anyone who knows the topic can read the alerts, so they never include names or addresses.'
      : 'Alerts go through the free ntfy app. Add a topic under [alerts] in the server’s config to turn them on.'}>
      {d?.ntfy ? (
        <Row label="ntfy topic" onPress={copy} chevron={false}
          sub={copied ? 'Copied' : d.ntfy.topic} />
      ) : <Row label="ntfy" value="Not set up" />}
      {d?.ntfy && (
        <Row label={state === 'sending' ? 'Sending…' : state === 'sent' ? 'Sent. Check your phone.' : 'Send a test notification'}
          onPress={state === 'sending' ? undefined : send} chevron={false}
          sub={state !== 'idle' && state !== 'sending' && state !== 'sent' ? state : undefined} />
      )}
      {d?.quiet_hours && <Row label="Quiet hours" value={hours(d.quiet_hours)} sub="Warnings wait until morning. Critical alerts always come through." />}
      <Row label="Server-down check" value={d?.heartbeat ? (d.heartbeat.ok ? `Pinged ${ago(d.heartbeat.ts)}` : 'Ping failing') : 'Not set up'}
        sub="healthchecks.io emails you if the server stops checking in." />
    </Group>
  )
}
