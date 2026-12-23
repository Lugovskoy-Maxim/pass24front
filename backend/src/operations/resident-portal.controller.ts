import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ObjectId } from 'mongodb';
import { randomBytes } from 'node:crypto';
import { OperationsStore } from './operations.store';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequireAllPermissions } from '../auth/permissions.decorator';

type Account = {
  userId: string;
  parentTenantId?: string;
  role: string;
  propertyIds: string[];
  permissions: string[];
  isActive: boolean;
  fullName?: string;
};
type Context = { user: Account };
const kinds = ['repair', 'outage', 'important'];
function field(input: unknown, max: number) {
  if (typeof input !== 'string' || !input.trim() || input.length > max)
    throw new BadRequestException('Проверьте заполнение полей');
  return input.trim();
}
function reviewAnswer(score: unknown, comment: unknown = '') {
  if (
    typeof score !== 'number' ||
    !Number.isInteger(score) ||
    score < 1 ||
    score > 5 ||
    typeof comment !== 'string' ||
    comment.length > 500
  )
    throw new BadRequestException(
      'Укажите оценку от 1 до 5 и комментарий до 500 символов',
    );
  if (score < 4 && !comment.trim()) {
    throw new BadRequestException('Расскажите, что не понравилось');
  }
  return { score, comment: comment.trim(), receivedAt: new Date() };
}

@Controller('portal')
@UseGuards(AuthGuard('jwt'))
export class ResidentPortalController {
  constructor(private readonly store: OperationsStore) {}
  private get db() {
    return this.store.connection.db!;
  }
  private async scope(user: Account) {
    if (!user.isActive) throw new ForbiddenException();
    if (user.role === 'admin') return {};
    const owner = new ObjectId(user.parentTenantId || user.userId);
    const assigned = await this.db.collection('offices').distinct('property', {
      isActive: true,
      $or: [{ tenantId: owner }, { tenantIds: owner }],
    });
    return {
      propertyId: { $in: [...user.propertyIds, ...assigned.map(String)] },
    };
  }
  @Get('announcements')
  @Header('Cache-Control', 'no-store')
  async notices(@Req() { user }: Context) {
    const now = new Date();
    return this.store
      .collection('announcements')
      .find(
        {
          ...(await this.scope(user)),
          startsAt: { $lte: now },
          endsAt: { $gt: now },
          withdrawnAt: { $exists: false },
        },
        { projection: { createdBy: 0 } },
      )
      .sort({ startsAt: -1 })
      .toArray();
  }
  @Get('announcements/manage')
  @UseGuards(PermissionsGuard)
  @RequireAllPermissions('admin.panel', 'admin.settings')
  async manage(@Req() { user }: Context) {
    const centers = await this.db
      .collection('properties')
      .find(
        user.role === 'admin'
          ? {}
          : {
              _id: {
                $in: user.propertyIds
                  .filter((id) => ObjectId.isValid(id))
                  .map((id) => new ObjectId(id)),
              },
            },
        { projection: { name: 1 } },
      )
      .sort({ name: 1 })
      .toArray();
    const items = await this.store
      .collection('announcements')
      .find(
        user.role === 'admin' ? {} : { propertyId: { $in: user.propertyIds } },
      )
      .sort({ createdAt: -1 })
      .limit(500)
      .toArray();
    return {
      items,
      centers: centers.map((row) => ({ id: String(row._id), name: row.name })),
    };
  }
  @Post('announcements')
  @UseGuards(PermissionsGuard)
  @RequireAllPermissions('admin.panel', 'admin.settings')
  async publish(
    @Req() { user }: Context,
    @Body() body: Record<string, unknown>,
  ) {
    const propertyId = field(body.propertyId, 24);
    if (
      !/^[a-f0-9]{24}$/.test(propertyId) ||
      (user.role !== 'admin' && !user.propertyIds.includes(propertyId))
    )
      throw new ForbiddenException();
    const property = await this.db
      .collection('properties')
      .findOne({ _id: new ObjectId(propertyId) });
    if (!property) throw new NotFoundException();
    const kind = field(body.kind, 20),
      startsAt = new Date(field(body.startsAt, 40)),
      endsAt = new Date(field(body.endsAt, 40));
    if (!kinds.includes(kind) || !(endsAt > startsAt && endsAt > new Date()))
      throw new BadRequestException('Проверьте тип и период публикации');
    await this.store.collection('announcements').insertOne({
      title: field(body.title, 120),
      text: field(body.text, 3000),
      kind,
      propertyId,
      propertyName: property.name,
      startsAt,
      endsAt,
      createdAt: new Date(),
      createdBy: user.userId,
    });
    return { ok: true };
  }
  @Post('announcements/:id/withdraw')
  @UseGuards(PermissionsGuard)
  @RequireAllPermissions('admin.panel', 'admin.settings')
  async withdraw(@Req() { user }: Context, @Param('id') id: string) {
    if (!ObjectId.isValid(id)) throw new NotFoundException();
    const result = await this.store.collection('announcements').updateOne(
      {
        _id: new ObjectId(id),
        ...(user.role === 'admin'
          ? {}
          : { propertyId: { $in: user.propertyIds } }),
        withdrawnAt: { $exists: false },
      },
      { $set: { withdrawnAt: new Date(), withdrawnBy: user.userId } },
    );
    if (!result.matchedCount) throw new NotFoundException();
    return { ok: true };
  }

