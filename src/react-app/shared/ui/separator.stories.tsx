import preview from '../../../../.storybook/preview';
import { expect } from 'storybook/test';
import { Separator } from './separator';

const meta = preview.meta({
  component: Separator,
});

export const Horizontal = meta.story({
  play: async ({ canvasElement }) => {
    const separator = canvasElement.querySelector('[data-slot="separator"]');
    await expect(separator).toHaveAttribute('data-orientation', 'horizontal');
  },
});

export const Vertical = meta.story({
  args: { orientation: 'vertical' },
  render: (args) => (
    <div className="flex h-8 items-center">
      <Separator {...args} />
    </div>
  ),
});
