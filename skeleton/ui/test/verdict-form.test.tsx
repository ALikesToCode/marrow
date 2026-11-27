import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api-client';
import { VerdictForm } from '../src/components/verdict-form';

function setup(onSubmit = vi.fn(async () => {})) {
  const user = userEvent.setup();
  render(<VerdictForm onSubmit={onSubmit} />);
  return { user, onSubmit };
}

describe('VerdictForm', () => {
  it('offers accept and return, with nothing chosen at first', () => {
    setup();
    expect(screen.getByRole('group', { name: 'Your verdict' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Accept' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.getByRole('button', { name: 'Return' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('moves focus to the required reason when Return is chosen', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Return' }));
    const reason = screen.getByRole('textbox', { name: 'Reason for returning (required)' });
    expect(document.activeElement).toBe(reason);
    expect(reason.hasAttribute('required')).toBe(true);
    expect(reason.getAttribute('maxLength')).toBe('1000');
  });

  it('keeps Record return disabled until the reason has text', async () => {
    const { user, onSubmit } = setup();
    await user.click(screen.getByRole('button', { name: 'Return' }));
    const submit = screen.getByRole('button', { name: 'Record return' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    await user.type(screen.getByRole('textbox'), '   ');
    expect(submit.disabled).toBe(true);
    await user.keyboard('{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();

    await user.type(screen.getByRole('textbox'), 'The quote is not in the document. ');
    expect(submit.disabled).toBe(false);
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledWith('return', 'The quote is not in the document.');
    expect(await screen.findByText('Verdict recorded.')).toBeDefined();
  });

  it('counts characters and points the reason at the counter', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Return' }));
    const reason = screen.getByRole('textbox');
    await user.type(reason, 'Missing.');
    const counter = screen.getByText('8 of 1000 characters');
    expect(reason.getAttribute('aria-describedby')?.split(' ')).toContain(counter.id);
  });

  it('accepts without a reason', async () => {
    const { user, onSubmit } = setup();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    const reason = screen.getByRole('textbox', { name: 'Reason for accepting (optional)' });
    expect(reason.hasAttribute('required')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Record accept' }));
    expect(onSubmit).toHaveBeenCalledWith('accept', null);
  });

  it('accepts with an optional reason', async () => {
    const { user, onSubmit } = setup();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await user.type(screen.getByRole('textbox'), 'Matches page 3.');
    await user.click(screen.getByRole('button', { name: 'Record accept' }));
    expect(onSubmit).toHaveBeenCalledWith('accept', 'Matches page 3.');
  });

  it('works with the keyboard alone', async () => {
    const { user, onSubmit } = setup();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Accept' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Return' }));
    await user.keyboard(' ');
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    await user.keyboard('Item 4 has no date.');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Record return' }));
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenCalledWith('return', 'Item 4 has no date.');
  });

  it("shows the server's refusal and keeps the reason", async () => {
    const onSubmit = vi.fn(async () => {
      throw new ApiError(
        'SELF_REVIEW_FORBIDDEN',
        403,
        'You submitted this evidence, so you cannot review it.',
      );
    });
    const { user } = setup(onSubmit);
    await user.click(screen.getByRole('button', { name: 'Return' }));
    await user.type(screen.getByRole('textbox'), 'Not found.');
    await user.click(screen.getByRole('button', { name: 'Record return' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'You submitted this evidence, so you cannot review it.',
    );
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Not found.');
  });
});
