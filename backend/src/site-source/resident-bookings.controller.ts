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
import { randomUUID } from 'node:crypto';
import { OperationsIdentity } from '../operations/operations.identity';
import { OperationsBookings } from '../operations/operations.bookings';
import { OperationsPayments } from '../operations/operations.payments';
import { OperationsExceptionFilter } from '../operations/operations.controller';
import { dateValue, fail, integer } from '../operations/operations.rules';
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
  private assertBookingAccess(user: {
    kioskRoomId?: number;
    permissions?: string[];
  }) {
    if (user.kioskRoomId === undefined && !canManageBookings(user))
      fail('forbidden', 'Бронирование скоро станет доступно.', 403);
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
    this.assertBookingAccess(req.user);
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
    return {
      rooms:
        req.user.kioskRoomId === undefined
          ? catalog.rooms
          : catalog.rooms.filter(
              (room: any) => room.id === req.user.kioskRoomId,
            ),
      officeId: String(office._id),
      profileId: profile.profileId,
      availableMinutes: available,
      monthlyMinutes: quota,
      canSpendHours,
      mode: (await this.identity.store.ownership())?.mode || 'mstyle',
      bookingContact: {
        ...bookingContact,
        hasEmail: Boolean(actor.accountEmail || bookingContact.hasEmail),
      },
      ...(kiosk === '1' && {
        ...(req.user.kioskRoomId !== undefined && {
          bookingDefaults: await this.identity.kioskBookingDefaults(
            actor,
            profile.profileId,
          ),
        }),
        onlinePayment: await this.payments.kioskSetupStatus(),
        passMinutes: await this.bookings.hours.passBalance(
          resource.profileId,
          date ? dateValue(date) : undefined,
        ),
      }),
    };
  }
  @Get('history')
  @Header('Cache-Control', 'no-store')
  async history(@Req() req: any, @Query('page') page?: string) {
    return this.bookings.residentHistory(
      await this.resident(req.user),
      integer(page || 1, 'page', 1, 100000),
      req.user.kioskRoomId,
    );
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
              room.type === 'meeting' &&
              room.active !== false &&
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
    const context = await this.rooms(req, officeId);
    const roomId = integer(id, 'room_id', 1);
    if (!context.rooms.some((r: any) => r.id === roomId))
      fail('room_not_found', 'Переговорная недоступна.', 404);
    return this.bookings.availability(roomId, date, false, true);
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
    if (kiosk && segment.end_minute - segment.start_minute < 60)
      fail('validation_error', 'Минимальная длительность брони — 1 час.', 422);
    if (input.writeoff_min || input.payment_method === 'balance')
      await this.identity.assertCanSpendHours(actor, profile.profileId);
    return { actor, input };
  }
  @Post('quote')
  async quote(
    @Req() req: any,
    @Body() body: any,
    @Query('kiosk') kiosk?: string,
  ) {
    this.assertBookingAccess(req.user);
    const { actor, input } = await this.input(
      req.user,
      body,
      kiosk === '1' || req.user.kioskRoomId !== undefined,
    );
    const quote = await this.bookings.quote(actor, input);
    if (
      ['card_online', 'qr_code'].includes(input.payment_method) &&
      quote.total_amount_minor > 0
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
    this.assertBookingAccess(user);
    if (body?.rulesAccepted !== true)
      fail(
        'booking_rules_required',
        'Подтвердите ознакомление с правилами бронирования и посещения бизнес-центра.',
        422,
      );
    const { actor, input } = await this.input(user, body, deferGateway);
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
        deferGateway
          ? (contact) => this.payments.validateKioskPayment(contact)
          : undefined,
        deferGateway ? 'kiosk' : undefined,
      ),
      deferGateway,
    );
  }
}
