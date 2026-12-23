import { MstyleReadinessService } from '../integrations/mstyle-v2/mstyle-v2.readiness';
import {
  ArgumentsHost,
  Body,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpException,
  Logger,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  SetMetadata,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Response } from 'express';
import { ObjectId } from 'mongodb';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequireAllPermissions } from '../auth/permissions.decorator';
import {
  MstyleEnabledGuard,
  type MstyleRequest,
  MstyleRequestGuard,
  MstyleRouteContextGuard,
  MstyleServiceTokenGuard,
  REQUIRE_REQUEST_ID,
} from '../integrations/mstyle-v2/mstyle-v2.http';
import { membershipIsEffective } from '../integrations/mstyle-v2/mstyle-v2.membership-policy';
import { ProblemException } from '../integrations/mstyle-v2/mstyle-v2.problem';
import { OperationsStore } from './operations.store';
import { Bitrix24Service } from '../integrations/bitrix24/bitrix24.service';
import { OperationsIdentity } from './operations.identity';
import { OperationsSupport } from './operations.support';
import { OperationsBookings } from './operations.bookings';
import { OperationsPayments } from './operations.payments';
import { OperationsHours } from './operations.hours';
import {
  bookingNeedsAction,
  sqlNow,
  fail,
  integer,
  normalizeSegments,
  OperationsActor,
} from './operations.rules';

