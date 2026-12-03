import type { Config, Data } from '@puckeditor/core';
import { Render } from '@puckeditor/core/rsc';
import { isHydratable } from '../lib/hydration-utils.js';
import { withRenderMetadata } from '../lib/render-metadata.js';
import type { DataContext } from '../types.js';
import { HydrationWrapper } from './HydrationWrapper.js';

interface RenderWithHydrationProps {
  config: Config;
  data: Data;
  metadata: DataContext;
}

/**
 * Wrapper around Puck's Render component that adds hydration support.
 *
 * For each component with a hydration strategy configured, wraps the
 * component's render output with HydrationWrapper to add data-hydrate
 * attributes for browser-side hydration.
 *
 * Non-hydratable components render without any wrapper overhead. Every block
 * renders with the page's data context as `puck.metadata` on the server; a
 * hydrated block does not get `puck` in the browser.
 */
export function RenderWithHydration({ config, data, metadata }: RenderWithHydrationProps) {
  // Create wrapped config with hydration-aware render functions
  const wrappedConfig: Config = {
    ...config,
    components: Object.fromEntries(
      Object.entries(config.components).map(([name, componentConfig]) => {
        const strategy = isHydratable(name, config);

        if (strategy === 'none') {
          // No wrapping needed - component stays static
          return [name, componentConfig];
        }

        // Wrap the render function so its output becomes HydrationWrapper children
        const originalRender = componentConfig.render;
        return [
          name,
          {
            ...componentConfig,
            render: (props) => (
              <HydrationWrapper componentName={name} strategy={strategy} props={props}>
                {originalRender(props)}
              </HydrationWrapper>
            ),
          },
        ];
      }),
    ),
  };

  return <Render config={withRenderMetadata(wrappedConfig, metadata)} data={data} metadata={metadata} />;
}
