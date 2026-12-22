import preview from '../../../../.storybook/preview';
import { expect } from 'storybook/test';
import { Button } from './button';

const meta = preview.meta({
  component: Button,
  args: {
    children: 'Click me',
  },
});

export const Default = meta.story({
  play: async ({ canvas }) => {
    const button = await canvas.findByRole('button', { name: 'Click me' });
    await expect(button).toHaveTextContent('Click me');
  },
});

export const Outline = meta.story({ args: { variant: 'outline' } });
export const Secondary = meta.story({ args: { variant: 'secondary' } });
export const Destructive = meta.story({ args: { variant: 'destructive' } });
export const Ghost = meta.story({ args: { variant: 'ghost' } });
export const Link = meta.story({ args: { variant: 'link' } });

export const Disabled = meta.story({
  args: { disabled: true },
  play: async ({ canvas }) => {
    const button = await canvas.findByRole('button', { name: 'Click me' });
    await expect(button).toBeDisabled();
  },
});
