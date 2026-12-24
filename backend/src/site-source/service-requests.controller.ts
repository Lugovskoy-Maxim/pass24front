import {
  Body,
  Controller,
  Get,
  Headers,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { randomBytes, randomUUID } from 'crypto';
import type { Response } from 'express';
import { AuthService } from '../auth/auth.service';
import { OperationsIdentity } from '../operations/operations.identity';
import { OperationsSupport } from '../operations/operations.support';
import { OperationsExceptionFilter } from '../operations/operations.controller';
import {
  fail,
  integer,
  OperationsActor,
  requirePermission,
  parseMoscow,
} from '../operations/operations.rules';
import {
  CreateServiceRequestDto,
  TicketMessageDto,
  UpdateServiceRequestStatusDto,
} from './site-source.dto';

/** Compatibility shape for the existing Pass client; all writes use Mongo services. */
@Controller('service-requests')
@UseGuards(AuthGuard('jwt'))
@UseFilters(OperationsExceptionFilter)
export class ServiceRequestsController {
  constructor(
    private readonly identity: OperationsIdentity,
    private readonly support: OperationsSupport,
    private readonly auth: AuthService,
  ) {}
  private async actor(user: any): Promise<OperationsActor> {
    if (
      user.permissions?.includes('support.manage') &&
      user.permissions?.includes('admin.panel')
    )
      return this.identity.nativeActor(user);
    if (
      !user.permissions?.some((p: string) =>
        ['requests.view_own', 'requests.create', 'passes.view_own'].includes(p),
      )
    )
      fail('forbidden', 'Нет доступа.', 403);
    return this.identity.residentActor(user);
  }
  private ticket(row: any) {
    return {
      id: String(row.id),
      status: row.status,
      title: row.subject,
      topic: row.topic_key,
      created: row.created_at,
      created_at: row.created_at,
      requester: row.requester_name,
      requester_name: row.requester_name,
      office: row.office || null,
      office_id: row.office_id || null,
      office_ids: row.office_ids || [],
      office_label: row.office_label || null,
      office_category: row.office_category || null,
      service_order: row.service_order || null,
      raw: { ...row },
    };
  }
  @Get()
  async list(
    @Req() req: any,
    @Query('overview') overview?: string,
    @Query('page') page?: string,
  ) {
    const summary = overview === '1';
    const result = await this.support.list(await this.actor(req.user), {
      per_page: summary ? 25 : 100,
      ...(summary && { page, sort: 'created' }),
    });
    const ratings = new Map<number, number>();
    if (summary && result.items.length) {
      const links = await this.support.store
        .collection('tickets')
        .find(
          { id: { $in: result.items.map((row) => row.id) } },
          { projection: { id: 1, 'bitrix.deal_id': 1 } },
        )
        .toArray();
      const pairs = links.map((row) => ({
        _id: {
          $in: [
            'service:' + row.id,
            ...(row.bitrix?.deal_id ? [String(row.bitrix.deal_id)] : []),
          ],
        },
        passTicketId: String(row.id),
      }));
      if (pairs.length) {
        const quality = await this.support.store
          .collection('quality_tickets')
          .find(
            { $or: pairs },
            { projection: { passTicketId: 1, requests: 1, portalRated: 1 } },
          )
          .toArray();
        for (const row of quality) {
          const answered = (row.requests ?? []).filter(
            (entry) =>
              (entry.chat === true || row.portalRated === true) &&
              typeof entry.answer?.score === 'number',
          );
          const score = answered.at(-1)?.answer?.score;
          if (typeof score === 'number')
            ratings.set(Number(row.passTicketId), score);
        }
      }
    }
    return {
      stub: false,
      fields: [],
      items: result.items.map((row) => ({
        ...this.ticket(row),
        ...(summary && { rating: ratings.get(Number(row.id)) ?? null }),
      })),
      total: result.total,
      topics: result.topics,
    };
  }
  @Get('attachments/:id')
  @Header('Cache-Control', 'no-store')
  async download(
    @Req() req: any,
    @Param('id') id: string,
    @Res() response: Response,
  ) {
    const file = await this.support.download(
      await this.actor(req.user),
      integer(id, 'id', 1),
    );
    response
      .set({
        'Content-Type': file.mime,
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      })
      .send(file.bytes);
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(@Param('id') id: string, @Req() req: any) {
    const actor = await this.actor(req.user);
    const result = await this.support.detail(actor, integer(id, 'id', 1));
    const linked = await this.support.store
      .collection('tickets')
      .findOne(
        { id: Number(result.ticket.id) },
        { projection: { 'bitrix.deal_id': 1 } },
      );
    let quality = linked
      ? await this.support.store.collection('quality_tickets').findOne(
          {
            passTicketId: String(result.ticket.id),
            _id: {
              $in: [
                'service:' + result.ticket.id,
                ...(linked.bitrix?.deal_id
                  ? [String(linked.bitrix.deal_id)]
                  : []),
              ],
            },
          },
          { projection: { requests: 1, portalRated: 1 } },
        )
      : null;
    if (
      actor.kind === 'resident' &&
      result.ticket.status === 'completed' &&
      linked
    ) {
      const tickets = this.support.store.collection('quality_tickets');
      const qualityId =
        quality?._id ??
        (linked.bitrix?.deal_id
          ? String(linked.bitrix.deal_id)
          : 'service:' + id);
      await tickets.updateOne(
        { _id: qualityId },
        {
          $setOnInsert: {
            title: result.ticket.subject,
            createdAt: new Date(parseMoscow(result.ticket.created_at)),
            passTicketId: id,
            portalKind: 'service',
            stageName: 'Можно закрывать',
            requests: [],
          },
        },
        { upsert: true },
      );
      quality = await tickets.findOne({ _id: qualityId });
      if (
        quality &&
        !quality.portalRated &&
        !quality.requests?.some((r) => r.answer)
      ) {
        const latest = quality.requests?.at(-1);
        if (latest) {
          await tickets.updateOne(
            {
              _id: qualityId,
              requests: { $elemMatch: { token: latest.token } },
            },
            {
              $set: {
                'requests.$.chat': true,
                'requests.$.chatAt': latest.chatAt || new Date(),
              },
            },
          );
        } else {
          const now = new Date();
          await tickets.updateOne(
            {
              _id: qualityId,
              portalRated: { $ne: true },
              'requests.0': { $exists: false },
            },
            {
              $set: {
                requests: [
                  {
                    token: randomBytes(16).toString('base64url'),
                    createdAt: now,
                    chat: true,
                    chatAt: now,
                  },
                ],
              },
            },
          );
        }
        quality = await tickets.findOne({ _id: qualityId });
      }
    }
    return {
      stub: false,
      ticket: this.ticket(result.ticket),
      ratingRequests: (quality?.requests ?? [])
        .filter((request) =>
          quality?.portalRated
            ? !!request.answer
            : request.chat === true || !!request.answer,
        )
        .map(({ token, createdAt, chatAt, answer }) => ({
          token: quality?.portalRated ? 'portal-' + id : token,
          createdAt: quality?.portalRated
            ? answer.receivedAt
            : (chatAt ?? createdAt),
          ...(answer
            ? { answer: { score: answer.score, comment: answer.comment } }
            : {}),
        })),
      messages: result.messages.map((row) => ({
        ...row,
        body: row.message_text,
        text: row.message_text,
      })),
    };
  }
  @Post()
  async create(
    @Req() req: any,
    @Body() dto: CreateServiceRequestDto,
    @Headers('idempotency-key') key: string,
  ) {
    const actor = await this.actor(req.user);
    if (
      actor.kind !== 'resident' ||
      !req.user.permissions?.some((p: string) =>
        ['requests.create', 'passes.view_own'].includes(p),
      )
    )
      fail('forbidden', 'Создание обращений недоступно.', 403);
    const offices = await this.auth.getUserOffices(
      req.user.userId,
      req.user.parentTenantId,
    );
    if (!offices.length)
      fail('office_required', 'Нет закреплённого офиса.', 403);
    const officeId =
      dto.officeId || (offices.length === 1 ? offices[0].id : '');
    if (!officeId) fail('validation_error', 'Выберите офис для заявки.', 400);
    if (!offices.some((office) => office.id === officeId))
      fail('forbidden', 'Офис недоступен.', 403);
    const result = await this.support.create(
      actor,
      {
        topic_key: dto.topic,
        subject: dto.subject,
        message_text: dto.body,
        office_id: officeId,
        service_id: dto.serviceId,
        quantity: dto.quantity,
      },
      key || randomUUID(),
    );
    return {
      stored: true,
      message: 'Обращение создано',
      ticket: this.ticket(result.ticket),
    };
  }
  @Post(':id/messages')
  async reply(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: TicketMessageDto,
    @Headers('idempotency-key') key: string,
  ) {
    const result = await this.support.reply(
      await this.actor(req.user),
      integer(id, 'id', 1),
      { message_text: dto.body },
      key || randomUUID(),
    );
    return {
      stored: true,
      message: 'Ответ отправлен',
      ticket: this.ticket(result.ticket),
    };
  }
  @Patch(':id/status')
  async status(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: UpdateServiceRequestStatusDto,
    @Headers('idempotency-key') key: string,
  ) {
    const actor = await this.actor(req.user);
    requirePermission(actor, 'support.manage');
    const detail = await this.support.detail(actor, integer(id, 'id', 1));
    const status =
      (
        {
          resolved: 'completed',
          closed: 'completed',
          open: 'in_progress',
        } as Record<string, string>
      )[dto.status] || dto.status;
    const result = await this.support.status(
      actor,
      integer(id, 'id', 1),
      { status, revision: detail.ticket.revision },
      key || randomUUID(),
    );
    return {
      stored: true,
      message: 'Статус изменён',
      ticket: this.ticket(result.ticket),
    };
  }
}
