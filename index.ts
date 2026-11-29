import { registerRootComponent } from 'expo';

// Registers the background location TaskManager task as a side effect.
// Must happen at module scope, before the app mounts, so the OS can
// invoke it even when no component tree exists (app launched in the
// background by a location event).
import './src/background/locationTask';

// Plugs the real over-other-apps banner into the trip runtime
// (src/banner/bannerPresenter.ts) - also at module scope, so a background
// relaunch with no component tree still gets banners.
import './src/banner/nativeBanner';
// Same for the Riding shotgun strip over the nav app (Android overlay).
import './src/overlay/nativeRideOverlay';
// Dev-only drive-test aid (EXPO_PUBLIC_BANNER_DEMO=1): replays the live alert card.
import './src/dev/alertCardDemo';

import App from './App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