@Catch()
export class OperationsExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(OperationsExceptionFilter.name);
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Retry-After', '10');
    if (error instanceof ProblemException)
      return response
        .status(error.getStatus())
        .json(
          error.toBody(host.switchToHttp().getRequest().mstyleRequestId || ''),
        );
    if (error instanceof HttpException)
      return response.status(error.getStatus()).json(error.getResponse());
    // Only the exception class and code location: messages may contain private data.
    const location =
      error instanceof Error
        ? error.stack
            ?.split('\n')
            .slice(1, 3)
            .map((line) => line.trim())
            .join(' | ')
        : '';
    this.logger.error(
      `Unhandled operations error: ${error instanceof Error ? error.name : typeof error}; ${location || 'no stack'}`,
    );
    return response.status(503).json({
      ok: false,
      error: {
        code: 'service_unavailable',
        message: 'Сервис временно недоступен. Повторите позже.',
      },
    });
  }
}
@Controller('admin')
@UseGuards(AuthGuard('jwt'), PermissionsGuard)
@RequireAllPermissions('admin.panel')
@UseFilters(OperationsExceptionFilter)
export class OperationsAdminController {
  constructor(
    readonly store: OperationsStore,
    readonly identity: OperationsIdentity,
    readonly support: OperationsSupport,
    readonly bookings: OperationsBookings,
    readonly payments: OperationsPayments,
    readonly hours: OperationsHours,
    @Optional() readonly bitrix?: Bitrix24Service,
    @Optional() readonly readiness?: MstyleReadinessService,
  ) {}
  @Get('work-queue/counts')
  @Header('Cache-Control', 'no-store')
  async counts(@Req() req: any) {
    const permissions: string[] = req.user.permissions || [];
    const actor = await this.identity.nativeActor(req.user);
    const today = sqlNow().slice(0, 10);
    const bookingRows = permissions.includes('bookings.manage')
      ? await this.store
          .collection('bookings')
          .find(await this.identity.bookingFilter(actor), {
            projection: {
              source: 1,
              date: 1,
              start_minute: 1,
              segments: {
                $filter: {
                  input: { $ifNull: ['$segments', []] },
                  as: 'segment',
                  cond: { $eq: ['$$segment.date', today] },
                },
              },
              id: 1,
              'room.title': 1,
              status: 1,
              payment_status: 1,
              payment_method: 1,
              paid_at: 1,
              expires_at: 1,
              requires_attention: 1,
            },
          })
          .toArray()
      : [];
    const bookings = bookingRows.filter(bookingNeedsAction).length;

    const minute = Math.floor((Date.now() / 60000 + 180) % 1440);
    const intervals = bookingRows
      .filter(
        (row) =>
          ![
            'completed',
            'cancelled',
            'expired',
            'rejected',
            'draft',
            'blocked',
          ].includes(row.status),
      )
      .flatMap((row) =>
        (row.segments || [])
          .filter(
            (slot: { date: string; end_minute: number }) =>
              slot.date === today && slot.end_minute > minute,
          )
          .map((slot: { start_minute: number; end_minute: number }) => ({
            id: row.id,
            title: row.room?.title,
            start: slot.start_minute,
            end: slot.end_minute,
          })),
      )
      .sort((a, b) => a.start - b.start);
    const queue = permissions.includes('support.manage')
      ? await this.support.list(actor, { needs_action: '1' })
      : null;
    const support = queue?.total ?? 0;
    return {
      bookings,
      support,
      total: bookings + support,
      ...(permissions.includes('admin.settings') && {
        mstyle: this.readiness?.status(),
      }),
      overdue: queue?.overdue ?? 0,
      upcoming: intervals.slice(0, 5),
      starting: intervals.filter(
        (s) => s.start >= minute && s.start - minute <= 15,
      ).length,
      occupied: new Set(
        intervals.filter((s) => s.start <= minute).map((s) => s.id),
      ).size,
      mode: (await this.store.ownership())?.mode || 'mstyle',
    };
  }
  @Get('booking-requests/catalog')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('bookings.manage')
  async catalog(@Req() req: any) {
    return this.bookings.adminCatalog(
      await this.identity.nativeActor(req.user),
    );
  }
  @Get('booking-requests/profiles')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('bookings.manage')
  async profiles(@Req() req: any, @Query('q') query = '') {
    const actor = await this.identity.nativeActor(req.user);
    const normalize = (value: string) =>
      value.toLowerCase().replace(/ё/g, 'е').trim();
    const terms = normalize(String(query).slice(0, 100))
      .split(/\s+/)
      .filter(Boolean);
    const profiles = await this.store
      .canonical('profiles')
      .find({ status: 'active' })
      .toArray();
    const profilesById = new Map(
      profiles.map((profile) => [profile.profileId, profile]),
    );
    const officeIds = [
      ...new Set(
        profiles.flatMap((profile) => (profile.officeIds || []).map(String)),
      ),
    ];
    const offices = officeIds.length
      ? await this.store.connection
          .db!.collection('offices')
          .find(
            {
              $or: [
                { externalId: { $in: officeIds } },
                {
                  _id: {
                    $in: officeIds
                      .filter((id) => /^[a-f\d]{24}$/i.test(id))
                      .map((id) => new ObjectId(id)),
                  },
                },
              ],
              ...(actor.role &&
                actor.role !== 'admin' && {
                  property: {
                    $in: (actor.propertyIds || [])
                      .filter((id) => /^[a-f\d]{24}$/i.test(id))
                      .map((id) => new ObjectId(id)),
                  },
                }),
            },
            { projection: { number: 1, externalId: 1 } },
          )
          .toArray()
      : [];
    const officesById = new Map<string, string>();
    for (const office of offices) {
      if (!office.number) continue;
      officesById.set(String(office._id), String(office.number));
      if (office.externalId)
        officesById.set(String(office.externalId), String(office.number));
    }
    const items: any[] = [];
    for (const profile of profiles) {
      if (!(await this.identity.canAccessProfile(actor, profile))) continue;
      const members = await this.store
        .canonical('memberships')
        .find({ profileId: profile.profileId, status: 'active' })
        .toArray();
      const effective = members.filter((m) => membershipIsEffective(m));
      const member = effective.find((m) => m.role === 'owner') || effective[0];
      const identity = member
        ? await this.store
            .canonical('identities')
            .findOne({ subject: member.subject, identityStatus: 'active' })
        : null;
      if (!identity) continue;
      const parent = profilesById.get(profile.resourceOwnerProfileId);
      const officeNumbers = [
        ...new Set(
          [...(profile.officeIds || []), ...(parent?.officeIds || [])]
            .map((id) => officesById.get(String(id)))
            .filter((number): number is string => Boolean(number)),
        ),
      ];
      const item = {
        profile_id: profile.profileId,
        label: profile.label || profile.profileId,
        owner_subject: identity.subject,
        owner_name: identity.displayName || identity.name || '',
        office_numbers: officeNumbers,
      };
      const searchText = normalize(
        [
          item.label,
          profile.companyName,
          item.owner_name,
          item.profile_id,
          item.owner_subject,
          ...officeNumbers.map((number) => `офис ${number}`),
        ]
          .filter(Boolean)
          .join(' '),
      );
      if (terms.every((term) => searchText.includes(term))) items.push(item);
      if (items.length >= 100) break;
    }
    return { items };
  }
  @Get('booking-requests/availability')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('bookings.manage')
  async availability(@Req() req: any, @Query() q: any) {
    const roomId = integer(q.room_id, 'room_id', 1);
    const catalog = await this.bookings.adminCatalog(
      await this.identity.nativeActor(req.user),
    );
    if (!catalog.rooms.some((room: any) => room.id === roomId))
      fail('room_not_found', 'Помещение недоступно.', 404);
    return this.bookings.availability(roomId, String(q.date || ''), true);
  }
  @Get('booking-requests')
  @Header('Cache-Control', 'no-store')
  async list(@Req() req: any, @Query() q: any) {
    return this.bookings.list(await this.identity.nativeActor(req.user), q);
  }
  @Get('booking-requests/:id')
  @Header('Cache-Control', 'no-store')
  async detail(@Req() req: any, @Param('id') id: string) {
    return this.bookings.detail(
      await this.identity.nativeActor(req.user),
      integer(id, 'id', 1),
    );
  }
  @Post('booking-requests')
  @Header('Cache-Control', 'no-store')
  async create(
    @Req() req: any,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.bookings.create(
      await this.identity.nativeActor(req.user),
      body,
      key,
    );
  }
  @Post('booking-requests/quote')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('bookings.manage')
  async quote(@Req() req: any, @Body() body: any) {
    return this.bookings.quote(await this.identity.nativeActor(req.user), body);
  }
  @Post('booking-requests/blocks')
  @Header('Cache-Control', 'no-store')
  async block(
    @Req() req: any,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.bookings.block(
      await this.identity.nativeActor(req.user),
      body,
      key,
    );
  }
  @Patch('booking-requests/:id')
  @Header('Cache-Control', 'no-store')
  async edit(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.bookings.change(
      await this.identity.nativeActor(req.user),
      integer(id, 'id', 1),
      'edit',
      body,
      key,
    );
  }
  @Post('booking-requests/:id/:action')
  @Header('Cache-Control', 'no-store')
  async action(
    @Req() req: any,
    @Param('id') id: string,
    @Param('action') action: string,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    const actor = await this.identity.nativeActor(req.user);
    const n = integer(id, 'id', 1);
    if (action === 'issue-invoice')
      return this.payments.invoice(actor, n, body, key);
    if (action === 'send-invoice')
      return this.payments.sendInvoice(actor, n, body, key);
    if (action === 'send-payment-link')
      return this.payments.sendPaymentLink(actor, n, body, key);
    if (action === 'transfer' || action === 'extend')
      return this.bookings.change(actor, n, action, body, key);
    if (action === 'repeat') return this.bookings.repeat(actor, n, body, key);
    return this.bookings.action(actor, n, action, body, key);
  }
  @Get('booking-requests/:id/invoice.pdf')
  @Header('Cache-Control', 'no-store')
  async invoice(
    @Req() req: any,
    @Param('id') id: string,
    @Res() response: Response,
  ) {
    const file = await this.payments.invoicePdf(
      await this.identity.nativeActor(req.user),
      integer(id, 'id', 1),
    );
    response
      .set({
        'Content-Type': 'application/pdf',
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      })
      .send(file.bytes);
  }
  @Get('resident-hours/:profileId')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('bookings.manage')
  async balance(@Req() req: any, @Param('profileId') id: string) {
    return this.hours.read(await this.identity.nativeActor(req.user), id);
  }
  @Post('resident-hours/:profileId/adjustments')
  @Header('Cache-Control', 'no-store')
  async adjust(
    @Req() req: any,
    @Param('profileId') id: string,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.hours.adjust(
      await this.identity.nativeActor(req.user),
      id,
      body,
      key,
    );
  }
  @Get('service-requests')
  @Header('Cache-Control', 'no-store')
  async tickets(@Req() req: any, @Query() q: any) {
    return this.support.list(await this.identity.nativeActor(req.user), q);
  }
  @Get('service-requests/integration')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('support.manage')
  integration() {
    return (
      this.bitrix?.health() || {
        enabled: false,
        configured: false,
        ready: false,
      }
    );
  }

