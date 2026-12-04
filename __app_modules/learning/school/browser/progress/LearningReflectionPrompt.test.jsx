import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import LearningReflectionPrompt from "./LearningReflectionPrompt.jsx";

const recordReflection = vi.fn();
vi.mock("../schoolApi.js", () => ({ schoolApi: { recordReflection: (...args) => recordReflection(...args) } }));
vi.mock("../identity/SchoolProfileContext.jsx", () => ({ useSchoolProfile: () => ({ currentUser: { id: 'kid-a' } }) }));

beforeEach(() => recordReflection.mockReset().mockResolvedValue({ ok: true, status: 201, data: {} }));

describe('LearningReflectionPrompt', () => {
  it('records bounded self-report evidence without any correctness field', async () => {
    const onDone = vi.fn();
    render(<LearningReflectionPrompt activity={{ id: 'probe', sessionId: 'ses-1' }} learning={{ conceptIds: ['rates'] }} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reflect on my work' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unsure' }));
    fireEvent.click(screen.getByRole('button', { name: '3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Checked my work' }));
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect(recordReflection).toHaveBeenCalledWith({
      observationId: 'web:ses-1:self-reflection', learnerId: 'kid-a',
      activity: { id: 'probe', sessionId: 'ses-1' }, learning: { conceptIds: ['rates'] },
      selfRegulation: {
        phase: 'self_reflection', selfAssessment: 'uncertain', confidence: 3,
        strategyIds: ['checked-work'],
      },
    });
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('allows the learner to skip without writing evidence', () => {
    const onDone = vi.fn();
    render(<LearningReflectionPrompt activity={{ id: 'quiz' }} onDone={onDone} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue lesson' }));
    expect(recordReflection).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalled();
  });

  it('keeps the reflection after a thrown save failure and retries the same observation', async () => {
    const onDone = vi.fn();
    recordReflection.mockRejectedValueOnce(new Error('offline'));
    render(<LearningReflectionPrompt activity={{ id: 'quiz' }} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reflect on my work' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your choices are still here');
    expect(screen.getByRole('button', { name: 'Ready' })).toHaveAttribute('aria-pressed', 'true');
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try saving again' }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(recordReflection.mock.calls[0]).toEqual(recordReflection.mock.calls[1]);
  });
});

