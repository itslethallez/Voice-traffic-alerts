import { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, View } from 'react-native';
import { useFonts } from 'expo-font';
import {
  Archivo_400Regular,
  Archivo_500Medium,
  Archivo_700Bold,
  Archivo_900Black,
} from '@expo-google-fonts/archivo';
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from '@expo-google-fonts/inter';
import { Rajdhani_600SemiBold, Rajdhani_700Bold } from '@expo-google-fonts/rajdhani';
import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { WazeAlert } from './src/api/waze/types';
import { DriveScreen } from './src/screens/DriveScreen';
import { NavigationSearchScreen } from './src/screens/NavigationSearchScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { useDriveLoop } from './src/screens/useDriveLoop';
import { NAVIGATE_MODE_ENABLED } from './src/config/featureFlags';
import { planHandoff } from './src/handoff/handoffRuntime';
import { useHandoffStore } from './src/store/useHandoffStore';
import { useTripStore } from './src/store/useTripStore';
import { useFacebookNotificationSource } from './src/notifications/useFacebookNotificationSource';
import { DesignSystemPreviewScreen } from './src/screens/DesignSystemPreviewScreen';
import { PingSpinner } from './src/components/brand/PingMark';
import { colors, sizes } from './src/theme/tokens';

const REPORT_FOCUS_DURATION_MS = 5000;

/** Debug toggle: set true to mount the design-system preview instead of the
 * app — the base components in src/components/base render against it. */
const SHOW_DESIGN_SYSTEM_PREVIEW = false;

export default function App() {
  const [fontsLoaded] = useFonts({
    Archivo_400Regular,
    Archivo_500Medium,
    Archivo_700Bold,
    Archivo_900Black,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Rajdhani_600SemiBold,
    Rajdhani_700Bold,
    // Stage 8 refresh type (tokens.ts typography.fontFamily).
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
    PlusJakartaSans_800ExtraBold,
  });
  // Map-first chrome: no bottom tab bar - the map owns the screen and
  // settings is reached through the map header's gear, matching the §8
  // hierarchy (secondary surfaces stay hidden until requested).
  const [tab, setTab] = useState<'map' | 'settings'>('map');
  const [focusedAlert, setFocusedAlert] = useState<WazeAlert | null>(null);
  const [showNavigationSearch, setShowNavigationSearch] = useState(false);

  // The trip lifecycle stays at the application level, and all screens stay
  // mounted. This preserves the existing Mapbox/location crash workaround
  // while making the primary navigation map → settings.
  useDriveLoop();
  const notificationSource = useFacebookNotificationSource();

  useEffect(() => {
    if (!focusedAlert) return;
    const timer = setTimeout(() => setFocusedAlert(null), REPORT_FOCUS_DURATION_MS);
    return () => clearTimeout(timer);
  }, [focusedAlert]);

  const focusAlertOnMap = (alert: WazeAlert) => {
    setFocusedAlert(alert);
    setTab('map');
  };

  if (!fontsLoaded) {
    // Fonts still loading: the ping on brand navy, same as the splash.
    return (
      <View style={styles.loading}>
        <PingSpinner size={sizes.pingLg} accessibilityLabel="Starting Shotgun" />
      </View>
    );
  }

  if (SHOW_DESIGN_SYSTEM_PREVIEW) {
    return (
      <SafeAreaProvider>
        <DesignSystemPreviewScreen />
        <StatusBar style="light" />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <View style={styles.root}>
        <View style={styles.content}>
          <View style={[styles.screen, tab !== 'map' && styles.hiddenScreen]}>
            <DriveScreen
              focusedAlert={focusedAlert}
              onFocusAlert={focusAlertOnMap}
              // Cruise: the destination search hands off to the driver's nav
              // app (Stage 4). Navigate (flagged off) keeps its own routes.
              onOpenSearch={() => setShowNavigationSearch(true)}
              onOpenSettings={() => setTab('settings')}
            />
          </View>
          <View style={[styles.screen, tab !== 'settings' && styles.hiddenScreen]}>
            <SettingsScreen
              onClose={() => setTab('map')}
              notificationSource={notificationSource}
            />
          </View>
        </View>
        <StatusBar style="light" />
        {showNavigationSearch ? (
          <View style={styles.screen}>
            <NavigationSearchScreen
              onClose={() => setShowNavigationSearch(false)}
              onPick={
                NAVIGATE_MODE_ENABLED
                  ? undefined
                  : (destination) => {
                      const origin = useTripStore.getState().driverPosition;
                      if (origin) {
                        void planHandoff(origin, destination);
                      } else {
                        // No fix yet: still hand off - the nav app routes
                        // from wherever the phone is; only the summary waits.
                        useHandoffStore.getState().startPlanning(destination);
                        useHandoffStore.getState().setError('Waiting for your location - you can still drive there.');
                      }
                    }
              }
            />
          </View>
        ) : null}
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    flex: 1,
  },
  screen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  hiddenScreen: {
    display: 'none',
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
});