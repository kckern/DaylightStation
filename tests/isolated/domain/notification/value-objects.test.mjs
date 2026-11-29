import { describe, it, expect } from 'vitest';
import { NotificationChannel } from '#domains/notification/value-objects/NotificationChannel.mjs';
import { NotificationUrgency } from '#domains/notification/value-objects/NotificationUrgency.mjs';
import { NotificationCategory } from '#domains/notification/value-objects/NotificationCategory.mjs';

describe('NotificationChannel', () => {
  it('validates known channels', () => {
    expect(NotificationChannel.isValid('telegram')).toBe(true);
    expect(NotificationChannel.isValid('app')).toBe(true);
    expect(NotificationChannel.isValid('carrier_pigeon')).toBe(false);
  });

  it('returns all channels', () => {
    expect(NotificationChannel.values()).toEqual(['telegram', 'email', 'push', 'app']);
  });
});

describe('NotificationUrgency', () => {
  it('validates known urgencies', () => {
    expect(NotificationUrgency.isValid('high')).toBe(true);
    expect(NotificationUrgency.isValid('panic')).toBe(false);
  });

  it('returns all urgencies', () => {
    expect(NotificationUrgency.values()).toEqual(['low', 'normal', 'high', 'critical']);
  });
});

describe('NotificationCategory', () => {
  it('validates known categories', () => {
    expect(NotificationCategory.isValid('ceremony')).toBe(true);
    expect(NotificationCategory.isValid('random')).toBe(false);
  });

  it('returns all categories', () => {
    // 'school' added in 703d64c52 for school pushes (teacher backlog nudge,
    // card-ladder tuning); without it isValid() rejected their category.
    expect(NotificationCategory.values()).toEqual(['ceremony', 'drift_alert', 'goal_update', 'school', 'system', 'approval', 'household_alert']);
  });
});