  private async candidates(user: Account, kind: string, id?: string, skip = 0) {
    if (!user.isActive || !['pass', 'service'].includes(kind))
      throw new ForbiddenException();
    const pass = kind === 'pass';
    if (pass && !user.permissions.includes('passes.view_own')) return [];
    if (
      !pass &&
      !user.permissions.some((p) =>
        ['requests.view_own', 'requests.create', 'passes.view_own'].includes(p),
      )
    )
      return [];
    const identity = pass
      ? null
      : await this.store
          .canonical('identities')
          .findOne({ userId: user.userId, identityStatus: 'active' });
    if (!pass && !identity?.subject) return [];
    const source = pass
      ? this.db.collection('passes')
      : this.store.collection('tickets');
    const match = pass
      ? { createdBy: new ObjectId(user.userId), ...(id && { passNumber: id }) }
      : { owner_subject: identity!.subject, ...(id && { id: Number(id) }) };
    const key = pass
      ? { $concat: ['pass:', '$passNumber'] }
      : {
          $cond: [
            { $gt: ['$bitrix.deal_id', 0] },
            { $toString: '$bitrix.deal_id' },
            { $concat: ['service:', { $toString: '$id' }] },
          ],
        };
    return source
      .aggregate([
        { $match: { ...match, status: 'completed' } },
        { $sort: { [pass ? 'createdAt' : 'created_at']: -1, _id: -1 } },
        // A deal can be linked after a local review. Check both record keys.
        {
          $set: {
            qualityKey: key,
            reviewKeys: pass
              ? [key]
              : [key, { $concat: ['service:', { $toString: '$id' }] }],
          },
        },
        {
          $lookup: {
            from: this.store.collection('quality_tickets').collectionName,
            localField: 'reviewKeys',
            foreignField: '_id',
            as: 'quality',
          },
        },
        {
          $match: {
            ...(!pass && {
              $expr: {
                $in: [
                  {
                    $ifNull: [
                      { $arrayElemAt: ['$quality.passTicketId', 0] },
                      '',
                    ],
                  },
                  ['', { $toString: '$id' }],
                ],
              },
            }),
            'quality.requests.answer': { $exists: false },
            'quality.excluded': { $ne: true },
          },
        },
        { $skip: skip },
        { $limit: id ? 1 : 21 },
        {
          $project: {
            _id: 0,
            id: pass ? '$passNumber' : { $toString: '$id' },
            title: pass ? { $concat: ['Пропуск ', '$passNumber'] } : '$subject',
            visitor: pass ? '$visitorName' : '$$REMOVE',
            office: pass ? '$office' : '$office_id',
            center: '$businessCenterName',
            date: pass ? '$visitDate' : '$created_at',
            created: pass ? '$createdAt' : '$created_at',
            closed: pass ? '$checkedOutAt' : '$updated_at',
            qualityKey: 1,
          },
        },
      ])
      .toArray();
  }
  @Get('reviews')
  @Header('Cache-Control', 'no-store')
  async pending(
    @Req() { user }: Context,
    @Query('kind') kind: string,
    @Query('page') page = '1',
  ) {
    if (!/^[1-9]\d{0,5}$/.test(page)) throw new BadRequestException();
    const rows = await this.candidates(
      user,
      kind,
      undefined,
      (Number(page) - 1) * 20,
    );
    const visible = rows.slice(0, 20);
    return {
      items: visible.map(({ id, title, date, visitor, office }) => ({
        id,
        title,
        date,
        ...(kind === 'pass' && {
          detail: [visitor, office].filter(Boolean).join(' · '),
        }),
      })),
      more: rows.length > 20,
    };
  }
  @Post('reviews/pass/batch')
  async ratePasses(
    @Req() context: Context,
    @Body('ids') ids: unknown,
    @Body('score') score: unknown,
    @Body('comment') comment: unknown,
  ) {
    reviewAnswer(score, comment);
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > 20 ||
      ids.some((id) => typeof id !== 'string' || !id.trim() || id.length > 128)
    ) {
      throw new BadRequestException('Выберите от 1 до 20 пропусков');
    }
    const saved: string[] = [];
    const skipped: string[] = [];
    for (const id of new Set<string>(ids)) {
      try {
        await this.rate(context, 'pass', id, score, comment);
        saved.push(id);
      } catch (error) {
        if (
          !(
            error instanceof NotFoundException ||
            error instanceof ConflictException
          )
        ) {
          throw error;
        }
        skipped.push(id);
      }
    }
    return { saved, skipped };
  }
  @Post('reviews/:kind/:id')
  async rate(
    @Req() { user }: Context,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body('score') score: unknown,
    @Body('comment') comment: unknown,
  ) {
    const answer = reviewAnswer(score, comment);
    if (kind === 'service' && !/^[1-9]\d*$/.test(id))
      throw new NotFoundException();
    const [item] = await this.candidates(user, kind, id);
    if (!item) throw new NotFoundException('Заказ недоступен или уже оценён');
    const collection = this.store.collection('quality_tickets');
    let office = item.office;
    let center = item.center;
    if (
      kind === 'service' &&
      typeof office === 'string' &&
      ObjectId.isValid(office)
    ) {
      const room = await this.db
        .collection('offices')
        .findOne({ _id: new ObjectId(office) });
      office = room?.number || '';
      if (room?.property) {
        const bc = await this.db
          .collection('properties')
          .findOne({ _id: room.property }, { projection: { name: 1 } });
        center = bc?.name;
      }
    }
    const now = new Date();
    const timestamp = (value: unknown) => {
      const raw = String(value);
      const d = new Date(
        /^\d{4}-\d\d-\d\d /.test(raw) ? raw.replace(' ', 'T') + '+03:00' : raw,
      );
      return Number.isFinite(d.getTime()) ? d : now;
    };
    const key = item.qualityKey;
    const query = {
      _id: key,
      excluded: { $ne: true },
      'requests.answer': { $exists: false },
      ...(kind === 'service'
        ? { $or: [{ passTicketId: id }, { passTicketId: { $in: [null, ''] } }] }
        : {}),
    };
    const entry = {
      token: randomBytes(24).toString('base64url'),
      createdAt: now,
      answer,
      channel: 'portal',
    };
    try {
      const result = await collection.updateOne(
        query,
        [
          {
            $set: {
              title: { $ifNull: ['$title', { $literal: item.title }] },
              createdAt: { $ifNull: ['$createdAt', timestamp(item.created)] },
              closedAt: { $ifNull: ['$closedAt', timestamp(item.closed)] },
              source: {
                $ifNull: ['$source', kind === 'pass' ? 'Пропуск' : 'Сервис'],
              },
              creatorName: {
                $ifNull: ['$creatorName', { $literal: user.fullName || '' }],
              },
              autoOfficeId: {
                $ifNull: [
                  '$autoOfficeId',
                  {
                    $literal: [
                      String(center || '').replace(/^БЦ\s+/i, ''),
                      office,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  },
                ],
              },
              ...(kind === 'service' && { passTicketId: id }),
              portalRated: true,
              portalKind: kind,
              portalOrder: { $literal: kind + ':' + id },
              requests: {
                $cond: [
                  { $gt: [{ $size: { $ifNull: ['$requests', []] } }, 0] },
                  '$requests',
                  { $literal: [entry] },
                ],
              },
            },
          },
          {
            $set: {
              requests: {
                $concatArrays: [
                  {
                    $slice: [
                      '$requests',
                      { $subtract: [{ $size: '$requests' }, 1] },
                    ],
                  },
                  [
                    {
                      $mergeObjects: [
                        { $arrayElemAt: ['$requests', -1] },
                        { $literal: { answer } },
                      ],
                    },
                  ],
                ],
              },
            },
          },
        ],
        { upsert: true },
      );
      return { ok: !!(result.modifiedCount || result.upsertedCount) };
    } catch (e) {
      if ((e as { code?: number }).code === 11000)
        throw new ConflictException('Оценка уже получена');
      throw e;
    }
  }
}
