import { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, TextInput, View } from 'react-native'
import { Icon } from '@/components/Icon'
import { Button } from '@/components/Tap'
import { Txt } from '@/components/Txt'
import { ApiError, call, unreachable } from '@/lib/api'
import { useServer } from '@/lib/server'
import { font, radius, space, useTheme } from '@/theme'

/** "iPhone, app", "Windows PC, Chrome": how this browser is listed under Settings. */
function deviceName(): string {
  const ua = navigator.userAgent
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'Linux'
  const app = window.matchMedia('(display-mode: standalone)').matches ? 'app' : /Edg\//.test(ua) ? 'Edge'
    : /Firefox/.test(ua) ? 'Firefox' : /Chrome/.test(ua) ? 'Chrome' : 'Safari'
  return `${os}, ${app}`
}

/** Signing a browser in: a one-time code, typed here or carried by the link (after #, so it never reaches a log). */
export default function Connect() {
  const { c } = useTheme()
  const save = useServer((s) => s.save)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const tried = useRef(false)

  const connect = useCallback(async (value: string) => {
    if (value.replace(/[^a-z0-9]/gi, '').length < 8) { setError('The code has eight letters and numbers.'); return }
    setBusy(true)
    setError(null)
    try {
      const { token } = await call<{ token: string }>('POST', '/pair', { code: value, label: deviceName() })
      await save('', token)
      window.location.replace('/') // a fresh start on Overview, whichever screen asked for the sign-in
    } catch (e) {
      setError(e instanceof ApiError && e.status === 403 ? 'Hearth only answers its owner’s Tailscale login. Check which account Tailscale uses on this device.'
        : unreachable(e) ? 'Can’t reach Hearth. Check that Tailscale is on.' : e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }, [save])

  useEffect(() => {
    const fromLink = window.location.hash.slice(1)
    if (!fromLink || tried.current) return
    tried.current = true
    window.history.replaceState(null, '', window.location.pathname)
    connect(fromLink)
  }, [connect])

  return (
    <ScrollView style={{ backgroundColor: c.bg }} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: space.xxl, gap: space.xxl, width: '100%', maxWidth: 420, alignSelf: 'center' }}>
      <View style={{ alignItems: 'center', gap: space.m }}>
        <View style={{ width: 72, height: 72, borderRadius: 18, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center' }}>
          <Icon sf="flame.fill" md="local_fire_department" size={34} color={c.onInk} />
        </View>
        <Txt variant="title" accessibilityRole="header" style={{ textAlign: 'center' }}>Sign in to Hearth</Txt>
        <Txt variant="callout" tone="label2" style={{ textAlign: 'center' }}>
          On a device that’s already signed in, open Settings and choose Add a device. Type its code here.
        </Txt>
      </View>
      <View style={{ gap: space.s }}>
        <TextInput value={code} onChangeText={setCode} placeholder="ABCD-2345" placeholderTextColor={c.label2} accessibilityLabel="Sign-in code"
          autoCapitalize="characters" autoCorrect={false} autoComplete="off" maxLength={12} returnKeyType="go" onSubmitEditing={() => connect(code)}
          style={{ ...font.title2, color: c.label, backgroundColor: c.panel, borderRadius: radius.input, height: 56, textAlign: 'center', letterSpacing: 2, textTransform: 'uppercase' }} />
        {error && <Txt variant="sub" tone="neg" accessibilityLiveRegion="polite" style={{ textAlign: 'center' }}>{error}</Txt>}
      </View>
      <Button label={busy ? 'Signing in…' : 'Sign in'} onPress={() => connect(code)} disabled={busy} />
    </ScrollView>
  )
}
