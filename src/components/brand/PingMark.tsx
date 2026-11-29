import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { colors } from '../../theme/tokens';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export interface PingMarkProps {
  size: number;
  /** Centre dot. Teal = Shotgun is watching; the Cruise pill tints it with
   * the feed state so the mark doubles as the status dot. */
  dotColor?: string;
  /** The amber "alert picked up" dot. Off for small status use. */
  alertDot?: boolean;
  /** Rings pulse outward - "watching" / loading. Respects reduce-motion. */
  animate?: boolean;
  /** Ring colour; defaults to teal. */
  ringColor?: string;
}

/**
 * The Shotgun radar ping (design-reference/brand/shotgun-icon.svg, 1024 box:
 * rings r300 @0.45 and r186 @0.72, stroke 44; dot r88; amber dot r62 at
 * 726,300). Drawn as SVG so it stays crisp at every size and takes token
 * colours. No gun or crosshair imagery anywhere (BUILD-PLAN brand rule).
 */
export function PingMark({ size, dotColor = colors.accent, alertDot = true, animate = false, ringColor = colors.accent }: PingMarkProps) {
  const pulse = useRef(new Animated.Value(0)).current;
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (live) setReduceMotion(on);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!animate || reduceMotion) {
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(pulse, { toValue: 1, duration: 1600, easing: Easing.inOut(Easing.quad), useNativeDriver: false })
    );
    loop.start();
    return () => loop.stop();
  }, [animate, reduceMotion, pulse]);

  // Inner ring brightens first, then the outer - a ping travelling out.
  const inner = pulse.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0.72, 1, 0.35] });
  const outer = pulse.interpolate({ inputRange: [0, 0.35, 0.7, 1], outputRange: [0.45, 0.3, 0.85, 0.2] });

  return (
    <Svg width={size} height={size} viewBox="150 150 724 724" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <AnimatedCircle cx={512} cy={512} r={300} fill="none" stroke={ringColor} strokeWidth={44} strokeOpacity={animate ? outer : 0.45} />
      <AnimatedCircle cx={512} cy={512} r={186} fill="none" stroke={ringColor} strokeWidth={44} strokeOpacity={animate ? inner : 0.72} />
      <Circle cx={512} cy={512} r={88} fill={dotColor} />
      {alertDot ? <Circle cx={726} cy={300} r={62} fill={colors.camera} /> : null}
    </Svg>
  );
}

/** The ping as a loading spinner (replaces ActivityIndicator). */
export function PingSpinner({ size, accessibilityLabel = 'Loading' }: { size: number; accessibilityLabel?: string }) {
  return (
    <Animated.View accessible accessibilityRole="progressbar" accessibilityLabel={accessibilityLabel}>
      <PingMark size={size} alertDot={false} animate />
    </Animated.View>
  );
}
