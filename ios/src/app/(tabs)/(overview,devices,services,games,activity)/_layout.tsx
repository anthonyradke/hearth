import { router, Stack, useRoute } from 'expo-router'
import { Icon } from '@/components/Icon'
import { Tap } from '@/components/Tap'
import { font, space, useTheme } from '@/theme'

const SYSTEM = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'

/** The browser has no native toolbar, so the gear lives in the header of every other screen. */
function HeaderSettings() {
  const { c } = useTheme()
  return (
    <Tap feedback="opacity" onPress={() => router.push('/settings')} accessibilityLabel="Settings" hitSlop={10} style={{ padding: space.s, marginRight: space.s }}>
      <Icon sf="gearshape" md="settings" size={22} color={c.label} />
    </Tap>
  )
}

// One stack per tab. Detail screens (a metric, a service, a game, Network, Backups, Settings) are shared routes, so
// they push inside whichever tab you opened them from and back returns there.
export const unstable_settings = {
  anchor: 'index',
  devices: { anchor: 'devices' },
  services: { anchor: 'services' },
  games: { anchor: 'games' },
  activity: { anchor: 'activity' },
}

export default function TabStack() {
  const { c } = useTheme()
  // Listing the screens below fixes their order, and then the Stack starts on the first one (Overview) in every tab
  // unless it's told otherwise, so pass this tab's anchor explicitly. The route here is the tab, e.g. '(services)'.
  const group = useRoute().name.replace(/^\(|\)$/g, '') as keyof typeof unstable_settings
  const settings = unstable_settings[group]
  const anchor = typeof settings === 'object' ? settings.anchor : unstable_settings.anchor
  return (
    <Stack initialRouteName={anchor} screenOptions={{
      contentStyle: { backgroundColor: c.bg },
      headerLargeTitle: true,
      headerTransparent: process.env.EXPO_OS === 'ios',
      headerShadowVisible: false,
      ...(process.env.EXPO_OS === 'web' && {
        headerStyle: { backgroundColor: c.bg }, headerTitleStyle: { ...font.headline, color: c.label, fontFamily: SYSTEM },
        headerRight: () => <HeaderSettings />,
      }),
      headerLargeTitleShadowVisible: false,
      headerLargeStyle: { backgroundColor: 'transparent' },
      headerTintColor: c.ink,
      headerBackButtonDisplayMode: 'minimal',
    }}>
      <Stack.Screen name="index" options={{ title: 'Overview' }} />
      <Stack.Screen name="devices" options={{ title: 'Devices' }} />
      <Stack.Screen name="services" options={{ title: 'Services' }} />
      <Stack.Screen name="games" options={{ title: 'Games' }} />
      <Stack.Screen name="activity" options={{ title: 'Activity' }} />
      <Stack.Screen name="metric/[key]" options={{ headerLargeTitle: false, title: '' }} />
      <Stack.Screen name="service/[unit]" options={{ title: '' }} />
      <Stack.Screen name="game/[id]" options={{ title: '' }} />
      <Stack.Screen name="network" options={{ title: 'Network' }} />
      <Stack.Screen name="backups" options={{ title: 'Backups' }} />
      <Stack.Screen name="settings" options={{ title: 'Settings', headerRight: undefined }} />
      <Stack.Screen name="lists/[id]" options={{ title: '' }} />
    </Stack>
  )
}
