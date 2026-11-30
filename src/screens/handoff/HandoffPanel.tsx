import { useEffect, useState } from 'react';
import { AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { PingSpinner } from '../../components/brand/PingMark';
import { ChevronLeft, Layers, Map as MapIcon, MapPin, Navigation2, ShieldCheck, type LucideIcon } from 'lucide-react-native';
import { Column, Row, Stack } from '../../components/base/Layout';
import { requestBannerPermission } from '../../banner/nativeBanner';
import { openOverlaySettings, overlayPermissionGranted, overlaySupported } from '../../overlay/nativeRideOverlay';
import { driveWith, endHandoff } from '../../handoff/handoffRuntime';
import { NAV_APP_LABELS, orderedNavApps, type NavAppId } from '../../handoff/navApps';
import { useHandoffStore } from '../../store/useHandoffStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { alpha, colors, radii, sizes, spacing, typography } from '../../theme/tokens';

const APP_ICONS: Record<NavAppId, LucideIcon> = {
  waze: Navigation2,
  google: MapPin,
  apple: MapIcon,
};

export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function formatRouteDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  return meters < 10_000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters / 1000)} km`;
}

/**
 * Stage 4 handoff sheet (mockup board 3): where you're going, what Shotgun
 * already knows is on the way, and which app drives. Shotgun never offers
 * a different route here - the counts are road awareness, not a choice.
 */
export function HandoffPanel() {
  const status = useHandoffStore((state) => state.status);
  const destination = useHandoffStore((state) => state.destination);
  const route = useHandoffStore((state) => state.route);
  const onRoute = useHandoffStore((state) => state.onRoute);
  const error = useHandoffStore((state) => state.error);
  const preferred = useSettingsStore((state) => state.preferredNavApp);
  const [openFailed, setOpenFailed] = useState<NavAppId | null>(null);
  const [bannersOff, setBannersOff] = useState(false);
  // Android only: the always-on strip over the nav app needs "Display over
  // other apps". Re-checked when the driver comes back from Settings.
  const [overlayOff, setOverlayOff] = useState(false);
  useEffect(() => {
    if (!overlaySupported()) return;
    const check = () => void overlayPermissionGranted().then((granted) => setOverlayOff(!granted));
    check();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') check();
    });
    return () => sub.remove();
  }, []);

  // Banners over the nav app need notification permission - ask now, the
  // moment it starts to matter, and say plainly if it's off.
  useEffect(() => {
    let live = true;
    void requestBannerPermission().then((granted) => {
      if (live) setBannersOff(!granted);
    });
    return () => {
      live = false;
    };
  }, []);

  if (!destination) return null;
  const apps = orderedNavApps(Platform.OS, preferred);

  const summary =
    status === 'planning'
      ? 'Getting the route…'
      : route
        ? `${formatDuration(route.durationSeconds)} · ${formatRouteDistance(route.distanceMeters)}${
            route.via ? ` via ${route.via}` : ''
          }`
        : (error ?? '');

  const handleDrive = async (app: NavAppId) => {
    setOpenFailed(null);
    const opened = await driveWith(app);
    if (!opened) setOpenFailed(app);
  };

  return (
    <View style={styles.panel}>
      <Stack gap="md">
        <Row gap="sm" align="center">
          <Pressable
            onPress={() => endHandoff('cancelled')}
            style={styles.backButton}
            accessibilityRole="button"
            accessibilityLabel="Cancel destination"
          >
            <ChevronLeft size={22} strokeWidth={2.2} color={colors.textPrimary} />
          </Pressable>
          <Column flex={1} gap="xxs">
            <Text style={styles.title} numberOfLines={2} accessibilityRole="header">
              {destination.label}
            </Text>
            <Row gap="xs" align="center">
              {status === 'planning' ? <PingSpinner size={sizes.spinner} accessibilityLabel="Getting the route" /> : null}
              <Text style={[styles.summary, status === 'error' && styles.summaryError]} numberOfLines={2}>
                {summary}
              </Text>
            </Row>
          </Column>
        </Row>

        {onRoute ? (
          <Column gap="xs">
            <Text style={styles.eyebrow}>On your route so far</Text>
            <Row gap="xs">
              <CountTile value={onRoute.cameras} label={onRoute.cameras === 1 ? 'camera' : 'cameras'} color={colors.camera} tint={colors.cautionTint} />
              <CountTile value={onRoute.police} label={onRoute.police === 1 ? 'police report' : 'police reports'} color={colors.police} tint={colors.policeTint} />
              <CountTile
                value={onRoute.hazards}
                label={onRoute.hazards === 1 ? 'hazard' : 'hazards'}
                color={colors.critical}
                tint={alpha(colors.critical, 0.16)}
              />
            </Row>
            {/* Only what's been fetched so far is counted - say so, so a
                zero never reads as "the whole route is clear". */}
            <Text style={styles.note}>Shotgun checks the rest of the way as you drive.</Text>
          </Column>
        ) : null}

        <Column gap="xs">
          <Text style={styles.eyebrow}>Drive with</Text>
          {apps.map((app) => {
            const Icon = APP_ICONS[app];
            const isPreferred = app === preferred;
            return (
              <Pressable
                key={app}
                onPress={() => void handleDrive(app)}
                style={[styles.appButton, isPreferred && styles.appButtonPreferred]}
                accessibilityRole="button"
                accessibilityLabel={`Drive with ${NAV_APP_LABELS[app]}${isPreferred ? ', last used' : ''}`}
              >
                <View style={styles.appIcon}>
                  <Icon size={18} strokeWidth={2.2} color={colors.textPrimary} />
                </View>
                <Text style={styles.appLabel}>{NAV_APP_LABELS[app]}</Text>
                {isPreferred ? <Text style={styles.lastUsed}>Last used</Text> : null}
              </Pressable>
            );
          })}
          {openFailed ? (
            <Text style={styles.summaryError}>{`Couldn't open ${NAV_APP_LABELS[openFailed]} - try another app.`}</Text>
          ) : null}
        </Column>

        {overlayOff ? (
          <Pressable
            onPress={openOverlaySettings}
            style={styles.overlayAsk}
            accessibilityRole="button"
            accessibilityLabel="Show Shotgun over your nav app. Opens Android settings to allow Display over other apps."
          >
            <Layers size={18} strokeWidth={2.2} color={colors.accent} />
            <Column flex={1} gap="xxs">
              <Text style={styles.overlayAskTitle}>Show Shotgun over your nav app</Text>
              <Text style={styles.reassureText}>
                Keeps the next alert on screen while you drive. Allow "Display over other apps" for Shotgun.
              </Text>
            </Column>
          </Pressable>
        ) : null}

        <Row gap="sm" align="center" style={styles.reassure}>
          <ShieldCheck size={18} strokeWidth={2.2} color={colors.allClear} />
          <Text style={styles.reassureText}>
            {bannersOff
              ? "Shotgun rides along and calls out what's ahead. Notifications are off, so it can't show alerts over your nav app."
              : "Shotgun rides along in the background, calls out what's ahead and shows it over your nav app."}
          </Text>
        </Row>
      </Stack>
    </View>
  );
}

