import { useState } from 'react'
import { ActivityIndicator, RefreshControl, ScrollView, useWindowDimensions, View } from 'react-native'
import { Dot } from '@/components/Dot'
import { Icon } from '@/components/Icon'
import { Hairline } from '@/components/Panel'
import { ProviderMark } from '@/components/ProviderMark'
import { StaleBanner, StateView } from '@/components/StateView'
import { Button, Tap } from '@/components/Tap'
import { Txt } from '@/components/Txt'
import { api, type Device, type DeviceAction, type Fleet, type HostSummary, type Job, type Tool } from '@/lib/api'
import { confirm } from '@/lib/actions'
import { queryClient, useFleet, useOverview, usePull } from '@/lib/data'
import { ago, now, pct } from '@/lib/format'
import { toast } from '@/lib/toast'
import { page, radius, space, useTheme, WIDE } from '@/theme'

/** Every machine: is it on, what is it doing, is anything on it out of date. Wake, sleep and update from here. */
export default function Devices() {
  const q = useFleet()
  const pull = usePull(q)
  const { c } = useTheme()
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.bg }}
      contentContainerStyle={page} refreshControl={<RefreshControl {...pull} />}>
      <StaleBanner q={q} />
      {!q.data ? <StateView q={q} shape="list" /> : q.data.configured ? <Body f={q.data} /> : (
        <View style={{ alignItems: 'center', paddingTop: 80, gap: space.s }}>
          <Txt variant="title2">No devices yet</Txt>
          <Txt variant="callout" tone="label2" style={{ textAlign: 'center' }}>List them in /etc/hearth/fleet.toml on the server, then run install.sh.</Txt>
        </View>
      )}
    </ScrollView>
  )
}

const fail = (e: unknown) => toast({ text: e instanceof Error ? e.message : 'That didn’t work', tone: 'error' })
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))
const threads = (n: number) => (n === 1 ? '1 thread' : `${n} threads`)
const running = (j: Job | null) => j?.state === 'running'

async function start(machine: string, action: string, force = false) {
  await api.deviceAction(machine, action, force)
  await settle(700) // the job writes its "running" note a moment after systemd starts it
  await queryClient.invalidateQueries({ queryKey: ['fleet'] })
}

function Body({ f }: { f: Fleet }) {
  const wide = useWindowDimensions().width >= WIDE
  const [busy, setBusy] = useState(false)
  const todo = f.machines.flatMap((m) => m.tools.filter((t) => t.behind && t.can_update && m.online && !running(t.job)).map((t) => ({ m, t })))
  const held = todo.filter(({ m, t }) => t.guard && m.busy !== 0)
  const go = todo.filter((x) => !held.includes(x))

  const updateAll = async () => {
    setBusy(true)
    const done = await Promise.allSettled(go.map(({ m, t }) => start(m.id, `update-${t.id}`)))
    const bad = done.filter((d) => d.status === 'rejected').length
    const waits = held.map(({ m }) => m.name).join(' and ')
    toast(bad ? { text: `${bad} couldn’t start`, tone: 'error' }
      : { text: held.length ? `Updating. T3 on ${waits} waits: threads are running there.` : 'Updating everything' })
    setBusy(false)
  }
  const check = async () => {
    const before = f.checked
    setBusy(true)
    try {
      await api.checkUpdates()
      for (let i = 0; i < 15; i++) { // a machine that's off takes a few seconds to give up on
        await settle(2000)
        const d = await queryClient.fetchQuery({ queryKey: ['fleet'], queryFn: api.fleet, staleTime: 0 })
        if (d.checked !== before) break
      }
    } catch (e) { fail(e) }
    setBusy(false)
  }

  return (
    <View style={{ gap: space.section - 4 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.m, paddingHorizontal: space.xs }}>
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 240, gap: 2 }}>
          <Txt variant="large" accessibilityRole="header">
            {f.updates === 0 ? 'Up to date' : f.updates === 1 ? '1 update' : `${f.updates} updates`}
          </Txt>
          <Txt variant="callout" tone={f.latest_ok === false ? 'warn' : 'label2'} num>
            {f.latest_ok === false ? 'Couldn’t look up the newest versions' : `Checked ${ago(f.checked)}, and every hour`}
          </Txt>
        </View>
        <View style={{ flexDirection: 'row', gap: space.s }}>
          <Button label={busy ? 'Working…' : 'Check now'} secondary disabled={busy} onPress={check} />
          {go.length > 1 && <Button label="Update all" disabled={busy} onPress={updateAll} />}
        </View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.l, alignItems: 'stretch' }}>
        {f.machines.map((m) => (
          <View key={m.id} style={{ width: wide ? `calc(50% - ${space.l / 2}px)` as never : '100%' }}><DeviceCard m={m} /></View>
        ))}
      </View>
    </View>
  )
}

const KIND = {
  server: ['server.rack', 'dns'], laptop: ['laptopcomputer', 'laptop_mac'], desktop: ['desktopcomputer', 'desktop_windows'],
} as const

/** One line, most useful thing first: off, gaming, in use, threads running, load. */
function stateLine(m: Device, h?: HostSummary): string {
  if (!m.online) return m.last_seen ? `Offline, last seen ${ago(m.last_seen)}` : 'Offline'
  const parts = [({ gaming: 'Gaming, agents paused', using: 'In use, agents slowed down', away: 'On, free for agents' } as Record<string, string>)[m.mode ?? ''] ?? 'On']
  if (m.busy) parts.push(`${threads(m.busy)} running`)
  if (h?.cpu) parts.push(`CPU ${pct(h.cpu.percent)}`, `memory ${pct(h.memory?.percent)}`)
  return parts.join(' · ')
}

