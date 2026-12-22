import preview from '../../../../.storybook/preview';
import { expect } from 'storybook/test';
import { Input } from './input';

const meta = preview.meta({
  component: Input,
  args: {
    placeholder: 'New todo',
  },
});

export const Default = meta.story({
  play: async ({ canvas }) => {
    await expect(canvas.getByPlaceholderText('New todo')).toBeVisible();
  },
});

export const Disabled = meta.story({
  args: { disabled: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByPlaceholderText('New todo')).toBeDisabled();
  },
});

export const Invalid = meta.story({
  args: { 'aria-invalid': true },
  play: async ({ canvas }) => {
    await expect(canvas.getByPlaceholderText('New todo')).toHaveAttribute('aria-invalid', 'true');
  },
});

export const Filled = meta.story({
  play: async ({ canvas, userEvent }) => {
    const input = canvas.getByPlaceholderText('New todo');
    await userEvent.type(input, 'Buy milk');
    await expect(input).toHaveValue('Buy milk');
  },
});
