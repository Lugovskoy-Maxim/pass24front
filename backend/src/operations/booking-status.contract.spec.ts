import { blocksAvailability, isExpiredKioskCash } from './operations.rules';
import {
  bookingStatusTone,
  canBookingAction,
} from '../../../frontend/src/lib/booking-status';

describe('booking status UI contract', () => {
  it('keeps post-payment actions but hides repeat confirmation', () => {
    expect(canBookingAction('awaiting_confirmation', 'confirm')).toBe(true);
    expect(canBookingAction('confirmed', 'confirm')).toBe(false);
    expect(canBookingAction('confirmed', 'mark-paid')).toBe(true);
    expect(canBookingAction('confirmed', 'edit')).toBe(true);
    expect(canBookingAction('confirmed', 'cancel')).toBe(true);
  });

  it('does not offer confirmation while a paid conflict is unresolved', () => {
    expect(canBookingAction('awaiting_resolution', 'confirm')).toBe(false);
    expect(canBookingAction('awaiting_resolution', 'edit')).toBe(true);
    expect(canBookingAction('awaiting_resolution', 'cancel')).toBe(true);
    expect(
      canBookingAction('awaiting_resolution', 'resolve-attention', true),
    ).toBe(false);
  });

  it('allows finance to resolve attention after cancellation', () => {
    expect(canBookingAction('cancelled', 'resolve-attention', true)).toBe(true);
    expect(canBookingAction('cancelled', 'resolve-attention', false)).toBe(
      false,
    );
  });

  it('blocks actions unavailable in terminal states and maps status tones', () => {
    for (const status of ['cancelled', 'blocked']) {
      expect(canBookingAction(status, 'confirm')).toBe(false);
      expect(canBookingAction(status, 'edit')).toBe(false);
      expect(canBookingAction(status, 'mark-paid')).toBe(false);
    }
    expect(bookingStatusTone('confirmed')).toBe('success');
    expect(bookingStatusTone('awaiting_resolution')).toBe('danger');
    expect(bookingStatusTone('cancelled')).toBe('muted');
    expect(bookingStatusTone('awaiting_payment')).toBe('warning');
  });
});

describe('booking availability', () => {
  const now = Date.parse('2026-12-01T10:00:00+03:00');
  const expires_at = '2026-12-01 09:00:00';

  it.each(['confirmed', 'paid', 'blocked'])(
    'keeps %s slots occupied even if a legacy expiration remains',
    (status) => {
      expect(blocksAvailability({ status, expires_at }, now)).toBe(true);
    },
  );

  it('does not occupy slots for expired holds or pending kiosk cash', () => {
    expect(blocksAvailability({ status: 'hold', expires_at }, now)).toBe(false);
    expect(
      blocksAvailability(
        {
          source: 'kiosk',
          status: 'awaiting_payment',
          payment_method: 'cash',
          payment_status: 'pending',
        },
        now,
      ),
    ).toBe(false);
  });
});

describe('admin invoice availability', () => {
  it('releases the slot at the payment deadline for an unpaid admin invoice', () => {
    const now = Date.parse('2026-12-01T10:00:00+03:00');
    const invoice = {
      source: 'admin',
      status: 'awaiting_payment',
      payment_method: 'invoice',
      payment_status: 'unpaid',
      payment_policy: { due_at: '2026-12-01 10:00:00' },
    };
    expect(blocksAvailability(invoice, now - 1)).toBe(true);
    expect(blocksAvailability(invoice, now)).toBe(false);
    expect(
      blocksAvailability({ ...invoice, paid_at: '2026-12-01 09:00:00' }, now),
    ).toBe(true);
  });
});

describe('kiosk cash request expiration', () => {
  it('expires an unpaid request at its start time in Moscow', () => {
    const row = {
      source: 'kiosk',
      status: 'awaiting_payment',
      payment_method: 'cash',
      payment_status: 'unpaid',
      date: '2026-12-01',
      start_minute: 600,
    };
    const start = Date.parse('2026-12-01T07:00:00Z');
    expect(isExpiredKioskCash(row, start - 1)).toBe(false);
    expect(isExpiredKioskCash(row, start)).toBe(true);
    expect(isExpiredKioskCash({ ...row, payment_status: 'paid' }, start)).toBe(
      false,
    );
  });
});
