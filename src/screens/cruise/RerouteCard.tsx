import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Hand } from 'lucide-react-native';
import { Column, Row, Stack } from '../../components/base/Layout';
import type { RerouteReason } from '../../reroute/rerouteRules';
import type { AlertFilterCategory } from '../../store/settingsDefaults';
import { colors, radii, shadows, sizes, spacing, typography } from '../../theme/tokens';
import { alertVisual } from './alertVisual';

const CATEGORY: Record<RerouteReason, AlertFilterCategory> = {
  crash: 'accident',
  closure: 'closure',
  flood: 'hazard',
  fire: 'hazard',
  animal: 'roadkill',
};

export interface RerouteCardProps {
  /** null = the driver's own Reroute (no alert). */
  reason: RerouteReason | null;
  title: string;
  /** "Port Rd · Adds about 3 min". */
  detail: string;
  /** The quote box ("Tap reroute and I'll send you around it..."). */
  hint: string;
  primaryLabel: string;
  /** '' = no second button. */
  secondaryLabel: string;
  onPrimary: () => void;
  onSecondary: () => void;
}

/**
 * Stage 5 reroute card (mockup board 5): the offer ("Reroute" / "Keep
 * going") and, while Shotgun coaches the driver around it, the next turn
 * with "Stop".
 * Mockup deviation, on purpose: "Tap", not "Say", until voice control
 * exists - the hint never promises something that doesn't work.
 */
export function RerouteCard({ reason, title, detail, hint, primaryLabel, secondaryLabel, onPrimary, onSecondary }: RerouteCardProps) {
  const visual = alertVisual(reason ? CATEGORY[reason] : 'hazard');
  return (
    <View style={[styles.card, { borderColor: visual.color }]} accessibilityLiveRegion="assertive">
      <Stack gap="md">
        <Row gap="cozy" align="center">
          <View style={[styles.tile, { backgroundColor: visual.color }]}>
            <visual.Icon size={26} strokeWidth={2.2} color={visual.onColor} />
          </View>
          <Column flex={1} gap="xxs">
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.detail} numberOfLines={2}>
              {detail}
            </Text>
          </Column>
        </Row>

        <Row gap="compact" align="center" style={styles.hint}>
          <Hand size={18} strokeWidth={2.2} color={colors.accent} />
          <Text style={styles.hintText}>{hint}</Text>
        </Row>

        <Row gap="compact">
          <Pressable
            onPress={onPrimary}
            style={[styles.button, styles.buttonPrimary]}
            accessibilityRole="button"
            accessibilityLabel={primaryLabel}
          >
            <Text style={[styles.buttonLabel, styles.buttonLabelPrimary]}>{primaryLabel}</Text>
          </Pressable>
          {secondaryLabel ? (
            <Pressable
              onPress={onSecondary}
              style={[styles.button, styles.buttonSecondary]}
              accessibilityRole="button"
              accessibilityLabel={secondaryLabel}
            >
              <Text style={styles.buttonLabel}>{secondaryLabel}</Text>
            </Pressable>
          ) : null}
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
  title: {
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
