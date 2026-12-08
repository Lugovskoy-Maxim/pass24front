import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'node:crypto';
import { AuthService } from '../auth/auth.service';
import { LoginDto } from '../auth/dto/login.dto';
import { OperationsBookings } from '../operations/operations.bookings';
import { OperationsIdentity } from '../operations/operations.identity';
import { OperationsPayments } from '../operations/operations.payments';
import { OperationsExceptionFilter } from '../operations/operations.controller';
import {
  fail,
  integer,
  requirePermission,
} from '../operations/operations.rules';

const digest = (token: string) =>
  createHash('sha256').update(token).digest('hex');
const nonce = () => randomBytes(32).toString('hex');
const validCode = (code: unknown): code is string =>
  typeof code === 'string' && /^[a-f0-9]{64}$/.test(code);
const displayCode = (hash: string) =>
  String(parseInt(hash.slice(0, 8), 16) % 10000).padStart(4, '0');

@Controller('kiosk')
@UseFilters(OperationsExceptionFilter)
export class KioskController {
  constructor(
    private readonly bookings: OperationsBookings,
    private readonly identity: OperationsIdentity,
    private readonly payments: OperationsPayments,
    private readonly auth: AuthService,
    private readonly jwt: JwtService,
  ) {}

  private logins() {
    return this.bookings.store.collection('kiosk_logins');
  }

  private sessions() {
    return this.bookings.store.collection('kiosk_sessions');
  }

  private async ownershipMode() {
    const store = this.bookings.store as any;
    return typeof store.ownership === 'function'
      ? (await store.ownership())?.mode || 'mstyle'
      : 'pass';
  }

  private async createMstyleKioskSession(userId: string, roomId: number) {
    const kioskSessionId = nonce();
    const authentication = await this.identity.kioskAuthentication({ userId });
    await this.sessions().insertOne({
      sessionId: kioskSessionId,
      userId,
      roomId,
      authentication,
      expiresAt: new Date(Date.now() + 5 * 60_000),
    });
    return { kioskSessionId, authentication };
  }

  @Post('login/sms/request')
  @Header('Cache-Control', 'no-store')
  async requestSms(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: { phone?: unknown },
  ) {
    const device = await this.device(authorization);
    const now = new Date();
    const allowed = await this.devices().updateOne(
      {
        _id: device._id,
        revoked: false,
        $or: [
          { smsRequestedAt: { $exists: false } },
          { smsRequestedAt: { $lte: new Date(+now - 10_000) } },
        ],
      },
      { $set: { smsRequestedAt: now } },
    );
    if (!allowed.modifiedCount)
      fail('rate_limited', 'Повторите запрос через 10 секунд.', 429);
    return this.auth.requestKioskSms(body?.phone, authorization!);
  }

  @Post('login/sms/confirm')
  @Header('Cache-Control', 'no-store')
  async confirmSms(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: { phone?: unknown; code?: unknown; mobile?: boolean },
  ) {
    const device = await this.device(authorization);
    const args = [body?.phone, body?.code, authorization!] as const;
    const { user } =
      body?.mobile === true
        ? await this.auth.confirmKioskSms(...args, true)
        : await this.auth.confirmKioskSms(...args);
    return this.issueKioskLogin(user, device.roomId);
  }

  @Post('login/password')
  @Header('Cache-Control', 'no-store')
  async loginWithPassword(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: LoginDto,
  ) {
    const device = await this.device(authorization);
    const { user } = await this.auth.login(body);
    return this.issueKioskLogin(user, device.roomId);
  }

  private async issueKioskLogin(
    user: Awaited<ReturnType<AuthService['login']>>['user'],
    roomId: number,
  ) {
    const kioskSession =
      (await this.ownershipMode()) === 'mstyle'
        ? await this.createMstyleKioskSession(user.id, roomId)
        : null;
    const token = this.jwt.sign(
      {
        sub: user.id,
        email: user.email,
        kioskRoomId: roomId,
        ...(kioskSession && { kioskSessionId: kioskSession.kioskSessionId }),
      },
      { expiresIn: kioskSession ? '5m' : '15m' },
    );
    return { user, token };
  }

  @Post('login/start')
  @Header('Cache-Control', 'no-store')
  async startLogin(@Headers('authorization') authorization?: string) {
    const device = await this.device(authorization);
    const approvalCode = nonce();
    const claimCode = nonce();
    const approvalHash = digest(approvalCode);
    const expiresAt = new Date(Date.now() + 60_000);
    await this.logins().replaceOne(
      { _id: device._id },
      { approvalHash, claimHash: digest(claimCode), expiresAt },
      { upsert: true },
    );
    return { approvalCode, claimCode, displayCode: displayCode(approvalHash) };
  }

