import { useState } from 'react'
import { RefreshControl, ScrollView, TextInput, useWindowDimensions, View } from 'react-native'
import { Dot } from '@/components/Dot'
import { Icon } from '@/components/Icon'
import { Segmented } from '@/components/native/Segmented'
import { Hairline } from '@/components/Panel'
import { Group, Row } from '@/components/Row'
import { StaleBanner, StateView } from '@/components/StateView'
import { Tap } from '@/components/Tap'
import { Txt } from '@/components/Txt'
import type { Service } from '@/lib/api'
import { useServices, usePull } from '@/lib/data'
import { bytes, span, until } from '@/lib/format'
import { healthColor, healthLabel } from '@/lib/status'
import { font, page, radius, space, useTheme, WIDE } from '@/theme'

/** "Running · 1.2 GB · 6 days", "Scheduled · in 8 h", "Stopped". */
export function serviceLine(s: Service): string {
  const parts = [healthLabel(s)]
  if (s.type === 'timer') {
    if (s.next_run) parts.push(`next ${until(s.next_run)}`)
    return parts.join(' · ')
  }
  if (s.health === 'ok' && s.type !== 'oneshot') {
    if (s.memory) parts.push(bytes(s.memory))
    if (s.since) parts.push(span(Date.now() / 1000 - s.since))
  }
  return parts.join(' · ')
}

/** Should be up and isn't, or is stuck between states. A stopped unit is off on purpose. */
const wrong = (s: Service) => s.health === 'down' || s.health === 'failed' || s.health === 'starting' || s.health === 'stopping'

/** "21 running · 2 stopped", "1 failed · 6 running". Trouble first, then what's fine, then what's off. */
function counts(list: Service[]): string {
  const n = (f: (s: Service) => boolean) => list.filter(f).length
  const parts: string[] = []
  const bad = n(wrong)
  if (bad) parts.push(`${bad} ${bad === 1 ? 'needs' : 'need'} a look`)
  const on = n((s) => s.health === 'ok')
  if (on) parts.push(`${on} running`)
  const off = n((s) => !wrong(s) && s.health !== 'ok')
  if (off) parts.push(`${off} stopped`)
  return parts.join(' · ') || 'Nothing here'
}

function ServiceRow({ s, host }: { s: Service; host?: string }) {
  const { c } = useTheme()
  return (
    <Row label={host ? `${s.name} · ${host}` : s.name} sub={serviceLine(s)} leading={<Dot color={healthColor(s.health, c)} />}
      href={`/service/${encodeURIComponent(s.unit)}` as never} />
  )
}

// Which groups are open survives leaving the tab and coming back (not a reload: a closed list is the calm default).
const opened = new Set<string>()

/** A group as one line until you open it: its name and what's in it. A group with trouble in it is open. */
function Fold({ id, title, list }: { id: string; title: string; list: Service[] }) {
  const { c } = useTheme()
  const bad = list.some(wrong)
  const [open, setOpen] = useState(opened.has(id) || bad)
  const toggle = () => {
    if (open) opened.delete(id)
    else opened.add(id)
    setOpen(!open)
  }
  return (
    <View style={{ backgroundColor: c.panel, borderRadius: radius.panel, borderCurve: 'continuous', overflow: 'hidden' }}>
      <Tap feedback="highlight" onPress={toggle} accessibilityState={{ expanded: open }}
        accessibilityLabel={`${title}, ${counts(list)}`} accessibilityHint={open ? 'Hides its services' : 'Shows its services'}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.m, minHeight: 58, paddingHorizontal: space.l, paddingVertical: space.s }}>
          <View style={{ flex: 1, gap: 1 }}>
            <Txt variant="headline">{title}</Txt>
            <Txt variant="foot" tone={bad ? 'neg' : 'label2'} num>{counts(list)}</Txt>
          </View>
          <Icon sf={open ? 'chevron.up' : 'chevron.down'} md={open ? 'expand_less' : 'expand_more'} size={14} color={c.label3} weight="bold" />
        </View>
      </Tap>
      {open && list.map((s) => <View key={s.unit}><Hairline inset={space.l} /><ServiceRow s={s} /></View>)}
    </View>
  )
}

