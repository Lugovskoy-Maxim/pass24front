import { createHash } from 'node:crypto';
import { KioskController } from './kiosk.controller';
import { ResidentBookingsController } from './resident-bookings.controller';
import type { OfficeServicesService } from '../office-services/office-services.service';
import { OperationsPayments } from '../operations/operations.payments';
import { AuthService } from '../auth/auth.service';
import { JwtService } from '@nestjs/jwt';
import type { OperationsBookings } from '../operations/operations.bookings';
import type { OperationsIdentity } from '../operations/operations.identity';

describe('meeting room kiosk access', () => {
  const token = 'a'.repeat(64);
  let controller: KioskController;
  let devices: any;
  let bookings: any;
  let identity: any;
  let paymentSetup: jest.Mock;
  let auth: { requestKioskSms: jest.Mock; confirmKioskSms: jest.Mock };
  let jwt: { sign: jest.Mock };
  beforeEach(() => {
    devices = {
      findOne: jest.fn(),
      insertOne: jest.fn(),
      updateOne: jest.fn(),
    };
    bookings = {
      store: { collection: jest.fn(() => devices) },
      adminCatalog: jest.fn().mockResolvedValue({
        rooms: [
          { id: 301, title: 'Переговорная 301', type: 'meeting' },
          { id: 302, title: 'Архивная', type: 'meeting', active: false },
          { id: 303, title: 'Офис', type: 'office' },
        ],
      }),
      availability: jest.fn().mockResolvedValue({
        room: {
          id: 301,
          title: 'Переговорная 301',
          type: 'meeting',
          config: { price_amount_minor: 1234 },
        },
        slots: [
          {
            start_minute: 600,
            end_minute: 630,
            state: 'free',
            hold_until: 'secret',
          },
          { start_minute: 630, end_minute: 660, state: 'reserved' },
        ],
        busy_ranges: [{ requester: 'private', comment_client: 'secret' }],
      }),
    };
    identity = {
      nativeActor: jest.fn().mockResolvedValue({
        kind: 'admin',
        permissions: ['admin.panel', 'bookings.manage'],
      }),
    };
    paymentSetup = jest.fn().mockResolvedValue('capture_required');
    auth = { requestKioskSms: jest.fn(), confirmKioskSms: jest.fn() };
    jwt = { sign: jest.fn() };
    controller = new KioskController(
      bookings as OperationsBookings,
      identity as OperationsIdentity,
      { kioskSetupStatus: paymentSetup } as unknown as OperationsPayments,
      auth as unknown as AuthService,
      jwt as unknown as JwtService,
    );
  });

  it('requires a bound tablet for SMS and throttles requests before sending', async () => {
    const header = `Bearer ${token}`;
    const body = { phone: '+79991234567' };
    await expect(controller.requestSms(header, body)).rejects.toMatchObject({
      status: 401,
    });
    devices.findOne.mockResolvedValue({ _id: 'tablet', roomId: 301 });
    devices.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });
    await expect(controller.requestSms(header, body)).rejects.toMatchObject({
      status: 429,
    });
    expect(auth.requestKioskSms).not.toHaveBeenCalled();
    devices.updateOne.mockResolvedValueOnce({ modifiedCount: 1 });
    auth.requestKioskSms.mockResolvedValueOnce({ ok: true });
    await expect(controller.requestSms(header, body)).resolves.toEqual({
      ok: true,
    });
    expect(auth.requestKioskSms).toHaveBeenCalledWith(body.phone, header);
  });

  it('issues a room-scoped JWT after confirming the SMS code', async () => {
    const header = `Bearer ${token}`;
    const body = { phone: '+79991234567', code: '001234' };
    const user = { id: 'tenant', email: 'tenant@example.com' };
    devices.findOne.mockResolvedValue({ roomId: 301 });
    auth.confirmKioskSms.mockResolvedValueOnce({ user });
    jwt.sign.mockReturnValue('kiosk-session');
    await expect(controller.confirmSms(header, body)).resolves.toEqual({
      user,
      token: 'kiosk-session',
    });
    expect(auth.confirmKioskSms).toHaveBeenCalledWith(
      body.phone,
      body.code,
      header,
    );
    expect(jwt.sign).toHaveBeenCalledWith(
      { sub: user.id, email: user.email, kioskRoomId: 301 },
      { expiresIn: '15m' },
    );
  });

  it('reports only a payment setup state to administrators with room access', async () => {
    identity.nativeActor.mockResolvedValueOnce({
      kind: 'resident',
      permissions: [],
    });
    await expect(controller.rooms({ user: {} })).rejects.toMatchObject({
      status: 403,
    });
    expect(paymentSetup).not.toHaveBeenCalled();
    await expect(controller.rooms({ user: {} })).resolves.toEqual({
      rooms: [{ id: 301, title: 'Переговорная 301' }],
      onlinePayment: 'capture_required',
    });
  });

  it('rejects missing, malformed and revoked device credentials without reading bookings', async () => {
    for (const header of [undefined, 'Bearer user-jwt', `Bearer ${token}`]) {
      await expect(controller.status(header)).rejects.toMatchObject({
        status: 401,
      });
    }
    expect(bookings.availability).not.toHaveBeenCalled();
    expect(devices.findOne).toHaveBeenCalledWith({
      tokenHash: createHash('sha256').update(token).digest('hex'),
      revoked: false,
    });
  });

  it('reads only the bound room and exposes only time intervals and anonymous occupancy', async () => {
    devices.findOne.mockResolvedValue({ roomId: 301 });
    const result = await controller.status(`Bearer ${token}`);
    expect(bookings.availability).toHaveBeenCalledWith(
      301,
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      false,
      true,
    );
    expect(result.room).toEqual({ id: 301, title: 'Переговорная 301' });
    expect(result.slots).toEqual([
      { start_minute: 600, end_minute: 630, state: 'free' },
      { start_minute: 630, end_minute: 660, state: 'busy' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /private|secret|price|busy_ranges/,
    );
  });

  it('returns tomorrow in Moscow time for the same bound room', async () => {
    devices.findOne.mockResolvedValue({ roomId: 301 });
    const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString(
      'sv-SE',
      { timeZone: 'Europe/Moscow' },
    );
    await expect(
      controller.status(`Bearer ${token}`, 'tomorrow'),
    ).resolves.toMatchObject({ date: tomorrow });
    expect(bookings.availability).toHaveBeenCalledWith(
      301,
      tomorrow,
      false,
      true,
    );
  });

  it('rejects kiosk quotes and booking requests shorter than an hour', async () => {
    const bookingIdentity = {
      residentActor: jest.fn().mockResolvedValue({ kind: 'resident' }),
      profileIds: jest.fn().mockResolvedValue(['profile']),
      profile: jest
        .fn()
        .mockResolvedValue({ profile: { profileId: 'profile' }, resource: {} }),
    };
    const quote = jest.fn().mockResolvedValue({ total_amount_minor: 0 });
    const bookingsApi = new ResidentBookingsController(
      bookingIdentity as unknown as OperationsIdentity,
      { quote } as unknown as OperationsBookings,
      {} as OperationsPayments,
      {
        officeForProfile: jest.fn().mockResolvedValue({ _id: 'office' }),
      } as unknown as OfficeServicesService,
    );
    const req = {
      user: { kioskRoomId: 301, permissions: ['requests.create'] },
    };
    const draft = {
      roomId: 301,
      officeId: 'office',
      date: '2026-11-27',
      startMinute: 600,
      endMinute: 630,
    };
    await expect(bookingsApi.quote(req, draft, '1')).rejects.toMatchObject({
      status: 422,
    });
    await expect(
      bookingsApi.createKiosk(req, { ...draft, rulesAccepted: true }, 'key'),
    ).rejects.toMatchObject({
      response: { error: { code: 'validation_error' } },
    });
    expect(quote).not.toHaveBeenCalled();
    await expect(
      bookingsApi.quote(req, { ...draft, endMinute: 660 }, '1'),
    ).resolves.toEqual({ total_amount_minor: 0 });
  });

  it.each([
    ['individual', undefined, 'invoice', false],
    ['individual', { type: 'ooo' }, 'invoice', false],
    ['individual', undefined, 'qr_code', true],
    ['company', { type: 'individual' }, 'invoice', false],
    ['company', undefined, 'invoice', true],
  ] as const)(
    'checks kiosk payment for profile %s, payer %j and method %s',
    async (type, payer, paymentMethod, allowed) => {
      const create = jest.fn().mockResolvedValue({ booking: { id: 1 } });
      const api = new ResidentBookingsController(
        {
          residentActor: jest.fn().mockResolvedValue({ kind: 'resident' }),
          profileIds: jest.fn().mockResolvedValue(['profile']),
          profile: jest.fn().mockResolvedValue({
            profile: { profileId: 'profile', type },
            resource: {},
          }),
        } as unknown as OperationsIdentity,
        { create } as unknown as OperationsBookings,
        {
          finishCreate: jest.fn().mockResolvedValue({}),
        } as unknown as OperationsPayments,
        {
          officeForProfile: jest.fn().mockResolvedValue({ _id: 'office' }),
        } as unknown as OfficeServicesService,
      );
      const result = api.createKiosk(
        { user: { kioskRoomId: 301, permissions: ['requests.create'] } },
        {
          roomId: 301,
          officeId: 'office',
          date: '2099-10-20',
          startMinute: 600,
          endMinute: 660,
          payer,
          paymentMethod,
          rulesAccepted: true,
        },
        'test-key',
      );

      if (allowed) {
        await expect(result).resolves.toEqual({});
        expect(create).toHaveBeenCalled();
      } else {
        await expect(result).rejects.toMatchObject({
          response: { error: { code: 'invoice_not_available' } },
        });
        expect(create).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['create', 'createKiosk'] as const)(
    'requires rules acceptance and forwards booking payer data through %s',
    async (method) => {
      const actor = { kind: 'resident' };
      const identities = {
        residentActor: jest.fn().mockResolvedValue(actor),
        profileIds: jest.fn().mockResolvedValue(['profile']),
        profile: jest.fn().mockResolvedValue({
          profile: { profileId: 'profile' },
          resource: {},
        }),
      };
      const result = { booking: { id: 1 } };
      const create = jest.fn().mockResolvedValue(result);
      const api = new ResidentBookingsController(
        identities as unknown as OperationsIdentity,
        { create } as unknown as OperationsBookings,
        {
          finishCreate: jest.fn().mockResolvedValue(result),
        } as unknown as OperationsPayments,
        {
          officeForProfile: jest.fn().mockResolvedValue({ _id: 'office' }),
        } as unknown as OfficeServicesService,
      );
      const payer = {
        type: 'ooo',
        values: {
          company: {
            fullName: 'Test company',
            inn: '1234567890',
            ogrn: '1234567890123',
          },
        },
      };
      const draft = {
        roomId: 301,
        officeId: 'office',
        date: '2026-11-27',
        startMinute: 600,
        endMinute: 660,
        payer,
      };
      const req = {
        user:
          method === 'createKiosk'
            ? { kioskRoomId: 301, permissions: ['requests.create'] }
            : { permissions: ['admin.panel', 'bookings.manage'] },
      };
      await expect(api[method](req, draft, 'test-key')).rejects.toMatchObject({
        response: { error: { code: 'booking_rules_required' } },
      });
      expect(create).not.toHaveBeenCalled();
      await expect(
        api[method](req, { ...draft, rulesAccepted: true }, 'test-key'),
      ).resolves.toEqual(result);
      expect(create.mock.calls[0].slice(0, 3)).toEqual([
        actor,
        expect.objectContaining({
          profile_id: 'profile',
          booking_payer: payer,
          booking_rules_accepted: true,
        }),
        'test-key',
      ]);
    },
  );

  it('disables web booking for residents, including requests marked as kiosk', async () => {
    const residentActor = jest.fn();
    const api = new ResidentBookingsController(
      { residentActor } as unknown as OperationsIdentity,
      {} as OperationsBookings,
      {} as OperationsPayments,
      {} as OfficeServicesService,
    );
    const req = {
      user: { permissions: ['passes.view_own', 'requests.create'] },
    };
    const unavailable = {
      status: 403,
      response: { error: { message: 'Бронирование скоро станет доступно.' } },
    };

    await expect(api.rooms(req, 'office')).rejects.toMatchObject(unavailable);
    await expect(
      api.slots(req, '301', '2026-11-27', 'office'),
    ).rejects.toMatchObject(unavailable);
    await expect(api.quote(req, {}, '1')).rejects.toMatchObject(unavailable);
    await expect(api.create(req, {}, 'test-key')).rejects.toMatchObject(
      unavailable,
    );
    await expect(api.createKiosk(req, {}, 'test-key')).rejects.toMatchObject(
      unavailable,
    );
    expect(residentActor).not.toHaveBeenCalled();
  });

  it('requires administrator access and rejects rooms outside the scoped catalog', async () => {
    identity.nativeActor.mockResolvedValueOnce({
      kind: 'admin',
      permissions: [],
    });
    await expect(
      controller.bind({ user: {} }, { roomId: 301 }),
    ).rejects.toMatchObject({ status: 403 });
    for (const roomId of [999, 302, 303]) {
      await expect(
        controller.bind({ user: {} }, { roomId }),
      ).rejects.toMatchObject({ status: 404 });
    }
    expect(devices.insertOne).not.toHaveBeenCalled();
  });

  it('stores only a hash of a random device token, and does not revoke before successful creation', async () => {
    devices.findOne.mockResolvedValue({ _id: 'old', roomId: 301 });
    const result = await controller.bind(
      { user: { userId: 'admin' } },
      { roomId: 301, previousToken: token },
    );
    expect(result.token).toMatch(/^[a-f0-9]{64}$/);
    const stored = devices.insertOne.mock.calls[0][0];
    expect(stored.token).toBeUndefined();
    expect(stored.tokenHash).toBe(
      createHash('sha256').update(result.token).digest('hex'),
    );
    expect(devices.insertOne.mock.invocationCallOrder[0]).toBeLessThan(
      Number(devices.updateOne.mock.invocationCallOrder[0]),
    );
  });

  it('does not revoke a device belonging to another administrator scope', async () => {
    devices.findOne.mockResolvedValue({ _id: 'other', roomId: 999 });
    await expect(
      controller.revoke({ user: {} }, { token }),
    ).rejects.toMatchObject({ status: 403 });
    expect(devices.updateOne).not.toHaveBeenCalled();
  });

  it('stops exposing inactive rooms even when a device token remains valid', async () => {
    devices.findOne.mockResolvedValue({ roomId: 301 });
    bookings.availability.mockResolvedValue({
      room: { id: 301, active: false, type: 'meeting' },
    });
    await expect(controller.status(`Bearer ${token}`)).rejects.toMatchObject({
      status: 404,
    });
  });
});
