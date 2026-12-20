import { useState, type Ref } from 'react'
import { Pressable, useWindowDimensions, View, type PressableProps } from 'react-native'
import { TabList, Tabs, TabSlot, TabTrigger, type TabTriggerSlotProps } from 'expo-router/ui'
import type { SFSymbol } from 'expo-symbols'
import { Icon } from '@/components/Icon'
import { Txt } from '@/components/Txt'
import { useFleet, useOverview } from '@/lib/data'
import { space, useTheme, WIDE } from '@/theme'

// The browser's version of the tab bar: a sidebar when there's room, a bar along the bottom on a phone. Same five
// tabs, same stacks behind them. Content never runs under it, so nothing needs to be glass.
const TABS = [
  { name: '(overview)', href: '/(overview)', label: 'Overview', sf: 'square.grid.2x2', md: 'dashboard' },
  { name: '(devices)', href: '/(devices)/devices', label: 'Devices', sf: 'laptopcomputer.and.iphone', md: 'devices' },
  { name: '(services)', href: '/(services)/services', label: 'Services', sf: 'server.rack', md: 'dns' },
  { name: '(games)', href: '/(games)/games', label: 'Games', sf: 'gamecontroller', md: 'sports_esports' },
  { name: '(activity)', href: '/(activity)/activity', label: 'Activity', sf: 'clock', md: 'history' },
] as const

export default function TabLayout() {
  const { c } = useTheme()
  const wide = useWindowDimensions().width >= WIDE
  const issues = useOverview().data?.status.issues.length ?? 0
  const updates = useFleet().data?.updates ?? 0
  return (
    <Tabs style={{ flex: 1, flexDirection: wide ? 'row-reverse' : 'column', backgroundColor: c.bg }}>
      <TabSlot style={{ flex: 1 }} />
      <TabList style={wide
        ? { width: 216, flexDirection: 'column', justifyContent: 'flex-start', gap: 2, padding: space.m, paddingTop: space.xl, backgroundColor: c.bg, borderRightWidth: 1, borderColor: c.sep }
        : { flexDirection: 'row', justifyContent: 'space-around', backgroundColor: c.panel, borderTopWidth: 1, borderColor: c.sep, paddingTop: 6, paddingBottom: 'max(env(safe-area-inset-bottom), 6px)' as never }}>
        {TABS.map((t) => (
          <TabTrigger key={t.name} name={t.name} href={t.href as never} asChild>
            <TabButton label={t.label} sf={t.sf} md={t.md} wide={wide}
              badge={t.name === '(overview)' ? issues : t.name === '(devices)' ? updates : 0} alert={t.name === '(overview)'} />
          </TabTrigger>
        ))}
      </TabList>
    </Tabs>
  )
}

function TabButton({ label, sf, md, wide, badge, alert, isFocused, ref, ...rest }: TabTriggerSlotProps & PressableProps & {
  label: string; sf: SFSymbol; md: string; wide: boolean; badge: number; alert: boolean; ref?: Ref<View>
}) {
  const { c } = useTheme()
  const [hover, setHover] = useState(false)
  const color = isFocused ? c.label : c.label2
  const mark = badge > 0 && (
    <View style={[{ minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center', backgroundColor: alert ? c.neg : c.ink },
      !wide && { position: 'absolute', top: -5, left: 12 }]}>
      <Txt variant="foot" tone="onInk" num style={{ fontSize: 11, fontWeight: '700' }}>{badge}</Txt>
    </View>
  )
  return (
    <Pressable {...rest} ref={ref} accessibilityRole="tab" accessibilityState={{ selected: !!isFocused }}
      accessibilityLabel={badge ? `${label}, ${badge} ${alert ? 'issues' : 'updates'}` : label}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
      style={wide
        ? { flexDirection: 'row', alignItems: 'center', gap: space.m, height: 40, paddingHorizontal: space.m, borderRadius: 10, backgroundColor: isFocused ? c.fillStrong : hover ? c.fill : 'transparent' }
        : { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 46 }}>
      <View>
        <Icon sf={sf} md={md} size={wide ? 20 : 24} color={color} />
        {!wide && mark}
      </View>
      <Txt variant={wide ? 'callout' : 'foot'} style={{ color, flex: wide ? 1 : undefined, fontWeight: isFocused ? '600' : '500', fontSize: wide ? 15 : 11 }}>{label}</Txt>
      {wide && mark}
    </Pressable>
  )
}
