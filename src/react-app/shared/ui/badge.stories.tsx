import preview from '../../../../.storybook/preview';
import { expect } from 'storybook/test';
import { Badge } from './badge';

const meta = preview.meta({
  component: Badge,
  args: {
    children: 'Badge',
  },
});

export const Default = meta.story({
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Badge')).toBeVisible();
  },
});

export const Secondary = meta.story({ args: { variant: 'secondary' } });
export const Destructive = meta.story({ args: { variant: 'destructive' } });
export const Outline = meta.story({ args: { variant: 'outline' } });
