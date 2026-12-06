import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { AvatarStack } from './index.js';

const PEOPLE = ['Maria Lopez', 'Ben Okafor', 'Ann Lee', 'Sam Roy', 'Kim Park', 'Lu Chen'].map((name) => ({ name }));

const meta = {
  title: 'UI/Avatar',
  render: () => (
    <div className="p-6 bg-panel">
      <AvatarStack label="People" people={PEOPLE} />
    </div>
  ),
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** Six people show four avatars, each named, and "+2" for the rest. */
export const StackOverflowsPastFour: Story = {
  play: async ({ canvasElement }) => {
    const list = within(canvasElement).getByRole('list', { name: 'People' });
    const avatars = within(list).getAllByRole('img');
    await expect(avatars.map((avatar) => avatar.getAttribute('aria-label'))).toEqual([
      'Maria Lopez',
      'Ben Okafor',
      'Ann Lee',
      'Sam Roy',
      '2 more',
    ]);
    await expect(within(list).getByRole('img', { name: 'Maria Lopez' })).toHaveTextContent('ML');
    await expect(within(list).getByText('+2')).toBeVisible();
  },
};