export default function Services() {
  const q = useServices()
  const pull = usePull(q)
  const { c } = useTheme()
  const wide = useWindowDimensions().width >= WIDE
  const [which, setWhich] = useState('all')
  const [find, setFind] = useState('')
  const d = q.data
  const hosts = d?.hosts && d.hosts.length > 1 ? d.hosts : null
  const hostOf = (s: Service) => s.host ?? hosts?.[0].id
  const hostName = (id?: string) => hosts?.find((h) => h.id === id)?.name ?? id
  const all = d?.services ?? []
  const trouble = all.filter(wrong)
  const term = find.trim().toLowerCase()
  const found = term ? all.filter((s) => [s.name, s.systemd_unit ?? s.unit, s.description, s.section ?? s.group].some((x) => x?.toLowerCase().includes(term))) : []
  const shown = hosts ? hosts.filter((h) => which === 'all' || h.id === which) : [{ id: undefined as string | undefined, name: '', reachable: true }]
  const off = all.filter((s) => !wrong(s) && s.health !== 'ok').length

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag" style={{ backgroundColor: c.bg }}
      contentContainerStyle={page} refreshControl={<RefreshControl {...pull} />}>
      <StaleBanner q={q} />
      {!d ? <StateView q={q} shape="list" /> : (
        <View style={{ gap: space.section - 4 }}>
          <View style={{ gap: space.l }}>
            <View style={{ paddingHorizontal: space.xs, gap: 2 }}>
              <Txt variant="large" accessibilityRole="header">
                {trouble.length === 0 ? 'All running' : trouble.length === 1 ? '1 needs a look' : `${trouble.length} need a look`}
              </Txt>
              <Txt variant="callout" tone="label2" num>
                {`${all.length} services${hosts ? ` on ${hosts.map((h) => h.name).join(' and ')}` : ''}`}
                {off ? `, ${off} stopped on purpose` : ''}
              </Txt>
            </View>
            <View style={{ flexDirection: wide ? 'row' : 'column', gap: space.m }}>
              <View style={{ flex: wide ? 1 : undefined, flexDirection: 'row', alignItems: 'center', gap: space.s, height: 40,
                paddingHorizontal: space.m, backgroundColor: c.fill, borderRadius: radius.input }}>
                <Icon sf="magnifyingglass" md="search" size={16} color={c.label2} />
                <TextInput value={find} onChangeText={setFind} placeholder="Find a service" placeholderTextColor={c.label2}
                  accessibilityLabel="Find a service" autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing"
                  returnKeyType="search" style={{ ...font.callout, flex: 1, color: c.label, height: 40, outlineStyle: 'none' } as never} />
                {!!find && process.env.EXPO_OS === 'web' && (
                  <Tap feedback="opacity" onPress={() => setFind('')} accessibilityLabel="Clear" hitSlop={8}>
                    <Icon sf="xmark.circle.fill" md="cancel" size={16} color={c.label2} />
                  </Tap>
                )}
              </View>
              {hosts && !term && (
                <View style={{ width: wide ? 320 : undefined }}>
                  <Segmented options={[['all', 'All'], ...hosts.map((h) => [h.id, h.name] as [string, string])]} value={which} onChange={setWhich} />
                </View>
              )}
            </View>
          </View>

          {term ? (
            found.length ? (
              <Group header={found.length === 1 ? '1 match' : `${found.length} matches`}>
                {found.map((s) => <ServiceRow key={s.unit} s={s} host={hosts ? hostName(hostOf(s)) : undefined} />)}
              </Group>
            ) : <Txt variant="callout" tone="label2" style={{ textAlign: 'center', paddingTop: space.xxl }}>Nothing called “{find.trim()}”</Txt>
          ) : (
            <>
              {trouble.length > 0 && (
                <Group header="Needs a look">
                  {trouble.map((s) => <ServiceRow key={s.unit} s={s} host={hosts ? hostName(hostOf(s)) : undefined} />)}
                </Group>
              )}
              {shown.map((h) => {
                const mine = hosts ? all.filter((s) => hostOf(s) === h.id) : all
                const sections = [...new Set(mine.map((s) => s.section ?? s.group))]
                return (
                  <View key={h.id ?? 'one'} style={{ gap: space.m }}>
                    {hosts && (
                      <View style={{ paddingHorizontal: space.xs, gap: 2 }}>
                        <Txt variant="title2" accessibilityRole="header">{h.name}</Txt>
                        <Txt variant="callout" tone={h.reachable === false ? 'neg' : 'label2'} num>
                          {h.reachable === false ? 'Not answering: showing the last known state' : counts(mine)}
                        </Txt>
                      </View>
                    )}
                    {/* Wide: two columns that grow on their own, so opening a group never leaves a hole beside it. */}
                    <View style={{ flexDirection: 'row', gap: space.m, alignItems: 'flex-start' }}>
                      {(wide ? [0, 1] : [0]).map((col) => (
                        <View key={col} style={{ flex: 1, gap: space.m }}>
                          {sections.filter((_, i) => !wide || i % 2 === col).map((g) => (
                            <Fold key={g} id={`${h.id}/${g}`} title={g} list={mine.filter((s) => (s.section ?? s.group) === g)} />
                          ))}
                        </View>
                      ))}
                    </View>
                  </View>
                )
              })}
            </>
          )}
        </View>
      )}
    </ScrollView>
  )
}
