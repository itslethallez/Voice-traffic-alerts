// Runs before every install (package.json "preinstall").
//
// The native fixes this app depends on are pnpm patches
// (pnpm-workspace.yaml -> patchedDependencies): react-native-call-detection
// (jcenter removed, the old com.android.support dependency removed - without
// it the Android release build fails checkReleaseDuplicateClasses) and
// expo-location (screen-off cold start). npm and yarn ignore those patches
// and install a different dependency tree, so an npm/yarn install builds an
// app that is broken in ways that only show up in Gradle or on a drive.
// Stop that install here, with the fix, instead.
'use strict';

const agent = process.env.npm_config_user_agent || '';
if (!agent.startsWith('pnpm/')) {
  console.error(
    [
      '',
      'This project installs with pnpm, not ' + (agent.split('/')[0] || 'this tool') + '.',
      'The Android/iOS fixes in patches/ are only applied by pnpm.',
      '',
      '  npm install -g pnpm@10.33.0',
      '  pnpm install',
      '',
      'If an npm install already ran here, delete node_modules and package-lock.json first.',
      '',
    ].join('\n'),
  );
  process.exit(1);
}

const major = Number(process.versions.node.split('.')[0]);
if (major !== 22) {
  console.warn(`[setup] Node ${process.versions.node} - this project is built and tested on Node 22.x (see README).`);
}
