import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { ChevronLeft, Map as MapIcon, Radar, VolumeX } from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { Card } from '../components/base/Card';
import { Column, Row, Stack } from '../components/base/Layout';
import { Wordmark } from '../components/brand/Wordmark';
import { ScreenContainer } from '../components/base/ScreenContainer';
import { RangeSlider } from '../components/RangeSlider';
import { NAVIGATE_MODE_ENABLED, ROADKILL_ALERTS_ENABLED } from '../config/featureFlags';
import {
  ALERT_CATEGORIES,
  MAX_VOICE_RATE,
  MIN_VOICE_RATE,
  ROUTE_TYPES,
  type AlertCategory,
  type AlertFilterCategory,
  type RouteType,
} from '../store/settingsDefaults';
import { useSettingsStore } from '../store/useSettingsStore';
import {
  ALERT_DISTANCE_SETTINGS,
  alertDistanceMeters,
  type AlertDistanceSetting,
} from '../engine/alertDistance';
import { colors, radii, sizes, spacing, typography } from '../theme/tokens';
import { alertVisual } from './cruise/alertVisual';
import { BuildInfoCard } from './BuildInfoCard';
import type { FacebookNotificationSourceControls } from '../notifications/useFacebookNotificationSource';

/**
 * Stage 8 Settings - the mockup's language (boards 1-2) carried onto the
 * one secondary screen: sentence case, Plus Jakarta, the same tinted glyph
 * tiles as the "Ahead of you" rows, real switches, pill segmented controls.
 * The mockup has no Settings board, so the layout is composed from the
 * Cruise pieces rather than measured from a spec.
 */

/** The Waze-shaped voice toggles, drawn with their normalized category's
 * Cruise visual so a camera is the same amber tile here as on the map. */
const CATEGORY_VISUAL: Record<AlertCategory, AlertFilterCategory> = {
  POLICE: 'police',
  MOBILE_CAMERA: 'mobile_camera',
  FIXED_CAMERA: 'fixed_camera',
  ACCIDENT: 'accident',
  HAZARD: 'hazard',
  ROAD_CLOSED: 'closure',
  JAM: 'traffic',
};

const CATEGORY_LABEL: Record<AlertCategory, string> = {
  POLICE: 'Police',
  MOBILE_CAMERA: 'Mobile cameras',
  FIXED_CAMERA: 'Fixed cameras',
  ACCIDENT: 'Crashes',
  HAZARD: 'Hazards',
  ROAD_CLOSED: 'Road closures',
  JAM: 'Heavy traffic',
};

const ROUTE_TYPE_LABELS: Record<RouteType, string> = {
  quickest: 'Quickest',
  safest: 'Safest',
  sidestreets: 'Sidestreets',
};

const ALERT_DISTANCE_LABELS: Record<AlertDistanceSetting, string> = {
  close: 'Close',
  normal: 'Normal',
  far: 'Far',
};

/** Drops a redundant ".0" ("1", "5") but keeps a real decimal ("2.5"). */
function formatKmTrimmed(meters: number): string {
  const km = meters / 1000;
  return Number.isInteger(km) ? String(km) : km.toFixed(1);
}

type VoiceControl = 'volume' | 'rate';

interface SettingsScreenProps {
  onClose?: () => void;
  notificationSource: FacebookNotificationSourceControls;
}

function SectionHeading({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <Column gap="xxs" style={styles.sectionHeading}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {subtitle ? <Text style={styles.note}>{subtitle}</Text> : null}
    </Column>
  );
}

interface ToggleRowProps {
  Icon: LucideIcon;
  iconColor: string;
  tint: string;
  title: string;
  subtitle?: string;
  value: boolean;
  onToggle: () => void;
  divider?: boolean;
  accessibilityLabel: string;
}

/** Glyph tile · title (+ subline) · switch. The whole row toggles. */
function ToggleRow({
  Icon,
  iconColor,
  tint,
  title,
  subtitle,
  value,
  onToggle,
  divider,
  accessibilityLabel,
}: ToggleRowProps) {
  return (
    <Pressable
      onPress={onToggle}
      style={[styles.row, divider && styles.rowDivider]}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={accessibilityLabel}
    >
      <View style={[styles.tile, { backgroundColor: tint }]}>
        <Icon size={18} strokeWidth={2.2} color={iconColor} />
      </View>
      <Column flex={1} gap="xxs">
        <Text style={styles.rowTitle}>{title}</Text>
        {subtitle ? <Text style={styles.note}>{subtitle}</Text> : null}
      </Column>
      <Switch
        value={value}
        onValueChange={onToggle}
        trackColor={{ false: colors.surfaceTrack, true: colors.accent }}
        thumbColor={colors.white}
        ios_backgroundColor={colors.surfaceTrack}
        // The row carries the label and role; the switch itself is not a
        // second focus stop for a screen reader.
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      />
    </Pressable>
  );
}

