import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { Button, StepList } from './index.js';

const meta = {
  title: 'UI/StepList',
  render: () => (
    <div className="w-96 bg-panel p-4">
      <StepList
        steps={[
          { key: 'pushed', state: 'done', title: <h4>Pushed</h4>, detail: 'Your site has the editor.' },
          {
            key: 'built',
            state: 'failed',
            title: <h4>Built</h4>,
            status: 'Needs a fix',
            detail: (
              <>
                <p>The build stopped.</p>
                <p>Fix the error, then push again.</p>
              </>
            ),
            action: <Button size="sm">Retry</Button>,
          },
          { key: 'opened', state: 'pending', title: <h4>Opened</h4> },
        ]}
      />
    </div>
  ),
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Every step says its state in words next to its icon, so the icon's colour is never the only cue. */
export const EachStepSaysItsStateInText: Story = {
  play: async ({ canvasElement }) => {
    const items = within(canvasElement).getAllByRole('listitem');
    await expect(items).toHaveLength(3);
    // getByText throws when a step lacks its state words; checkVisibility says they are drawn.
    await expect(
      items.map((item, index) => within(item).getByText(['Done', 'Needs a fix', 'Pending'][index]).checkVisibility()),
    ).toEqual([true, true, true]);
    await expect(items.map((item) => item.querySelector('svg')?.getAttribute('aria-hidden'))).toEqual([
      'true',
      'true',
      'true',
    ]);
    await expect(items[0].querySelector('svg')).toHaveClass('text-success');
    await expect(items[1].querySelector('svg')).toHaveClass('text-danger');
    await expect(within(items[1]).getByRole('button', { name: 'Retry' })).toBeVisible();
  },
};

/** Sentences in a step's detail keep a gap between them. */
export const DetailSentencesKeepTheirSpacing: Story = {
  play: async ({ canvasElement }) => {
    const first = within(canvasElement).getByText('The build stopped.').getBoundingClientRect();
    const second = within(canvasElement).getByText('Fix the error, then push again.').getBoundingClientRect();
    await expect(second.top - first.bottom).toBeGreaterThanOrEqual(4);
  },
};
