import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';
import { Skeleton, SkeletonGroup } from './index.js';

const shapes = ['line', 'block', 'row', 'tile'] as const;
const surfaces = ['bg-page', 'bg-panel'] as const;

/** Every shape on the page and on a panel, inside one announced group. */
function AllShapesOnBothSurfaces() {
  return (
    <SkeletonGroup label="Loading pages" className="flex flex-col gap-3">
      {surfaces.map((surface) => (
        <div key={surface} data-testid={surface} className={`flex flex-col gap-3 p-6 ${surface}`}>
          {shapes.map((shape) => (
            <Skeleton key={shape} shape={shape} className={shape === 'tile' ? 'max-w-24' : undefined} />
          ))}
        </div>
      ))}
    </SkeletonGroup>
  );
}

const meta = {
  title: 'UI/Skeleton',
  render: () => <AllShapesOnBothSurfaces />,
  // The theme lives on <html>, shared with every story in the preview; it goes back as it was.
  beforeEach: () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    root.classList.remove('dark');
    return () => root.classList.toggle('dark', wasDark);
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const VIEWPORTS = {
  viewport: {
    options: {
      phone390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } },
      desktop1280: { name: 'Desktop 1280', styles: { width: '1280px', height: '800px' } },
    },
  },
};
const viewport = (value: keyof typeof VIEWPORTS.viewport.options) => ({
  parameters: VIEWPORTS,
  globals: { viewport: { value, isRotated: false } },
});

/** Each shape has a size and stands out from the page and the panel at 1.15:1 at rest (the pulse dims it), in both themes. */
async function shapesShow(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await expect(canvas.getByRole('status')).toHaveTextContent('Loading pages');
  await expect(canvas.getByRole('status')).toHaveClass('sr-only');
  await expect(canvasElement.querySelector('[data-slot="skeleton-group"]')).toHaveAttribute('aria-busy', 'true');
  const faint = [false, true].flatMap((dark) => {
    document.documentElement.classList.toggle('dark', dark);
    return surfaces.flatMap((surface) => {
      const host = canvas.getByTestId(surface);
      const fill = getComputedStyle(host).backgroundColor;
      return [...host.querySelectorAll<HTMLElement>('[data-slot="skeleton"]')]
        .filter((shape) => {
          const box = shape.getBoundingClientRect();
          return box.width === 0 || box.height === 0 || contrast(getComputedStyle(shape).backgroundColor, fill) < 1.15;
        })
        .map((shape) => `${dark ? 'dark' : 'light'} ${surface} ${shape.className}`);
    });
  });
  await expect(faint).toEqual([]);
}

export const AllShapes: Story = {
  ...viewport('phone390'),
  play: ({ canvasElement }) => shapesShow(canvasElement),
};

export const AllShapesAt1280: Story = {
  ...viewport('desktop1280'),
  play: ({ canvasElement }) => shapesShow(canvasElement),
};
