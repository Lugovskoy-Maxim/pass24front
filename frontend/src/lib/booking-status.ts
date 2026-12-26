export type BookingAction =
  'confirm' | 'mark-paid' | 'cancel' | 'edit' | 'resolve-attention';

/** Business actions available for a booking status. Kept pure for unit/API tests. */
export function canBookingAction(
  status: string,
  action: BookingAction,
  requiresAttention = false,
): boolean {
  if (action === 'resolve-attention')
    return requiresAttention && status !== 'awaiting_resolution';
  if (status === 'cancelled' || status === 'completed') return false;
  if (action === 'cancel') return true;
  if (status === 'blocked') return false;
  if (action === 'confirm')
    return status !== 'confirmed' && status !== 'awaiting_resolution';
  return action === 'mark-paid' || action === 'edit';
}

export function bookingStatusTone(
  status: string,
): 'success' | 'warning' | 'danger' | 'muted' {
  if (status === 'confirmed' || status === 'completed') return 'success';
  if (status === 'awaiting_resolution') return 'danger';
  if (status === 'cancelled' || status === 'blocked') return 'muted';
  return 'warning';
}