  private approvalQuery(code: unknown) {
    if (!validCode(code))
      fail('kiosk_login_expired', 'QR-код недействителен или истёк.', 404);
    return {
      approvalHash: digest(code),
      expiresAt: { $gt: new Date() },
      userId: { $exists: false },
    };
  }

  @Post('login/preview')
  @UseGuards(AuthGuard('jwt'))
  @Header('Cache-Control', 'no-store')
  async previewLogin(@Body() body: { code: string }) {
    const query = this.approvalQuery(body?.code);
    const login = await this.logins().findOne(query);
    const device =
      login &&
      (await this.devices().findOne({ _id: login._id, revoked: false }));
    const room =
      device &&
      (await this.bookings.catalog.get()).rooms.find(
        (item: any) =>
          item.id === device.roomId &&
          item.type === 'meeting' &&
          item.active !== false,
      );
    if (!room)
      fail('kiosk_login_expired', 'QR-код недействителен или истёк.', 404);
    return {
      roomTitle: room.title,
      displayCode: displayCode(query.approvalHash),
    };
  }

  @Post('login/approve')
  @UseGuards(AuthGuard('jwt'))
  @Header('Cache-Control', 'no-store')
  async approveLogin(@Req() req: any, @Body() body: { code: string }) {
    if (
      !req.user.permissions?.some((p: string) =>
        ['passes.view_own', 'requests.create'].includes(p),
      )
    )
      fail('forbidden', 'Бронирование недоступно.', 403);
    const ownership = { mode: await this.ownershipMode() };
    const kioskSessionId = nonce();
    const result = await this.logins().updateOne(
      this.approvalQuery(body?.code),
      { $set: { userId: req.user.userId, kioskSessionId } },
    );
    if (!result.matchedCount)
      fail('kiosk_login_expired', 'QR-код недействителен или истёк.', 404);
    if (ownership?.mode === 'mstyle') {
      try {
        const mstyleAuthentication = await this.identity.kioskAuthentication(
          req.user,
        );
        await this.logins().updateOne(
          {
            approvalHash: digest(body.code),
            kioskSessionId,
            userId: req.user.userId,
          },
          { $set: { mstyleAuthentication } },
        );
      } catch (error) {
        await this.logins().updateOne(
          { kioskSessionId, userId: req.user.userId },
          { $unset: { userId: '', kioskSessionId: '' } },
        );
        throw error;
      }
    }
    return { ok: true };
  }

