import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DayLocation } from './DayLocation.jsx';

vi.mock('@/lib/hooks/useApiResource.js', () => ({ useApiResource: vi.fn() }));
import { useApiResource } from '@/lib/hooks/useApiResource.js';

it('keeps saved waypoints visible when live movement is unavailable', () => {
  useApiResource.mockReturnValue({
    data: { mapUnavailable: true, routes: [], waypoints: [{
      id: '1', placeName: 'Library', arrivalAt: '2026-06-01T06:00:00Z', durationSeconds: 3600,
    }] },
  });
  render(<DayLocation username="member" date="2026-06-01" />);
  expect(screen.getByText('Library')).toBeTruthy();
  expect(screen.getByText('Movement map unavailable')).toBeTruthy();
  expect(screen.queryByRole('img', { name: 'Daily movement map' })).toBeNull();
});

it('draws each recorded route segment with its own stroke', () => {
  const context = Object.fromEntries([
    'clearRect', 'beginPath', 'moveTo', 'lineTo', 'stroke',
  ].map(method => [method, vi.fn()]));
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  const points = [
    { latitude: 47, longitude: -122 },
    { latitude: 47.01, longitude: -122.01 },
  ];
  useApiResource.mockReturnValue({ data: { routes: [points, points], waypoints: [] } });
  try {
    render(<DayLocation username="member" date="2026-06-01" />);
    expect(screen.getByRole('img', { name: 'Daily movement map' })).toBeTruthy();
    expect(context.moveTo).toHaveBeenCalledTimes(2);
    expect(context.lineTo).toHaveBeenCalledTimes(2);
    expect(context.stroke).toHaveBeenCalledTimes(2);
  } finally {
    getContext.mockRestore();
  }
});
