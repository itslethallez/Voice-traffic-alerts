import { StyleSheet, Text, View } from 'react-native';
import { Column, Row } from '../base/Layout';
import { colors, sizes, typography } from '../../theme/tokens';
import { PingMark } from './PingMark';

/**
 * The Shotgun lockup: radar ping + lowercase "shotgun" in Plus Jakarta Sans
 * ExtraBold, optionally with the tagline (design-reference/brand/
 * shotgun-logo-horizontal.svg). Text, not an image, so it stays sharp and
 * uses the loaded brand font.
 */
export function Wordmark({ tagline = false }: { tagline?: boolean }) {
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={tagline ? 'Shotgun. Always in your sights.' : 'Shotgun'}>
      <Row gap="sm" align="center">
        <PingMark size={sizes.pingLg} />
        <Column>
          <Text style={styles.word}>shotgun</Text>
          {tagline ? <Text style={styles.tagline}>Always in your sights</Text> : null}
        </Column>
      </Row>
    </View>
  );
}

const styles = StyleSheet.create({
  word: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.heading,
    color: colors.textPrimary,
    letterSpacing: -0.5,
  },
  tagline: {
    fontFamily: typography.fontFamily.bodyMedium,
    fontSize: typography.fontSize.meta,
    color: colors.textSecondary,
  },
});
