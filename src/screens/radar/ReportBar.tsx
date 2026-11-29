import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CarFront, Megaphone, Siren, TrafficCone, TriangleAlert, type LucideIcon } from 'lucide-react-native';
import { useTripStore, type ManualReportCategory } from '../../store/useTripStore';
import { colors, shadows, spacing, typography } from '../../theme/tokens';

const ICON_SIZE = 22;
const ICON_STROKE_WIDTH = 2;
/** The cruising mockup's report FAB (Im140.png): a small circle at the
 * map's bottom-right, just above the sheet - ~14% of the mockup screen's
 * width, well under the old 112px dial. Fixed size so it can't grow on
 * tablets. */
export const REPORT_DIAL_SIZE = 64;
const CATEGORY_BUTTON_SIZE = 56;

/** How long a just-filed cell offers UNDO before reverting to its resting
 * label - long enough to catch a second glance-free tap, short enough that
 * it never lingers as a stale affordance for a report the driver meant to
 * keep. */
const UNDO_WINDOW_MS = 4000;

interface ReportCellDef {
  category: ManualReportCategory;
  label: string;
  Icon: LucideIcon;
  stroke: string;
}

/** Per-category icon colours reuse the AlertPill coding (AlertPill.tsx's
 * PILL_META): police informational blue, accident/traffic critical red,
 * hazard caution amber. */
const CELLS: ReportCellDef[] = [
  { category: 'POLICE', label: 'POLICE', Icon: Siren, stroke: colors.coolBlue },
  { category: 'ACCIDENT', label: 'ACCIDENT', Icon: CarFront, stroke: colors.red },
  { category: 'HAZARD', label: 'HAZARD', Icon: TriangleAlert, stroke: colors.amber },
  {
    // JAM is already a first-class alert type. This cast keeps the requested
    // UI-only change local while the older manual-report store type catches up.
    category: 'JAM' as ManualReportCategory,
    label: 'JAM',
    Icon: TrafficCone,
    stroke: colors.red,
  },
];

/**
 * The Drive screen's report control: a small circular FAB at the map's
 * bottom-right just above the sheet, matching the cruising mockup's
 * floating button (Im140.png - dark translucent circle, soft border,
 * filled send-cursor arrow, no label). Tapping it fans the four category
 * buttons out above it in normal flow (the column grows upward inside
 * the bottom-anchored overlay panel, so the FAB itself never moves);
 * tapping a category files the report via useTripStore's pushManualReport
 * and collapses back to the resting FAB. Tapping the FAB again while
 * expanded collapses it with no report filed.
 */
export function ReportBar() {
  const [expanded, setExpanded] = useState(false);
  const pushManualReport = useTripStore((state) => state.pushManualReport);
  const removeManualReport = useTripStore((state) => state.removeManualReport);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [pendingLabel, setPendingLabel] = useState<string | null>(null);
  const undoTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (undoTimeoutRef.current !== null) clearTimeout(undoTimeoutRef.current);
    },
    []
  );

  const handleCategoryPress = useCallback(
    (def: ReportCellDef) => {
      const localKey = pushManualReport(def.category, null);
      setPendingKey(localKey);
      setPendingLabel(def.label);
      setExpanded(false);
      undoTimeoutRef.current = setTimeout(() => {
        setPendingKey(null);
        setPendingLabel(null);
        undoTimeoutRef.current = null;
      }, UNDO_WINDOW_MS);
    },
    [pushManualReport]
  );

  const handleUndo = useCallback(() => {
    if (!pendingKey) return;
    if (undoTimeoutRef.current !== null) {
      clearTimeout(undoTimeoutRef.current);
      undoTimeoutRef.current = null;
    }
    removeManualReport(pendingKey);
    setPendingKey(null);
    setPendingLabel(null);
  }, [pendingKey, removeManualReport]);

  const isPending = pendingKey !== null;

  return (
    <View style={styles.root} pointerEvents="box-none">
      {expanded ? (
        <View style={styles.fanOut} pointerEvents="box-none">
          {CELLS.map((cell) => (
            <CategoryButton key={cell.category} def={cell} onPress={() => handleCategoryPress(cell)} />
          ))}
        </View>
      ) : null}

      <Pressable
        onPress={isPending ? handleUndo : () => setExpanded((current) => !current)}
        style={styles.dial}
        accessibilityRole="button"
        accessibilityLabel={
          isPending
            ? `Undo ${pendingLabel?.toLowerCase()} report`
            : expanded
              ? 'Close report menu'
              : 'Report an incident'
        }
        accessibilityState={{ expanded }}
      >
        {/* Stage 8: solid round chrome like the mute/settings buttons. A
            megaphone reads as "report" - the old filled arrow read as
            navigation. */}
        <View style={[styles.dialGlass, expanded && styles.dialExpanded, isPending && styles.dialPending]}>
          {isPending ? (
            <Text style={[styles.dialLabel, styles.dialLabelOnAccent]}>Undo</Text>
          ) : (
            <Megaphone size={24} strokeWidth={2.2} color={colors.textPrimary} />
          )}
        </View>
      </Pressable>
    </View>
  );
}

function CategoryButton({ def, onPress }: { def: ReportCellDef; onPress: () => void }) {
  const { Icon } = def;
  return (
    <Pressable
      onPress={onPress}
      style={styles.categoryButton}
      accessibilityRole="button"
      accessibilityLabel={`Report ${def.label.toLowerCase()}`}
    >
      <View style={styles.categoryButtonGlass}>
        <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE_WIDTH} color={def.stroke} />
        <Text style={styles.categoryLabel} numberOfLines={1}>
          {def.label.charAt(0) + def.label.slice(1).toLowerCase()}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    width: REPORT_DIAL_SIZE,
    alignItems: 'center',
  },
  dial: {
    width: REPORT_DIAL_SIZE,
    height: REPORT_DIAL_SIZE,
  },
  dialGlass: {
    flex: 1,
    borderRadius: REPORT_DIAL_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xxs,
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.surface,
    ...shadows.chrome,
  },
  dialExpanded: {
    borderColor: colors.accent,
  },
  dialPending: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  dialLabel: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.label,
    color: colors.textPrimary,
  },
  dialLabelOnAccent: {
    color: colors.onAccent,
  },
  fanOut: {
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  categoryButton: {
    width: CATEGORY_BUTTON_SIZE,
    height: CATEGORY_BUTTON_SIZE,
  },
  categoryButtonGlass: {
    flex: 1,
    borderRadius: CATEGORY_BUTTON_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xxs,
    backgroundColor: colors.surface,
    ...shadows.chrome,
  },
  categoryLabel: {
    fontFamily: typography.fontFamily.bodySemibold,
    fontSize: typography.fontSize.eyebrow,
    color: colors.textPrimary,
  },
});
