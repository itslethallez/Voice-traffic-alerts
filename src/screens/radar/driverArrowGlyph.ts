import { colors } from '../../theme/tokens';

/**
 * Stage 8 "you are here" marker: a teal navigation arrow with a white
 * edge in a soft teal halo - the mockup's teal puck (board 1), kept as an
 * arrow so it still shows which way the driver is heading. Replaces the
 * old top-down car.
 *
 * The native puck uses assets/driver-arrow{,@2x,@3x}.png, drawn from this
 * exact geometry (48x48 box, same four points, 3px round-joined edge, halo
 * rings r23 @ 0.14 and r17 @ 0.16). Change one, redraw the other.
 * "Up" is the direction of travel: the native puck rotates it by course,
 * and the web camera is heading-up.
 */
export const DRIVER_ARROW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="23" fill="${colors.accent}" opacity="0.14"/><circle cx="24" cy="24" r="17" fill="${colors.accent}" opacity="0.16"/><path d="M24 8 L35.5 37.5 L24 30.5 L12.5 37.5 Z" fill="${colors.accent}" stroke="${colors.white}" stroke-width="3" stroke-linejoin="round"/></svg>`;
