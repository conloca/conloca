import '@conloca/cms-spa/styles.css';
import type { Preview } from '@storybook/react-vite';
import { loadKitFonts } from './fonts-loaded.js';
import { themeGlobalTypes, withThemePair } from './theme-pair.js';
import { defaultInitialGlobals } from './theme-pair-core.js';

// Shared production CSS, without booting the SPA or installing app providers.
// The Nx catalog target builds bun-web before resolving this package export.
// Every story renders in light and dark at once (see theme-pair.tsx); the Theme toolbar item narrows it.
const preview: Preview = {
  decorators: [withThemePair],
  loaders: [loadKitFonts],
  globalTypes: themeGlobalTypes,
  initialGlobals: defaultInitialGlobals,
};

export default preview;
