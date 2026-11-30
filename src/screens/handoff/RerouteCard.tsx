import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Route } from 'lucide-react-native';
import { Column, Row, Stack } from '../../components/base/Layout';
import { colors, radii, shadows, sizes, spacing, typography } from '../../theme/tokens';
import type { AlertFilterCategory } from '../../store/settingsDefaults';
import { alertVisual } from '../cruise/alertVisual';

export interface RerouteCardProps {
  /** Card colours and icon follow the alert (crash coral, animal green). */
  category: AlertFilterCategory;
  /** "Crash 2.1 km ahead" */
  headline: string;
  /** "Port Rd" or "On your route" */
  detail: string;
  /** "Go around it - adds about 3 min." */
  hint: string;
  onReroute: () => void;
  onKeepGoing: () => void;
}

/**
 * Stage 5 reroute prompt (mockup board 5), shown in Shotgun while an offer
 * is live. The same offer is on the strip over the nav app (Android) and
 * on the banner. Only ever for crashes, closures, floods, fires, animals.
 */
export function RerouteCard({ category, headline, detail, hint, onReroute, onKeepGoing }: RerouteCardProps) {
  const visual = alertVisual(category);
  return (
    <View style={[styles.card, { borderColor: visual.color }]} accessibilityLiveRegion="assertive">
      <Stack gap="md">
        <Row gap="cozy" align="center">
          <View style={[styles.tile, { backgroundColor: visual.color }]}>
            <visual.Icon size={sizes.iconLg} strokeWidth={2.2} color={visual.onColor} />
          </View>
          <Column flex={1} gap="xxs">
            <Text style={styles.headline}>{headline}</Text>
            <Text style={styles.detail} numberOfLines={1}>
              {detail}
            </Text>
          </Column>
        </Row>

        <Row gap="compact" align="center" style={styles.hint}>
          <Route size={sizes.iconSm} strokeWidth={2.2} color={colors.accent} />
          <Text style={styles.hintText}>{hint}</Text>
        </Row>

        <Row gap="compact">
          <Pressable
            onPress={onReroute}
            style={[styles.button, styles.buttonPrimary]}
            accessibilityRole="button"
            accessibilityLabel="Reroute around it"
          >
            <Text style={[styles.buttonLabel, styles.buttonLabelPrimary]}>Reroute</Text>
          </Pressable>
          <Pressable
            onPress={onKeepGoing}
            style={[styles.button, styles.buttonSecondary]}
            accessibilityRole="button"
            accessibilityLabel="Keep going on this route"
          >
            <Text style={styles.buttonLabel}>Keep going</Text>
          </Pressable>
        </Row>
      </Stack>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radii.sheet,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 2,
    padding: spacing.roomy,
    ...shadows.card,
  },
  tile: {
    width: sizes.tileLg,
    height: sizes.tileLg,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headline: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.cardTitle,
    lineHeight: typography.fontSize.cardTitle + spacing.xxs,
    color: colors.textPrimary,
  },
  detail: {
    fontFamily: typography.fontFamily.body,
    fontSize: typography.fontSize.label,
    color: colors.textTertiary,
  },
  hint: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.cozy,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceInset,
  },
  hintText: {
    flex: 1,
    fontFamily: typography.fontFamily.body,
    fontSize: typography.fontSize.label,
    color: colors.textQuote,
  },
  button: {
    flex: 1,
    height: sizes.button,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonPrimary: {
    backgroundColor: colors.accent,
  },
  buttonSecondary: {
    backgroundColor: colors.surfaceTrack,
  },
  buttonLabel: {
    fontFamily: typography.fontFamily.bodyBold,
    fontSize: typography.fontSize.body,
    color: colors.textPrimary,
  },
  buttonLabelPrimary: {
    fontFamily: typography.fontFamily.heavy,
    color: colors.onAccent,
  },
});