function DeviceCard({ m }: { m: Device }) {
  const { c } = useTheme()
  const h = useOverview().data?.hosts?.find((x) => x.id === m.host)
  const [sf, md] = KIND[m.kind] ?? KIND.server
  const offered = m.actions.filter((a) => !a.when || a.when === (m.online ? 'online' : 'offline') || running(a.job))
  const recent = m.actions.map((a) => a.job).filter((j): j is Job => !!j?.finished && now() - j.finished < 600)
    .sort((a, b) => b.finished! - a.finished!)[0]
  return (
    <View style={{ flex: 1, backgroundColor: c.panel, borderRadius: radius.panel, borderCurve: 'continuous', overflow: 'hidden', paddingBottom: space.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.m, padding: space.l, paddingBottom: space.m }}>
        <Icon sf={sf} md={md} size={24} color={m.online ? c.label : c.label3} />
        <View style={{ flex: 1, gap: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}>
            <Txt variant="headline" accessibilityRole="header">{m.name}</Txt>
            <Dot color={m.online ? c.pos : c.label3} />
          </View>
          <Txt variant="foot" tone="label2" num>{stateLine(m, h)}</Txt>
        </View>
        {offered.map((a) => <ActionPill key={a.id} m={m} a={a} />)}
      </View>
      {recent && recent.state !== 'ok' && (
        <Txt variant="foot" tone="neg" style={{ paddingHorizontal: space.l, paddingBottom: space.s }}>{recent.message}</Txt>
      )}
      {m.tools.map((t) => <View key={t.id}><Hairline inset={space.l + 24 + space.m} /><ToolRow m={m} t={t} /></View>)}
    </View>
  )
}

function Pill({ label, onPress, busy, strong, hint }: { label: string; onPress: () => void; busy?: boolean; strong?: boolean; hint: string }) {
  const { c } = useTheme()
  return (
    <Tap onPress={onPress} disabled={busy} accessibilityLabel={hint} hitSlop={6}
      style={{ height: 34, minWidth: 76, paddingHorizontal: space.l, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: strong && !busy ? c.ink : c.fill }}>
      {busy ? <ActivityIndicator size="small" color={c.label2} />
        : <Txt variant="callout" tone={strong ? 'onInk' : 'label'} style={{ fontWeight: '600' }}>{label}</Txt>}
    </Tap>
  )
}

function ActionPill({ m, a }: { m: Device; a: DeviceAction }) {
  const [sent, setSent] = useState(false)
  const run = async () => {
    if (a.confirm) {
      const who = m.busy ? `${threads(m.busy)} running there. ` : ''
      if (!await confirm(`${a.label} ${m.name}?`, who + a.confirm, a.label, !!m.busy)) return
    }
    setSent(true)
    try { await start(m.id, a.id) } catch (e) { fail(e) }
    setSent(false)
  }
  return <Pill label={a.label} onPress={run} busy={sent || running(a.job)} hint={`${a.label} ${m.name}`} />
}

function ToolRow({ m, t }: { m: Device; t: Tool }) {
  const { c } = useTheme()
  const [sent, setSent] = useState(false)
  const busy = sent || running(t.job)
  const j = t.job
  const problem = !busy && t.behind && j && j.state !== 'ok' && j.finished && now() - j.finished < 3600 ? j.message : null
  const update = async () => {
    const stops = t.guard && m.busy !== 0
    const what = m.busy ? `${threads(m.busy)} running there will be interrupted` : 'Any threads running there will be interrupted'
    if (stops && !await confirm(`Update ${t.name} on ${m.name}?`, `${what} while T3 restarts.`, 'Update anyway', true)) return
    setSent(true)
    try { await start(m.id, `update-${t.id}`, stops) } catch (e) { fail(e) }
    setSent(false)
  }
  const line = !t.current ? (t.missing ? 'Not installed' : m.online ? 'Version unknown' : 'Not seen yet')
    : busy ? `${t.current}, updating` : t.behind ? `${t.current}, ${t.latest} is out` : t.current
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.m, minHeight: 54, paddingHorizontal: space.l, paddingVertical: space.s }}>
      <View style={{ width: 24, alignItems: 'center' }}>
        <ProviderMark icon={t.icon} size={22} color={m.online && !t.missing ? c.label : c.label3} bg={c.panel} dim={!m.online || t.missing} />
      </View>
      <View style={{ flex: 1, gap: 1 }}>
        <Txt variant="row">{t.name}</Txt>
        <Txt variant="foot" tone="label2" num>{line}</Txt>
        {problem && <Txt variant="foot" tone={j!.state === 'busy' ? 'warn' : 'neg'}>{problem}</Txt>}
      </View>
      {t.can_update && m.online && (t.behind || busy)
        ? <Pill label="Update" strong busy={busy} onPress={update} hint={`Update ${t.name} on ${m.name}`} />
        : t.behind ? <Txt variant="foot" tone="label2" style={{ maxWidth: 150, textAlign: 'right' }}>{t.note ?? 'Update it when it’s on'}</Txt>
        : t.current ? <Icon sf="checkmark" md="check" size={16} color={c.label2} /> : null}
    </View>
  )
}
