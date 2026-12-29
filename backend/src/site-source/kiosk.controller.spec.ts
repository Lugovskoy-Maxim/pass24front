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
      {
        quote,
        pricedCatalog: bookings.adminCatalog,
      } as unknown as OperationsBookings,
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
        {
          create,
          pricedCatalog: bookings.adminCatalog,
        } as unknown as OperationsBookings,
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
        {
          create,
          pricedCatalog: bookings.adminCatalog,
        } as unknown as OperationsBookings,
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

  it('keeps web booking closed to users outside tenant companies', async () => {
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
      response: { error: { code: 'forbidden' } },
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

  it.each([
    { role: 'tenant' },
    { role: 'tenant_employee', parentTenantId: 'owner' },
  ])(
    'allows active $role to reserve a meeting room for an assigned office only',
    async (account) => {
      const user = {
        ...account,
        isActive: true,
        permissions: ['passes.view_own'],
      };
      const req = { user };
      const actor = { kind: 'resident', subject: 'member' };
      const catalog = {
        rooms: [
          { id: 301, type: 'meeting' },
          { id: 302, type: 'meeting', active: false },
          { id: 303, type: 'office' },
        ],
      };
      const profile = {
        profileId: 'profile',
        officeIds: ['own'],
        type: 'individual',
      };
      let mode = 'pass';
      const siteRequest = jest.fn(async (path: string, payload?: unknown) => {
        if (path === 'kiosk-payment-setup') return 'configured';
        expect(payload).toEqual(expect.any(Object));
        if (path === 'kiosk-slots')
          return {
            slots: [
              {
                start_minute: 600,
                end_minute: 660,
                state: 'hold',
                booking_id: 999,
              },
            ],
          };
        if (path === 'kiosk-history') return { items: [] };
        if (path === 'kiosk-hold')
          return {
            booking: { id: 99, status: 'hold', total_amount_minor: 5000 },
            payment: { payment_token: 'mstyle:payment' },
          };
        throw new Error(path);
      });
      const identities = {
        store: { ownership: async () => ({ mode }) },
        residentBookingAuthentication: jest.fn().mockResolvedValue({
          subject: 'member',
          authenticationId: 'trusted',
        }),
        residentActor: jest.fn().mockResolvedValue(actor),
        profileIds: jest.fn().mockResolvedValue(['profile']),
        profile: jest.fn().mockResolvedValue({ profile, resource: {} }),
        assertCanSpendHours: jest.fn().mockResolvedValue(undefined),
        bookingContactStatus: jest
          .fn()
          .mockResolvedValue({ hasEmail: true, hasName: true }),
      };
      const service = {
        officeForProfile: jest.fn(async (p, id) =>
          p.officeIds.includes(id) ? { _id: id } : null,
        ),
        bookingCatalog: jest.fn().mockResolvedValue(catalog),
        hourlyMeetingCatalog: jest.fn().mockResolvedValue(catalog),
        monthlyHours: jest.fn().mockResolvedValue(60),
      };
      const sessions = new Map();
      const sessionStore = {
        findOne: async ({ _id }: any) => sessions.get(_id),
        findOneAndUpdate: async ({ _id }: any, { $setOnInsert }: any) => {
          sessions.set(_id, $setOnInsert);
          return $setOnInsert;
        },
      };
      const customerCancel = jest.fn().mockResolvedValue({});
      const create = jest.fn().mockResolvedValue({ booking: { id: 5 } });
      const quote = jest.fn().mockResolvedValue({ total_amount_minor: 0 });
      const api = new ResidentBookingsController(
        identities as unknown as OperationsIdentity,
        {
          ...bookings,
          store: { collection: () => sessionStore },
          customerCancel,
          create,
          quote,
          pricedCatalog: jest.fn().mockResolvedValue(catalog),
          catalog: { siteRequest, get: jest.fn().mockResolvedValue(catalog) },
          hours: { read: jest.fn().mockResolvedValue({}) },
        } as unknown as OperationsBookings,
        {
          finishCreate: jest.fn().mockResolvedValue({ booking: { id: 5 } }),
          kioskSetupStatus: async () => 'configured',
        } as unknown as OperationsPayments,
        service as unknown as OfficeServicesService,
      );
      const draft = {
        officeId: 'own',
        roomId: 301,
        date: '2099-10-20',
        paymentMethod: 'qr_code',
        startMinute: 600,
        endMinute: 660,
        rulesAccepted: true,
      };
      const denied = { status: 403 };
      await expect(
        api.rooms({ user: { ...user, isActive: false } }, 'own'),
      ).rejects.toMatchObject(denied);
      await expect(
        api.rooms({ user: { ...user, permissions: [] } }, 'own'),
      ).rejects.toMatchObject(denied);
      await expect(api.rooms(req)).rejects.toMatchObject(denied);
      await expect(api.rooms(req, 'other')).rejects.toMatchObject(denied);
      await expect(api.quote(req, draft, '1')).rejects.toMatchObject(denied);
      await expect(api.createKiosk(req, draft, 'key')).rejects.toMatchObject(
        denied,
      );
      await expect(
        api.create(req, { ...draft, officeId: 'other' }, 'key'),
      ).rejects.toMatchObject(denied);
      await expect(api.rooms(req, 'own')).resolves.toMatchObject({
        rooms: [{ id: 301 }],
        availableMinutes: 60,
      });
      await expect(api.slots(req, '301', draft.date, 'own')).resolves.toEqual({
        slots: [
          { start_minute: 600, end_minute: 630, state: 'free' },
          { start_minute: 630, end_minute: 660, state: 'busy' },
        ],
      });
      for (const roomId of [302, 303, 999]) {
        await expect(
          api.slots(req, String(roomId), draft.date, 'own'),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
          api.quote(req, { ...draft, roomId }),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
          api.create(req, { ...draft, roomId }, 'key'),
        ).rejects.toMatchObject({ status: 404 });
      }
      expect(create).not.toHaveBeenCalled();
      await expect(api.quote(req, draft)).resolves.toEqual({
        total_amount_minor: 0,
      });
      await expect(api.create(req, draft, 'key')).resolves.toMatchObject({
        booking: { id: 5 },
      });
      expect(create).toHaveBeenCalledWith(
        actor,
        expect.objectContaining({
          office_id: 'own',
          profile_id: 'profile',
          room_id: 301,
        }),
        'key',
        expect.any(Function),
        undefined,
      );
      await expect(
        api.create(req, { ...draft, endMinute: 630 }, 'short'),
      ).rejects.toMatchObject({ status: 422 });
      await expect(
        api.create(req, { ...draft, paymentMethod: 'invoice' }, 'invoice'),
      ).rejects.toMatchObject({ status: 422 });
      for (const paymentMethod of ['cash', 'balance', undefined]) {
        await expect(
          api.quote(req, { ...draft, paymentMethod }),
        ).rejects.toMatchObject({ status: 422 });
        await expect(
          api.create(req, { ...draft, paymentMethod }, 'invalid'),
        ).rejects.toMatchObject({ status: 422 });
      }
      const invoice = {
        ...draft,
        paymentMethod: 'invoice',
        payer: {
          type: 'ooo',
          values: {
            company: {
              fullName: 'ООО Пример',
              inn: '1234567890',
              ogrn: '1234567890123',
            },
          },
        },
      };
      await api.quote(req, invoice);
      await api.create(req, invoice, 'company');
      expect(create).toHaveBeenLastCalledWith(
        actor,
        expect.objectContaining({
          payment_method: 'invoice',
          booking_payer: invoice.payer,
        }),
        'company',
        undefined,
        undefined,
      );
      await expect(
        api.quote(req, { ...invoice, payer: { type: 'individual' } }),
      ).rejects.toMatchObject({ status: 422 });
      await api.create(req, { ...draft, paymentMethod: 'qr_code' }, 'online');
      expect(create).toHaveBeenLastCalledWith(
        actor,
        expect.objectContaining({ payment_method: 'qr_code' }),
        'online',
        expect.any(Function),
        undefined,
      );
      create.mockClear();
      mode = 'paused';
      await expect(api.create(req, draft, 'paused')).rejects.toMatchObject({
        status: 409,
      });
      const cancellation = { officeId: 'own', revision: 3 };
      mode = 'pass';
      await expect(
        api.cancel(
          req,
          '5',
          { ...cancellation, officeId: 'other' },
          'cancel-1',
        ),
      ).rejects.toMatchObject(denied);
      await expect(
        api.cancel(
          { user: { ...user, kioskRoomId: 301 } },
          '5',
          cancellation,
          'cancel-1',
        ),
      ).rejects.toMatchObject(denied);
      await expect(
        api.cancel(req, '5', cancellation, 'cancel-1'),
      ).resolves.toEqual({
        id: 5,
        status: 'cancelled',
      });
      expect(customerCancel).toHaveBeenCalledWith(
        actor,
        5,
        { revision: 3 },
        'cancel-1',
        true,
      );
      mode = 'mstyle';
      await expect(
        api.cancel(req, '5', cancellation, 'cancel-2'),
      ).rejects.toMatchObject({ status: 409 });
      expect(customerCancel).toHaveBeenCalledTimes(1);
      for (const roomId of [302, 303]) {
        const invalid = { ...draft, roomId };
        const tablet = { user: { ...user, kioskRoomId: roomId } };
        await expect(
          api.slots(req, String(roomId), draft.date, 'own'),
        ).rejects.toMatchObject({ status: 404 });
        await expect(api.quote(req, invalid)).rejects.toMatchObject({
          status: 404,
        });
        await expect(
          api.create(req, invalid, 'invalid-room'),
        ).rejects.toMatchObject({ status: 404 });
        await expect(api.quote(tablet, invalid, '1')).rejects.toMatchObject({
          status: 404,
        });
        await expect(
          api.createKiosk(tablet, invalid, 'stale-binding'),
        ).rejects.toMatchObject({ status: 404 });
      }
      expect(siteRequest).not.toHaveBeenCalled();
      await expect(
        api.create(req, invoice, 'remote-company'),
      ).rejects.toMatchObject({ status: 422 });
      quote.mockResolvedValue({
        pricing_fingerprint: 'price',
        total_amount_minor: 5000,
      });
      const remote = {
        ...draft,
        pricingFingerprint: 'price',
        paymentMethod: 'qr_code',
        profileId: 'fake',
        services: [{ id: 2 }],
      };
      await expect(api.rooms(req, 'own')).resolves.toMatchObject({
        residentBookingEnabled: true,
        onlinePayment: 'configured',
      });
      await expect(api.slots(req, '301', draft.date, 'own')).resolves.toEqual({
        slots: [{ start_minute: 600, end_minute: 660, state: 'busy' }],
      });
      await expect(
        api.create(req, { ...remote, officeId: 'other' }, 'key'),
      ).rejects.toMatchObject(denied);
      await expect(
        api.create(req, { ...remote, pricingFingerprint: 'old' }, 'key'),
      ).rejects.toMatchObject({ status: 409 });
      await expect(api.createKiosk(req, remote, 'key')).rejects.toMatchObject(
        denied,
      );
      expect(identities.residentBookingAuthentication).not.toHaveBeenCalled();
      const key = '215574ad-c36b-4344-8977-392e66534a41';
      await expect(api.create(req, remote, key)).resolves.toMatchObject({
        booking: { id: 99 },
        payment: { payment_token: 'mstyle:payment' },
      });
      await api.create(req, remote, key);
      const holds = siteRequest.mock.calls.filter(
        ([path]) => path === 'kiosk-hold',
      );
      expect(holds).toHaveLength(2);
      expect(holds[0][1]).toMatchObject({
        subject: 'member',
        authentication: { authenticationId: 'trusted' },
        kiosk_session_id: expect.stringMatching(/^[a-f0-9]{64}$/),
        operation_key: expect.stringMatching(/^[a-f0-9]{64}$/),
        booking: {
          profile_id: 'profile',
          room_id: 301,
          duration_min: 60,
          services: [],
          payment_method: 'qr_code',
        },
      });
      expect(identities.residentBookingAuthentication).toHaveBeenCalledTimes(1);
      expect((holds[0][1] as any).kiosk_session_id).toBe(
        (holds[1][1] as any).kiosk_session_id,
      );
      await expect(api.history(req, '1', 'other')).rejects.toMatchObject(
        denied,
      );
      await expect(api.history(req, '1', 'own')).resolves.toEqual({
        items: [],
      });
      expect((holds[0][1] as any).operation_key).toBe(
        (holds[1][1] as any).operation_key,
      );
      expect(create).not.toHaveBeenCalled();
    },
  );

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