  @Post('login/claim')
  @Header('Cache-Control', 'no-store')
  async claimLogin(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: { code: string },
  ) {
    const device = await this.device(authorization);
    if (!validCode(body?.code))
      fail(
        'kiosk_login_expired',
        'Запрос входа недействителен или истёк.',
        404,
      );
    const query = {
      _id: device._id,
      claimHash: digest(body.code),
      expiresAt: { $gt: new Date() },
    };
    const ownership = { mode: await this.ownershipMode() };
    const loginQuery: any = {
      ...query,
      userId: { $type: 'string' },
    };
    if (ownership?.mode === 'mstyle')
      loginQuery.mstyleAuthentication = { $exists: true };
    const login = await this.logins().findOneAndDelete(loginQuery);
    if (!login) {
      if (await this.logins().findOne(query)) return { state: 'pending' };
      fail(
        'kiosk_login_expired',
        'Запрос входа недействителен или истёк.',
        404,
      );
    }
    const { user } = await this.auth.me(login.userId);
    const kioskSessionId =
      typeof login.kioskSessionId === 'string'
        ? login.kioskSessionId
        : undefined;
    if (kioskSessionId && login.mstyleAuthentication) {
      await this.sessions().insertOne({
        sessionId: kioskSessionId,
        userId: login.userId,
        roomId: device.roomId,
        authentication: login.mstyleAuthentication,
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
    }
    const token = await this.jwt.signAsync(
      {
        sub: login.userId,
        email: user.email,
        kioskRoomId: device.roomId,
        ...(kioskSessionId && { kioskSessionId }),
      },
      { expiresIn: '5m' },
    );
    return { state: 'approved', session: { user, token } };
  }

  @Post('payment-status')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async paymentStatus(
    @Body() body: { bookingId: number; token: string; passId?: string },
  ) {
    if (typeof body?.passId === 'string' && /^[a-f0-9-]{36}$/.test(body.passId))
      return this.payments.meetingPassStatus(body.passId);
    if (typeof body?.token === 'string' && body.token.startsWith('mstyle:')) {
      return this.bookings.catalog.siteRequest('kiosk-payment-status', {
        operation_token: body.token.slice('mstyle:'.length),
      });
    }
    return this.payments.kioskStatus(
      integer(body?.bookingId, 'bookingId', 1),
      typeof body?.token === 'string' ? body.token : '',
    );
  }

  private devices() {
    return this.bookings.store.collection('kiosk_devices');
  }

  private async adminRooms(user: any) {
    const actor = await this.identity.nativeActor(user);
    requirePermission(actor, 'admin.panel');
    return (await this.bookings.adminCatalog(actor)).rooms.filter(
      (room: any) => room.active !== false && room.type === 'meeting',
    );
  }

  @Get('rooms')
  @UseGuards(AuthGuard('jwt'))
  @Header('Cache-Control', 'no-store')
  async rooms(@Req() req: any) {
    const rooms = await this.adminRooms(req.user);
    const onlinePayment =
      (await this.ownershipMode()) === 'mstyle'
        ? await this.bookings.catalog.siteRequest('kiosk-payment-setup')
        : await this.payments.kioskSetupStatus();
    return {
      rooms: rooms.map((room: any) => ({
        id: room.id,
        title: room.title,
      })),
      onlinePayment,
    };
  }

  @Post('device')
  @UseGuards(AuthGuard('jwt'))
  @Header('Cache-Control', 'no-store')
  async bind(@Req() req: any, @Body() body: any) {
    const roomId = integer(body.roomId, 'roomId', 1);
    const rooms = await this.adminRooms(req.user);
    const room = rooms.find((r: any) => r.id === roomId);
    if (!room) fail('room_not_found', 'Переговорная недоступна.', 404);
    const previousToken: unknown = body.previousToken;
    const previous =
      typeof previousToken === 'string'
        ? await this.devices().findOne({
            tokenHash: digest(previousToken),
            revoked: false,
          })
        : null;
    if (previous && !rooms.some((r: any) => r.id === previous.roomId))
      fail('forbidden', 'Нет доступа к предыдущей переговорной.', 403);
    const token = randomBytes(32).toString('hex');
    await this.devices().insertOne({
      tokenHash: digest(token),
      roomId,
      createdBy: String(req.user.userId),
      createdAt: new Date(),
      revoked: false,
    });
    if (previous)
      await this.devices().updateOne(
        { _id: previous._id },
        { $set: { revoked: true } },
      );
    return { token };
  }

  @Delete('device')
  @UseGuards(AuthGuard('jwt'))
  async revoke(@Req() req: any, @Body() body: any) {
    const rooms = await this.adminRooms(req.user);
    const token: unknown = body.token;
    const device =
      typeof token === 'string'
        ? await this.devices().findOne({
            tokenHash: digest(token),
            revoked: false,
          })
        : null;
    if (!device) return { ok: true };
    if (!rooms.some((room: any) => room.id === device.roomId))
      fail('forbidden', 'Нет доступа к этой переговорной.', 403);
    await this.devices().updateOne(
      { _id: device._id },
      { $set: { revoked: true } },
    );
    return { ok: true };
  }

  private async device(authorization?: string) {
    const token = authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const device = token
      ? await this.devices().findOne({
          tokenHash: digest(token),
          revoked: false,
        })
      : null;
    if (!device)
      fail(
        'device_unauthorized',
        'Планшет не привязан или доступ отозван.',
        401,
      );
    return device;
  }

  @Get('status')
  @Header('Cache-Control', 'no-store')
  async status(
    @Headers('authorization') authorization?: string,
    @Query('day') day?: string,
  ) {
    const device = await this.device(authorization);
    const now = new Date();
    const date = new Date(
      +now + (day === 'tomorrow' ? 86_400_000 : 0),
    ).toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
    if ((await this.ownershipMode()) === 'mstyle') {
      const catalog = await this.bookings.catalog.get();
      const room = catalog.rooms.find(
        (item: any) =>
          item.id === device.roomId &&
          item.type === 'meeting' &&
          item.active !== false,
      );
      if (!room) fail('room_not_found', 'Переговорная недоступна.', 404);
      const data = await this.bookings.catalog.siteRequest('kiosk-slots', {
        room_id: device.roomId,
        date,
      });
      return {
        room: { id: room.id, title: room.title },
        date,
        serverTime: data.server_time || new Date().toISOString(),
        slots: (data.slots || []).map((slot: any) => ({
          start_minute: slot.start_minute,
          end_minute: slot.end_minute,
          state: slot.state === 'free' ? 'free' : 'busy',
        })),
      };
    }
    const data = await this.bookings.availability(
      integer(device.roomId, 'roomId', 1),
      date,
      false,
      true,
    );
    if (data.room.active === false || data.room.type !== 'meeting')
      fail('room_not_found', 'Переговорная недоступна.', 404);
    // Deliberate allowlist: no requester, comments, prices, or busy_ranges.
    return {
      room: { id: data.room.id, title: data.room.title },
      date,
      serverTime: new Date().toISOString(),
      slots: data.slots.map((slot: any) => ({
        start_minute: slot.start_minute,
        end_minute: slot.end_minute,
        state: slot.state === 'free' ? 'free' : 'busy',
      })),
    };
  }
}