interface SegmentedProps<T extends string> {
  options: readonly T[];
  labels: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
  accessibilitySuffix: string;
}

/** Pill track with the selected option filled teal (mockup primary button). */
function Segmented<T extends string>({ options, labels, value, onChange, accessibilitySuffix }: SegmentedProps<T>) {
  return (
    <Row gap="xxs" style={styles.segmentTrack}>
      {options.map((option) => {
        const selected = option === value;
        return (
          <Pressable
            key={option}
            onPress={() => onChange(option)}
            style={[styles.segment, selected && styles.segmentSelected]}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={`${labels[option]} ${accessibilitySuffix}`}
          >
            <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>{labels[option]}</Text>
          </Pressable>
        );
      })}
    </Row>
  );
}

export function SettingsScreen({ onClose, notificationSource }: SettingsScreenProps) {
  const categoriesEnabled = useSettingsStore((state) => state.categoriesEnabled);
  const alertDistance = useSettingsStore((state) => state.alertDistance);
  const voiceVolume = useSettingsStore((state) => state.voiceVolume);
  const voiceRate = useSettingsStore((state) => state.voiceRate);
  const masterMute = useSettingsStore((state) => state.masterMute);
  const showRangeOnMap = useSettingsStore((state) => state.showRangeOnMap);
  const defaultRouteType = useSettingsStore((state) => state.defaultRouteType);
  const setDefaultRouteType = useSettingsStore((state) => state.setDefaultRouteType);
  const toggleCategory = useSettingsStore((state) => state.toggleCategory);
  const setAlertDistance = useSettingsStore((state) => state.setAlertDistance);
  const setVoiceVolume = useSettingsStore((state) => state.setVoiceVolume);
  const setVoiceRate = useSettingsStore((state) => state.setVoiceRate);
  const toggleMasterMute = useSettingsStore((state) => state.toggleMasterMute);
  const toggleRangeOnMap = useSettingsStore((state) => state.toggleRangeOnMap);

  /** Volume/Rate expand in place to a RangeSlider; at most one open. */
  const [expandedVoiceControl, setExpandedVoiceControl] = useState<VoiceControl | null>(null);
  const toggleVoiceControl = (control: VoiceControl) =>
    setExpandedVoiceControl((current) => (current === control ? null : control));

  const sourceStatus =
    notificationSource.accessStatus === 'unsupported'
      ? 'Android only - not available in this build'
      : notificationSource.accessStatus === 'granted'
        ? 'Access on · unverified community source'
        : 'Access needed - tap to open Android settings';

  return (
    <ScreenContainer>
      <Row align="center" gap="sm" style={styles.header}>
        <Pressable
          onPress={onClose}
          style={styles.roundButton}
          accessibilityRole="button"
          accessibilityLabel="Back to the map"
        >
          <ChevronLeft size={24} strokeWidth={2.2} color={colors.textPrimary} />
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">
          Settings
        </Text>
      </Row>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Stack gap="lg">
          <Column gap="xs">
            <SectionHeading title="Spoken alerts" subtitle="What Shotgun says out loud. The map always shows everything." />
            <Card padding="xs">
              {ALERT_CATEGORIES.map((category, index) => {
                const visual = alertVisual(CATEGORY_VISUAL[category]);
                return (
                  <ToggleRow
                    key={category}
                    Icon={visual.Icon}
                    iconColor={visual.color}
                    tint={visual.tint}
                    title={CATEGORY_LABEL[category]}
                    value={categoriesEnabled[category]}
                    onToggle={() => toggleCategory(category)}
                    divider={index > 0}
                    accessibilityLabel={`${CATEGORY_LABEL[category]} announcements`}
                  />
                );
              })}
            </Card>
            <Card padding="xs">
              <ToggleRow
                Icon={VolumeX}
                iconColor={masterMute ? colors.caution : colors.textSecondary}
                tint={masterMute ? colors.cautionTint : colors.surfaceInset}
                title="Mute everything"
                // Silence must never read as all-clear: say plainly that
                // muting stops the voice, not the watching.
                subtitle={
                  masterMute
                    ? 'Voice is off. Shotgun is still watching - check the map.'
                    : 'Same as the speaker button on the map.'
                }
                value={masterMute}
                onToggle={toggleMasterMute}
                accessibilityLabel="Mute everything"
              />
            </Card>
          </Column>

          <Column gap="xs">
            <SectionHeading title="Alert distance" subtitle="Also sets how far the start-of-trip briefing looks." />
            <Card padding="md">
              <Stack gap="sm">
                <Segmented
                  options={ALERT_DISTANCE_SETTINGS}
                  labels={ALERT_DISTANCE_LABELS}
                  value={alertDistance}
                  onChange={setAlertDistance}
                  accessibilitySuffix="alert distance"
                />
                <Text style={styles.note}>
                  {`Cameras${ROADKILL_ALERTS_ENABLED ? ', hazards and roadkill' : ' and hazards'} from ${formatKmTrimmed(
                    alertDistanceMeters('FIXED_CAMERA', alertDistance)
                  )} km. Police, crashes, closures and traffic from ${formatKmTrimmed(
                    alertDistanceMeters('POLICE', alertDistance)
                  )} km.`}
                </Text>
              </Stack>
            </Card>
            <Card padding="xs">
              <ToggleRow
                Icon={Radar}
                iconColor={colors.accent}
                tint={colors.surfaceInset}
                title="Show range on map"
                subtitle="Draws your longest alert distance as a ring."
                value={showRangeOnMap}
                onToggle={toggleRangeOnMap}
                accessibilityLabel="Show range on map"
              />
            </Card>
          </Column>

          <Column gap="xs">
            <SectionHeading title="Voice" subtitle="Tap a number to change it." />
            <Card padding="md">
              <Row gap="sm">
                <Pressable
                  style={[styles.voiceCell, expandedVoiceControl === 'volume' && styles.voiceCellOpen]}
                  onPress={() => toggleVoiceControl('volume')}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: expandedVoiceControl === 'volume' }}
                  accessibilityLabel={`Voice volume ${Math.round(voiceVolume * 100)} percent`}
                >
                  <Text style={styles.voiceCaption}>Volume</Text>
                  <Row align="baseline" gap="xxs">
                    <Text style={styles.statValue}>{Math.round(voiceVolume * 100)}</Text>
                    <Text style={styles.statUnit}>%</Text>
                  </Row>
                </Pressable>
                <Pressable
                  style={[styles.voiceCell, expandedVoiceControl === 'rate' && styles.voiceCellOpen]}
                  onPress={() => toggleVoiceControl('rate')}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: expandedVoiceControl === 'rate' }}
                  accessibilityLabel={`Speaking rate ${voiceRate.toFixed(1)} times`}
                >
                  <Text style={styles.voiceCaption}>Speaking rate</Text>
                  <Row align="baseline" gap="xxs">
                    <Text style={styles.statValue}>{voiceRate.toFixed(1)}</Text>
                    <Text style={styles.statUnit}>×</Text>
                  </Row>
                </Pressable>
              </Row>
              {expandedVoiceControl === 'volume' ? (
                <View style={styles.expandedSlider}>
                  <RangeSlider
                    value={voiceVolume}
                    min={0}
                    max={1}
                    step={0.05}
                    onChange={setVoiceVolume}
                    minLabel="0"
                    maxLabel="100%"
                  />
                </View>
              ) : null}
              {expandedVoiceControl === 'rate' ? (
                <View style={styles.expandedSlider}>
                  <RangeSlider
                    value={voiceRate}
                    min={MIN_VOICE_RATE}
                    max={MAX_VOICE_RATE}
                    step={0.1}
                    onChange={setVoiceRate}
                    minLabel={`${MIN_VOICE_RATE.toFixed(1)}×`}
                    maxLabel={`${MAX_VOICE_RATE.toFixed(1)}×`}
                  />
                </View>
              ) : null}
            </Card>
          </Column>

          {/* In-app routing is Navigate-only (behind its flag since Stage 1).
              Cruise never offers a route choice, so the setting is hidden
              with the mode it belongs to. */}
          {NAVIGATE_MODE_ENABLED ? (
            <Column gap="xs">
              <SectionHeading
                title="Default route type"
                subtitle="Starting point when you search a destination. Can be changed per trip."
              />
              <Card padding="md">
                <Segmented
                  options={ROUTE_TYPES}
                  labels={ROUTE_TYPE_LABELS}
                  value={defaultRouteType}
                  onChange={setDefaultRouteType}
                  accessibilitySuffix="default route"
                />
              </Card>
            </Column>
          ) : null}

          <Column gap="xs">
            <SectionHeading title="Sources" />
            <Pressable
              onPress={() => void notificationSource.openAccessSettings()}
              accessibilityRole="button"
              accessibilityLabel={
                notificationSource.accessStatus === 'granted'
                  ? `Facebook notification access on. ${notificationSource.pendingCount} pending review.`
                  : `Facebook notifications. ${sourceStatus}.`
              }
            >
              <Card padding="md">
                <Row gap="sm" align="center">
                  <Column gap="xxs" flex={1}>
                    <Text style={styles.rowTitle}>Facebook notifications</Text>
                    <Text
                      style={[
                        styles.sourceStatus,
                        notificationSource.accessStatus === 'granted' ? styles.sourceOn : styles.sourceOff,
                      ]}
                    >
                      {sourceStatus}
                    </Text>
                    <Text style={styles.note}>
                      Sorted on your phone and held for review. They never become confirmed alerts on
                      their own.
                    </Text>
                  </Column>
                  <Column align="center" style={styles.pendingBadge}>
                    <Text style={styles.pendingValue}>{notificationSource.pendingCount}</Text>
                    <Text style={styles.pendingLabel}>pending</Text>
                  </Column>
                </Row>
              </Card>
            </Pressable>
          </Column>

          <Column gap="xs">
            <SectionHeading title="About" />
            {/* Attribution screen: brand lockup above the data credits. */}
            <Card padding="md">
              <Wordmark tagline />
            </Card>
            <Card padding="md">
              <Row gap="sm" align="center">
                <View style={[styles.tile, { backgroundColor: colors.surfaceInset }]}>
                  <MapIcon size={18} strokeWidth={2.2} color={colors.textSecondary} />
                </View>
                <Column flex={1} gap="xxs">
                  <Text style={styles.rowTitle}>Map data</Text>
                  <Text style={styles.note}>© Mapbox · © OpenStreetMap contributors</Text>
                </Column>
              </Row>
            </Card>
            <BuildInfoCard />
          </Column>
        </Stack>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingBottom: spacing.md,
  },
  roundButton: {
    width: sizes.chrome,
    height: sizes.chrome,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.heading,
    color: colors.textPrimary,
  },
  content: {
    paddingBottom: spacing.xxl,
  },
  sectionHeading: {
    paddingHorizontal: spacing.xxs,
  },
  sectionTitle: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.sheetTitle,
    color: colors.textPrimary,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: sizes.button + spacing.xs,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  rowDivider: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  tile: {
    width: sizes.tileSm,
    height: sizes.tileSm,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTitle: {
    fontFamily: typography.fontFamily.bodyBold,
    fontSize: typography.fontSize.body,
    color: colors.textPrimary,
  },
  note: {
    fontFamily: typography.fontFamily.body,
    fontSize: typography.fontSize.meta,
    lineHeight: typography.fontSize.meta + spacing.xxs,
    color: colors.textSecondary,
  },
  segmentTrack: {
    padding: spacing.xxs,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceInset,
  },
  segment: {
    flex: 1,
    height: sizes.button - spacing.xs,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentSelected: {
    backgroundColor: colors.accent,
  },
  segmentText: {
    fontFamily: typography.fontFamily.bodyBold,
    fontSize: typography.fontSize.label,
    color: colors.textTertiary,
  },
  segmentTextSelected: {
    fontFamily: typography.fontFamily.heavy,
    color: colors.onAccent,
  },
  voiceCell: {
    flex: 1,
    gap: spacing.xxs,
    padding: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceInset,
    borderWidth: 1,
    borderColor: colors.surfaceInset,
  },
  voiceCellOpen: {
    borderColor: colors.accent,
  },
  voiceCaption: {
    fontFamily: typography.fontFamily.bodySemibold,
    fontSize: typography.fontSize.caption,
    color: colors.textSecondary,
  },
  statValue: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.stat,
    lineHeight: typography.fontSize.stat + spacing.xxs,
    color: colors.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  statUnit: {
    fontFamily: typography.fontFamily.bodyBold,
    fontSize: typography.fontSize.lead,
    color: colors.accent,
  },
  expandedSlider: {
    marginTop: spacing.md,
  },
  sourceStatus: {
    fontFamily: typography.fontFamily.bodySemibold,
    fontSize: typography.fontSize.meta,
  },
  sourceOn: {
    color: colors.accent,
  },
  sourceOff: {
    color: colors.caution,
  },
  pendingBadge: {
    minWidth: sizes.tileLg,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xs,
    borderRadius: radii.tile,
    backgroundColor: colors.cautionTint,
  },
  pendingValue: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.title,
    lineHeight: typography.fontSize.title + spacing.xxs,
    color: colors.caution,
    fontVariant: ['tabular-nums'],
  },
  pendingLabel: {
    fontFamily: typography.fontFamily.bodySemibold,
    fontSize: typography.fontSize.caption,
    color: colors.onCautionTint,
  },
});