function CountTile({ value, label, color, tint }: { value: number; label: string; color: string; tint: string }) {
  return (
    <View style={[styles.countTile, { backgroundColor: tint }]} accessible accessibilityLabel={`${value} ${label}`}>
      <Text style={[styles.countValue, { color }]}>{value}</Text>
      <Text style={styles.countLabel} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    paddingHorizontal: spacing.roomy,
    paddingTop: spacing.roomy,
    paddingBottom: spacing.xl,
  },
  backButton: {
    width: sizes.button,
    height: sizes.button,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceControl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.cardTitle,
    color: colors.textPrimary,
  },
  summary: {
    flexShrink: 1,
    fontFamily: typography.fontFamily.body,
    fontSize: typography.fontSize.label,
    color: colors.textSecondary,
  },
  summaryError: {
    fontFamily: typography.fontFamily.bodySemibold,
    fontSize: typography.fontSize.meta,
    color: colors.caution,
  },
  eyebrow: {
    fontFamily: typography.fontFamily.bodyBold,
    fontSize: typography.fontSize.meta,
    color: colors.textSecondary,
  },
  note: {
    fontFamily: typography.fontFamily.body,
    fontSize: typography.fontSize.caption,
    color: colors.textSecondary,
  },
  countTile: {
    flex: 1,
    padding: spacing.sm,
    borderRadius: radii.lg,
    gap: spacing.xxs,
  },
  countValue: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.cardTitle,
  },
  countLabel: {
    fontFamily: typography.fontFamily.bodyMedium,
    fontSize: typography.fontSize.caption,
    color: colors.textTertiary,
  },
  appButton: {
    minHeight: sizes.button + spacing.sm,
    borderRadius: radii.xl,
    borderWidth: 2,
    borderColor: colors.surfaceTrack,
    backgroundColor: colors.surfaceRaised,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.cozy,
    paddingHorizontal: spacing.md,
  },
  appButtonPreferred: {
    borderColor: colors.accent,
  },
  appIcon: {
    width: sizes.tileSm,
    height: sizes.tileSm,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceTrack,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appLabel: {
    flex: 1,
    fontFamily: typography.fontFamily.bodyBold,
    fontSize: typography.fontSize.lead,
    color: colors.textPrimary,
  },
  lastUsed: {
    fontFamily: typography.fontFamily.bodySemibold,
    fontSize: typography.fontSize.caption,
    color: colors.accent,
  },
  overlayAsk: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.lg,
    borderWidth: 2,
    borderColor: colors.accent,
    backgroundColor: colors.surfaceRaised,
    minHeight: sizes.button,
  },
  overlayAskTitle: {
    fontFamily: typography.fontFamily.bodyBold,
    fontSize: typography.fontSize.label,
    color: colors.textPrimary,
  },
  reassure: {
    padding: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: alpha(colors.allClear, 0.12),
  },
  reassureText: {
    flex: 1,
    fontFamily: typography.fontFamily.body,
    fontSize: typography.fontSize.meta,
    color: colors.textTertiary,
  },
});
