import { request } from '../../../frontend/src/lib/api';
import { kioskApi } from '../../../frontend/src/lib/kiosk';

describe('isolated kiosk HTTP session', () => {
  const removeItem = jest.fn();
  const location = { href: '/kiosk', pathname: '/kiosk', search: '' };
  beforeEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location },
    });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: jest.fn(() => 'ordinary-site-token'),
        removeItem,
      },
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    removeItem.mockClear();
    location.href = '/kiosk';
  });
  afterEach(() => {
    jest.restoreAllMocks();
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'localStorage');
  });

  it('uses only the explicit visitor/device token, never the persistent site token', async () => {
    await request('/kiosk/status', {}, { token: 'device-token' });
    expect(fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer device-token',
        }),
      }),
    );
    await request('/auth/login', { method: 'POST' }, { token: null });
    const options = jest.mocked(fetch).mock.calls[1][1];
    expect(options?.headers).not.toHaveProperty('Authorization');
  });

  it('keeps a failed kiosk login on the kiosk page without modifying the ordinary session', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Неверный пароль' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await expect(
      request('/auth/login', { method: 'POST' }, { token: null }),
    ).rejects.toMatchObject({ status: 401 });
    expect(removeItem).not.toHaveBeenCalled();
    expect(location.href).toBe('/kiosk');
  });

  it.each([
    [409, 'slot_conflict', 'Выбранное время занято.'],
    [503, 'payment_unavailable', 'Онлайн-оплата временно недоступна.'],
  ])(
    'keeps the booking error code and message for HTTP %i',
    async (status, code, message) => {
      jest.mocked(fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code, message } }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await expect(
        kioskApi.create(
          'visitor-token',
          {
            officeId: 'office',
            roomId: 301,
            date: '2099-10-20',
            startMinute: 600,
            endMinute: 660,
            writeoffMinutes: 0,
            paymentMethod: 'qr_code',
            comment: '',
            rulesAccepted: true,
          },
          'test-key',
        ),
      ).rejects.toMatchObject({ status, code, message });
    },
  );
});
