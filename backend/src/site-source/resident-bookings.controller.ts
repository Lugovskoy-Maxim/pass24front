import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  Param,
  Post,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isTenantCompanyUser } from '../common/tenant-account';
import { OperationsIdentity } from '../operations/operations.identity';
import { OperationsBookings } from '../operations/operations.bookings';
import { OperationsPayments } from '../operations/operations.payments';
import { OperationsExceptionFilter } from '../operations/operations.controller';
import {
  dateValue,
  fail,
  integer,
  isActiveMeetingRoom,
} from '../operations/operations.rules';
import { OfficeServicesService } from '../office-services/office-services.service';

function canManageBookings(user: { permissions?: string[] }): boolean {
  return ['admin.panel', 'bookings.manage'].every((permission) =>
    user.permissions?.includes(permission),
  );
}

@Controller('office-services/bookings')
@UseGuards(AuthGuard('jwt'))
@UseFilters(OperationsExceptionFilter)
export class ResidentBookingsController {
  constructor(
    private readonly identity: OperationsIdentity,
    private readonly bookings: OperationsBookings,
    private readonly payments: OperationsPayments,
    private readonly offices: OfficeServicesService,
  ) {}
  private async ownershipMode() {
    const store = (this.identity as any)?.store;
    return typeof store?.ownership === 'function'
      ? (await store.ownership())?.mode || 'mstyle'
      : 'pass';
  }
  private assertBookingAccess(
    user: {
      kioskRoomId?: number;
      permissions?: string[];
      role?: string;
      parentTenantId?: string;
      isActive?: boolean;
    },
    officeId?: string,
    kiosk = false,
  ) {
    if (user.kioskRoomId !== undefined || canManageBookings(user)) return;
    if (
      kiosk ||
      !user.isActive ||
      !isTenantCompanyUser(user) ||
      !user.permissions?.some((p) =>
        ['passes.view_own', 'requests.create'].includes(p),
      )
    )
      fail('forbidden', 'Бронирование недоступно для этого профиля.', 403);
    if (typeof officeId !== 'string' || !officeId.trim())
      fail('office_required', 'Выберите закреплённый офис.', 403);
  }
  private async kioskSession(user: any) {
    if (user.kioskRoomId === undefined || !user.kioskSessionId) return null;
    const session = await this.bookings.store
      .collection('kiosk_sessions')
      .findOne({
        sessionId: user.kioskSessionId,
        userId: user.userId,
        roomId: user.kioskRoomId,
        expiresAt: { $gt: new Date() },
      });
    return session || null;
  }
  private async siteSession(
    user: any,
    actor?: Awaited<ReturnType<OperationsIdentity['residentActor']>>,
    attempt?: string,
  ) {
    if (user.kioskRoomId !== undefined) {
      const session = await this.kioskSession(user);
      if (!session)
        fail('forbidden', 'Войдите в киоск по QR-коду заново.', 401);
      return session;
    }
    if (!actor) fail('forbidden', 'Профиль арендатора недоступен.', 403);
    // The bridge includes its session in the attempt fingerprint. Reuse it for
    // retries, without granting a tablet login or binding a room to the JWT.
    const createSession = async () => ({
      sessionId: randomBytes(32).toString('hex'),
      authentication: await this.identity.residentBookingAuthentication(actor),
    });
    if (!attempt) return createSession();
    const sessions = this.bookings.store.collection('kiosk_sessions');
    const filter = {
      _id:
        'resident:' +
        createHash('sha256')
          .update(JSON.stringify([actor.subject, attempt]))
          .digest('hex'),
    };
    const existing = await sessions.findOne(filter);
    const session =
      existing ??
      (await sessions.findOneAndUpdate(
        filter,
        {
          $setOnInsert: {
            ...(await createSession()),
            expiresAt: new Date(Date.now() + 300000),
          },
        },
        { upsert: true, returnDocument: 'after' },
      ));
    if (!session || session.expiresAt <= new Date())
      fail(
        'booking_attempt_expired',
        'Проверьте историю бронирований перед повтором.',
        409,
      );
    return session;
  }
  private async resident(user: any) {
    if (
      !canManageBookings(user) &&
      !user.permissions?.some((p: string) =>
        ['passes.view_own', 'requests.create'].includes(p),
      )
    )
      fail('forbidden', 'Бронирование недоступно.', 403);
    return this.identity.residentActor(user);
  }
  private async context(user: any, officeId?: string) {
    const actor = await this.resident(user);
    const ids = await this.identity.profileIds(actor);
    for (const id of ids) {
      const { profile, resource } = await this.identity.profile(actor, id);
      const effective = {
        ...profile,
        officeIds: [
          ...new Set([
            ...(profile.officeIds || []),
            ...(resource.officeIds || []),
          ]),
        ],
      };
      try {
        const office = await this.offices.officeForProfile(effective, officeId);
        if (office) return { actor, profile, resource, effective, office };
      } catch (e) {
        if (!(e instanceof ForbiddenException)) throw e;
      }
    }
    fail(
      'office_required',
      'В профиле нет доступного офиса. Обратитесь к администратору.',
      403,
    );
  }
  @Get('context')
  @Header('Cache-Control', 'no-store')
  async rooms(
    @Req() req: any,
    @Query('officeId') officeId?: string,
    @Query('kiosk') kiosk?: string,
    @Query('date') date?: string,
  ) {
    const context = await this.roomContext(req, officeId, kiosk, date);
    if (req.user.kioskRoomId !== undefined || canManageBookings(req.user))
      return context;
    const enabled = ['pass', 'mstyle'].includes(context.mode);
    const onlinePayment = !enabled
      ? 'unavailable'
      : context.mode === 'mstyle'
        ? await this.bookings.catalog
            .siteRequest('kiosk-payment-setup')
            .catch(() => 'unavailable')
        : await this.payments.kioskSetupStatus();
    return { ...context, residentBookingEnabled: enabled, onlinePayment };
  }
  private async roomContext(
    req: any,
    officeId?: string,
    kiosk?: string,
    date?: string,
  ) {
    this.assertBookingAccess(req.user, officeId, kiosk === '1');
    const { actor, profile, resource, effective, office } = await this.context(
      req.user,
      officeId,
    );
    let catalog = await this.offices.bookingCatalog(
      await this.bookings.catalog.get(),
      effective,
      String(office._id),
    );
    catalog = await this.offices.hourlyMeetingCatalog(catalog, true);
    const { account } = await this.bookings.hours.read(
      actor,
      profile.profileId,
    );
    const quota =
      (await this.offices.monthlyHours(resource)) ??
      resource.memberPolicy?.residentHoursMonthlyQuotaMin ??
      0;
    const available = account ? this.bookings.hours.available(account) : quota;
    let canSpendHours = true;
    try {
      await this.identity.assertCanSpendHours(actor, profile.profileId);
    } catch {
      canSpendHours = false;
    }
    const bookingContact = await this.identity.bookingContactStatus(
      profile.profileId,
    );
    const mode = await this.ownershipMode();
    const kioskSession = await this.kioskSession(req.user);
    return {
      rooms: catalog.rooms.filter(
        (room: any) =>
          isActiveMeetingRoom(room) &&
          (req.user.kioskRoomId === undefined ||
            room.id === req.user.kioskRoomId),
      ),
      officeId: String(office._id),
      profileId: profile.profileId,
      availableMinutes: available,
      monthlyMinutes: quota,
      canSpendHours,
      mode,
      invoiceAvailable:
        profile.type === 'company' && profile.privateDataComplete === true,
      kioskBookingEnabled:
        req.user.kioskRoomId !== undefined &&
        (mode === 'pass' || !!kioskSession),
      bookingContact: {
        ...bookingContact,
        hasEmail: Boolean(actor.accountEmail || bookingContact.hasEmail),
      },
      ...(kiosk === '1' && {
        bookingProfile: {
          type: profile.type,
          privateDataComplete: profile.privateDataComplete === true,
        },
        ...(req.user.kioskRoomId !== undefined && {
          bookingDefaults: await this.identity.kioskBookingDefaults(
            actor,
            profile.profileId,
          ),
        }),
        onlinePayment:
          mode === 'mstyle'
            ? await this.bookings.catalog.siteRequest('kiosk-payment-setup')
            : await this.payments.kioskSetupStatus(),
        passMinutes: await this.bookings.hours.passBalance(
          resource.profileId,
          date ? dateValue(date) : undefined,
        ),
      }),
    };
  }
  @Get('history')
  @Header('Cache-Control', 'no-store')
  async history(
    @Req() req: any,
    @Query('page') page?: string,
    @Query('officeId') officeId?: string,
  ) {
    if (
      (await this.ownershipMode()) === 'mstyle' &&
      (req.user.kioskRoomId !== undefined || !canManageBookings(req.user))
    ) {
      if (req.user.kioskRoomId === undefined)
        this.assertBookingAccess(req.user, officeId);
      const actor =
        req.user.kioskRoomId === undefined
          ? (await this.context(req.user, officeId)).actor
          : undefined;
      const session = await this.siteSession(req.user, actor);
      return this.bookings.catalog.siteRequest('kiosk-history', {
        subject: session.authentication.subject,
        authentication: session.authentication,
        kiosk_session_id: session.sessionId,
      });
    }
    return this.bookings.residentHistory(
      await this.resident(req.user),
      integer(page || 1, 'page', 1, 100000),
      req.user.kioskRoomId,
    );
  }
  @Post(':id/cancel')
  @Header('Cache-Control', 'no-store')
  async cancel(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: { officeId: string; revision: number },
    @Headers('idempotency-key') key: string,
  ) {
    const user = req.user;
    if (user.kioskRoomId !== undefined || canManageBookings(user))
      fail('forbidden', 'Отмена доступна только арендаторам.', 403);
    this.assertBookingAccess(user, body?.officeId);
    if ((await this.ownershipMode()) !== 'pass')
      fail('cancel_unavailable', 'Для отмены обратитесь к администратору.');
    const { actor } = await this.context(user, body.officeId);
    const bookingId = integer(id, 'id', 1);
    await this.bookings.customerCancel(
      actor,
      bookingId,
      { revision: integer(body.revision, 'revision', 1) },
      key,
      true,
    );
    return { id: bookingId, status: 'cancelled' };
  }