  @Post('service-requests/integration/check')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('support.manage')
  checkIntegration() {
    return (
      this.bitrix?.health(true) || {
        enabled: false,
        configured: false,
        ready: false,
      }
    );
  }
  @Get('service-requests/:id')
  @Header('Cache-Control', 'no-store')
  async ticket(@Req() req: any, @Param('id') id: string) {
    return this.support.detail(
      await this.identity.nativeActor(req.user),
      integer(id, 'id', 1),
    );
  }
  @Get('service-requests/integration/users')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('support.manage')
  async crmUsers() {
    return { items: (await this.bitrix?.client.staff()) || [] };
  }
  @Get('service-requests/integration/assignment-settings')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('support.manage')
  crmAssignmentSettings() {
    return this.bitrix?.assignmentSettings() || { userId: null, name: '' };
  }
  @Patch('service-requests/integration/assignment-settings')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('support.manage', 'admin.settings')
  saveCrmAssignmentSettings(@Body() body: any) {
    if (!this.bitrix) fail('service_unavailable', 'CRM недоступна.', 503);
    return this.bitrix.saveAssignmentSettings(body);
  }
  @Post('service-requests/:id/assignment')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('support.manage')
  assignTicket(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.identity
      .nativeActor(req.user)
      .then((actor) =>
        this.support.assign(actor, integer(id, 'id', 1), body, key),
      );
  }
  @Post('service-requests/attachments')
  @Header('Cache-Control', 'no-store')
  async upload(
    @Req() req: any,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.support.upload(
      await this.identity.nativeActor(req.user),
      body,
      key,
    );
  }
  @Get('service-requests/attachments/:id')
  @Header('Cache-Control', 'no-store')
  async download(
    @Req() req: any,
    @Param('id') id: string,
    @Res() response: Response,
  ) {
    const file = await this.support.download(
      await this.identity.nativeActor(req.user),
      integer(id, 'id', 1),
    );
    response
      .set({
        'Content-Type': file.mime,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      })
      .send(file.bytes);
  }
  @Post('service-requests/:id/messages')
  @Header('Cache-Control', 'no-store')
  async reply(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.support.reply(
      await this.identity.nativeActor(req.user),
      integer(id, 'id', 1),
      body,
      key,
    );
  }
  @Patch('service-requests/:id/status')
  @Header('Cache-Control', 'no-store')
  async status(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: any,
    @Headers('idempotency-key') key: string,
  ) {
    return this.support.status(
      await this.identity.nativeActor(req.user),
      integer(id, 'id', 1),
      body,
      key,
    );
  }
}

@Controller('internal/integrations/mstyle/v2')
@UseGuards(
  MstyleEnabledGuard,
  MstyleServiceTokenGuard,
  MstyleRequestGuard,
  MstyleRouteContextGuard,
)
@SetMetadata(REQUIRE_REQUEST_ID, true)
@UseFilters(OperationsExceptionFilter)
export class OperationsPrivateController {
  constructor(
    readonly store: OperationsStore,
    readonly support: OperationsSupport,
    readonly bookings: OperationsBookings,
    readonly payments: OperationsPayments,
    readonly hours: OperationsHours,
  ) {}
  @HttpCode(200)
  @Post('operations/public')
  @Header('Cache-Control', 'no-store')
  publicRead(@Body() body: any) {
    if (body.action === 'payment.status')
      return this.payments.publicStatus(
        integer(body.booking_id, 'booking_id', 1),
        String(body.token || ''),
      );
    if (body.action === 'availability')
      return this.bookings.availability(
        integer(body.room_id, 'room_id', 1),
        String(body.date || ''),
        false,
        true,
      );
    if (body.action === 'catalog') return this.bookings.publicCatalog();
    if (body.action === 'ownership')
      return this.store.ownership().then((s) => ({
        mode: s?.mode || 'mstyle',
        generation: s?.generation || 1,
      }));
    fail('forbidden', 'Операция недоступна.', 403);
  }
  @HttpCode(200)
  @Post('operations/system')
  @Header('Cache-Control', 'no-store')
  system(@Body() body: any, @Req() req: MstyleRequest) {
    if (req.mstyleActorRef !== 'system:operations')
      fail('forbidden', 'Недопустимый контекст операции.', 403);
    if (body.action === 'payment.webhook')
      return this.payments.webhook(body.payload);
    fail('forbidden', 'Операция недоступна.', 403);
  }
  @HttpCode(200)
  @Post('operations/resident')
  @Header('Cache-Control', 'no-store')
  resident(
    @Body() body: any,
    @Req() req: MstyleRequest,
    @Headers('idempotency-key') key: string,
  ) {
    if (!req.mstyleResidentSubject)
      fail('unauthorized', 'Необходима авторизация.', 401);
    return this.dispatch(
      {
        ref: 'resident:' + req.mstyleResidentSubject,
        kind: 'resident',
        subject: req.mstyleResidentSubject,
      },
      body,
      key,
    );
  }
  @HttpCode(200)
  @Post('guest-parties/:guestPartyId/operations')
  @Header('Cache-Control', 'no-store')
  guest(
    @Body() body: any,
    @Req() req: MstyleRequest,
    @Headers('idempotency-key') key: string,
  ) {
    if (!req.mstyleGuestPartyId)
      fail('unauthorized', 'Подтвердите телефон гостя.', 401);
    if (
      ![
        'booking.create',
        'booking.detail',
        'booking.payment',
        'booking.quote',
      ].includes(body.action)
    )
      fail('forbidden', 'Операция недоступна гостю.', 403);
    return this.dispatch(
      {
        ref: 'guest:' + req.mstyleGuestPartyId,
        kind: 'guest',
        guestPartyId: req.mstyleGuestPartyId,
      },
      body,
      key,
    );
  }
  async dispatch(actor: OperationsActor, body: any, key: string) {
    const input = body.input || {};
    const id = body.id == null ? 0 : integer(body.id, 'id', 1);
    switch (body.action) {
      case 'booking.conflicts': {
        if (id) await this.bookings.detail(actor, id);
        const conflicts = await this.bookings.conflicts(
          integer(input.room_id, 'room_id', 1),
          normalizeSegments(input.segments),
          id,
        );
        return { conflict: conflicts.length > 0 };
      }
      case 'booking.list':
        return this.bookings.list(actor, input);
      case 'booking.detail':
        return this.bookings.detail(actor, id);
      case 'booking.payment': {
        const result = await this.bookings.detail(actor, id);
        return {
          booking: result.booking,
          payment: {
            status: result.booking.payment_status,
            confirmation_url: result.booking.payment_url || null,
            pending:
              result.booking.status === 'hold' && !result.booking.payment_url,
          },
        };
      }
      case 'booking.quote':
        return this.bookings.quote(actor, input);
      case 'booking.create':
        return this.payments.finishCreate(
          actor,
          await this.bookings.create(actor, input, key),
        );
      case 'booking.cancel':
        return this.bookings.customerCancel(actor, id, input, key);
      case 'booking.transfer':
        return this.payments.finishChange(
          actor,
          await this.bookings.change(actor, id, 'transfer', input, key),
        );
      case 'booking.extend':
        return this.payments.finishChange(
          actor,
          await this.bookings.change(actor, id, 'extend', input, key),
        );
      case 'booking.repeat':
        return this.payments.finishCreate(
          actor,
          await this.bookings.repeat(actor, id, input, key),
        );
      case 'booking.invoice': {
        const file = await this.payments.invoicePdf(actor, id);
        return { name: file.name, base64: file.bytes.toString('base64') };
      }
      case 'profile.policy': {
        const { profile } = await this.bookings.identities.profile(
          actor,
          String(input.profile_id || ''),
        );
        const policy = await this.store
          .collection('profile_policies')
          .findOne(
            { profile_id: profile.profileId },
            { projection: { _id: 0 } },
          );
        return {
          prepay_required: false,
          preferred_invoice_issuer_id: 0,
          ...policy,
        };
      }
      case 'hours.get':
        return this.hours.read(actor, String(input.profile_id || ''));
      case 'support.list':
        return this.support.list(actor, input);
      case 'support.detail':
        return this.support.detail(actor, id);
      case 'support.create':
        return this.support.create(actor, input, key);
      case 'support.reply':
        return this.support.reply(actor, id, input, key);
      case 'support.read':
        return this.support.read(actor, id, input, key);
      case 'support.upload':
        return this.support.upload(actor, input, key);
      case 'support.download': {
        const file = await this.support.download(actor, id);
        return {
          name: file.name,
          mime: file.mime,
          base64: file.bytes.toString('base64'),
        };
      }
      default:
        fail('not_found', 'Операция не найдена.', 404);
    }
  }
}