  @Get(':id/resume-payment')
  @Header('Cache-Control', 'no-store')
  async resumePayment(@Req() req: any, @Param('id') id: string) {
    if (req.user.kioskRoomId === undefined)
      fail('forbidden', 'Продолжите оплату на планшете переговорной.', 403);
    return this.bookings.resumeKioskPayment(
      await this.resident(req.user),
      req.user.kioskRoomId,
      integer(id, 'id', 1),
    );
  }
  @Post('meeting-pass')
  @Header('Cache-Control', 'no-store')
  async meetingPass(
    @Req() req: any,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    const { actor, profile, resource, effective, office } = await this.context(
      req.user,
      body.officeId,
    );
    await this.identity.assertCanSpendHours(actor, profile.profileId);
    const offer = {
      hours: integer(body.hours, 'hours', 1, 1000),
      priceMinor: integer(body.priceMinor, 'priceMinor', 100, 100000000),
    };
    return this.payments.buyMeetingPass(
      actor,
      resource.profileId,
      offer,
      {
        email: actor.accountEmail,
        phone: req.user.accountPhone,
      },
      key,
      async () => {
        const catalog = await this.offices.bookingCatalog(
          await this.bookings.catalog.get(),
          effective,
          String(office._id),
        );
        if (
          !catalog.rooms.some(
            (room: any) =>
              isActiveMeetingRoom(room) &&
              room.office_service?.mode !== 'included' &&
              (req.user.kioskRoomId === undefined ||
                room.id === req.user.kioskRoomId),
          )
        )
          fail(
            'room_not_found',
            'Переговорная недоступна для этого офиса.',
            404,
          );
        if (
          !(await this.offices.meetingRates()).passes.some(
            (item) =>
              item.hours === offer.hours &&
              item.priceMinor === offer.priceMinor,
          )
        )
          fail('price_changed', 'Цена абонемента изменилась. Обновите тарифы.');
      },
    );
  }
  @Get('rooms/:id/slots')
  async slots(
    @Req() req: any,
    @Param('id') id: string,
    @Query('date') date: string,
    @Query('officeId') officeId: string,
  ) {
    const context = await this.roomContext(req, officeId);
    const roomId = integer(id, 'room_id', 1);
    if (!context.rooms.some((r: any) => r.id === roomId))
      fail('room_not_found', 'Переговорная недоступна.', 404);
    if (
      context.mode === 'mstyle' &&
      (req.user.kioskRoomId !== undefined || !canManageBookings(req.user))
    ) {
      if (req.user.kioskRoomId !== undefined) await this.siteSession(req.user);
      const response = await this.bookings.catalog.siteRequest('kiosk-slots', {
        room_id: roomId,
        date: dateValue(date),
      });
      return {
        slots: (response?.slots || []).map((slot: any) => ({
          start_minute: slot.start_minute,
          end_minute: slot.end_minute,
          state: slot.state === 'free' ? 'free' : 'busy',
        })),
      };
    }
    const availability = await this.bookings.availability(
      roomId,
      date,
      false,
      true,
    );
    if (!isActiveMeetingRoom(availability.room))
      fail('room_not_found', 'Переговорная недоступна.', 404);
    if (req.user.kioskRoomId !== undefined || canManageBookings(req.user))
      return availability;
    return {
      slots: availability.slots.map(({ start_minute, end_minute, state }) => ({
        start_minute,
        end_minute,
        state: state === 'free' ? 'free' : 'busy',
      })),
    };
  }
  private async input(user: any, body: any, kiosk = false) {
    const roomId = integer(body.roomId, 'roomId', 1);
    if (user.kioskRoomId !== undefined && roomId !== user.kioskRoomId)
      fail('forbidden', 'Сессия действует только для этой переговорной.', 403);
    const { actor, profile } = await this.context(user, body.officeId);
    const input = {
      room_id: roomId,
      office_id: body.officeId,
      profile_id: profile.profileId,
      payment_method: [
        'cash',
        'invoice',
        'balance',
        'card_online',
        'qr_code',
      ].includes(body.paymentMethod)
        ? body.paymentMethod
        : 'cash',
      writeoff_min: integer(body.writeoffMinutes || 0, 'writeoffMinutes'),
      segments: [
        {
          date: body.date,
          start_minute: integer(body.startMinute, 'startMinute', 0, 1439),
          end_minute: integer(body.endMinute, 'endMinute', 1, 1440),
        },
      ],
      comment_client: body.comment || '',
      ...((!actor.accountEmail && body.email) || body.contactName
        ? {
            booking_contact: {
              email: actor.accountEmail
                ? undefined
                : typeof body.email === 'string'
                  ? body.email.trim() || undefined
                  : body.email,
              displayName: body.contactName,
            },
          }
        : {}),
      pricing_fingerprint: body.pricingFingerprint,
    };
    const [segment] = input.segments;
    if (
      (kiosk || !canManageBookings(user)) &&
      segment.end_minute - segment.start_minute < 60
    )
      fail('validation_error', 'Минимальная длительность брони — 1 час.', 422);
    if (input.writeoff_min || input.payment_method === 'balance')
      await this.identity.assertCanSpendHours(actor, profile.profileId);
    if (user.kioskRoomId === undefined && !canManageBookings(user)) {
      if (!['invoice', 'qr_code', 'card_online'].includes(body.paymentMethod))
        fail('validation_error', 'Выберите оплату онлайн или по счёту.', 422);
      if (input.payment_method === 'invoice') {
        const eligible =
          body.payer === undefined
            ? profile.type === 'company' && profile.privateDataComplete === true
            : ['ooo', 'ip'].includes(body.payer?.type) &&
              (await this.ownershipMode()) === 'pass';
        if (!eligible)
          fail(
            'invoice_not_available',
            'Для оплаты по счёту укажите реквизиты организации или ИП.',
            422,
          );
      }
    }
    if (kiosk || !canManageBookings(user)) {
      const catalog = await this.bookings.pricedCatalog(actor, input);
      if (
        !catalog.rooms.some(
          (room: any) => room.id === roomId && isActiveMeetingRoom(room),
        )
      )
        fail('room_not_found', 'Переговорная недоступна для этого офиса.', 404);
    }
    return { actor, input, profile };
  }
  @Post('quote')
  async quote(
    @Req() req: any,
    @Body() body: any,
    @Query('kiosk') kiosk?: string,
  ) {
    this.assertBookingAccess(req.user, body?.officeId, kiosk === '1');
    const { actor, input } = await this.input(
      req.user,
      body,
      kiosk === '1' || req.user.kioskRoomId !== undefined,
    );
    const quote = await this.bookings.quote(actor, input);
    if (
      ['card_online', 'qr_code'].includes(input.payment_method) &&
      quote.total_amount_minor > 0 &&
      (await this.ownershipMode()) !== 'mstyle'
    )
      await this.payments.validateKioskPayment();
    return quote;
  }
  @Post()
  async create(
    @Req() req: any,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.createBooking(req.user, body, key, false);
  }
  @Post('kiosk')
  async createKiosk(
    @Req() req: any,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.createBooking(req.user, body, key, true);
  }
  private async createBooking(
    user: any,
    body: any,
    key: string,
    deferGateway: boolean,
  ) {
    this.assertBookingAccess(user, body?.officeId, deferGateway);
    if (body?.rulesAccepted !== true)
      fail(
        'booking_rules_required',
        'Подтвердите ознакомление с правилами бронирования и посещения бизнес-центра.',
        422,
      );
    const kiosk = deferGateway || user.kioskRoomId !== undefined;
    const { actor, input, profile } = await this.input(user, body, kiosk);
    const webTenant = !kiosk && !canManageBookings(user);
    const mode = await this.ownershipMode();
    if (mode !== 'pass' && mode !== 'mstyle')
      fail('booking_paused', 'Приём бронирований временно приостановлен.', 409);
    const companyPayer =
      profile.type === 'company' &&
      (body.payer === undefined ||
        body.payer?.type === 'ooo' ||
        body.payer?.type === 'ip');
    if (kiosk && input.payment_method === 'invoice' && !companyPayer)
      fail(
        'invoice_not_available',
        'Оплата по счёту доступна для организаций и ИП.',
        422,
      );
    if (mode === 'mstyle' && (webTenant || user.kioskRoomId !== undefined)) {
      if (webTenant) {
        if (
          input.payment_method === 'invoice' &&
          (body.payer !== undefined || !profile.privateDataComplete)
        )
          fail(
            'profile_data_required',
            'Для оплаты по счёту заполните реквизиты в профиле.',
            409,
          );
        if (!key?.trim())
          fail('validation_error', 'Не указан ключ бронирования.', 422);
        const quote = await this.bookings.quote(actor, input);
        if (
          !input.pricing_fingerprint ||
          input.pricing_fingerprint !== quote.pricing_fingerprint
        )
          fail(
            'price_changed',
            'Стоимость изменилась. Пересчитайте бронирование.',
            409,
          );
      }
      const session = await this.siteSession(
        user,
        actor,
        webTenant ? key : undefined,
      );
      const [segment] = input.segments;
      const result = await this.bookings.catalog.siteRequest('kiosk-hold', {
        subject: session.authentication.subject,
        authentication: session.authentication,
        kiosk_session_id: session.sessionId,
        operation_key: webTenant
          ? createHash('sha256')
              .update('resident:' + key)
              .digest('hex')
          : key || randomUUID().replace(/-/g, ''),
        booking: {
          room_id: input.room_id,
          booking_mode: 'slots',
          date: segment.date,
          start_minute: segment.start_minute,
          duration_min: segment.end_minute - segment.start_minute,
          payment_method: input.payment_method,
          writeoff_min: input.writeoff_min,
          profile_id: input.profile_id,
          services: webTenant ? [] : body.services || [],
          comment_client: input.comment_client,
          source: 'kiosk',
        },
      });
      const booking = result?.booking || {};
      return {
        booking: {
          id: integer(booking.id, 'bookingId', 1),
          number: booking.number,
          status: booking.status,
          status_label: booking.status_label || booking.status,
          total_amount_minor: booking.total_amount_minor,
        },
        payment: {
          payment_token: result?.payment?.payment_token || '',
        },
      };
    }
    const deferred =
      deferGateway ||
      (webTenant && ['qr_code', 'card_online'].includes(input.payment_method));
    return this.payments.finishCreate(
      actor,
      await this.bookings.create(
        actor,
        {
          ...input,
          booking_rules_accepted: true,
          ...(body.payer !== undefined && { booking_payer: body.payer }),
        },
        key || randomUUID(),
        deferred
          ? (contact) => this.payments.validateKioskPayment(contact)
          : undefined,
        deferGateway ? 'kiosk' : undefined,
      ),
      deferred,
    );
  }
}
