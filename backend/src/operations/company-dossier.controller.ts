import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  Optional,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ObjectId } from 'mongodb';
import { AUTH_CONNECTION } from '../database/auth-database.constants';
import { User, UserDocument } from '../schemas';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequireAllPermissions } from '../auth/permissions.decorator';
import { OperationsStore } from './operations.store';
import { BUILTIN_EMPLOYEE_ROLE } from '../access/access.constants';
import { membershipIsEffective } from '../integrations/mstyle-v2/mstyle-v2.membership-policy';
import { MstyleIdentityService } from '../integrations/mstyle-v2/mstyle-v2.identities';

type Request = {
  user: {
    role: string;
    userId: string;
    permissions: string[];
    fullName: string;
  };
};
@Controller('admin/companies')
@UseGuards(AuthGuard('jwt'), PermissionsGuard)
@RequireAllPermissions('admin.panel', 'admin.users')
export class CompanyDossierController {
  constructor(
    private readonly store: OperationsStore,
    @InjectModel(User.name, AUTH_CONNECTION) private users: Model<UserDocument>,
    @Optional() private readonly identityService?: MstyleIdentityService,
  ) {}
  private async owner({ user }: Request, id: string) {
    if (user.role !== 'admin') throw new ForbiddenException();
    if (
      !ObjectId.isValid(id) ||
      !(await this.users.exists({
        _id: id,
        role: 'tenant',
        parentTenantId: null,
      }))
    )
      throw new NotFoundException();
    return id;
  }
  @Post(':id/owner')
  async transferOwner(
    @Req() req: Request,
    @Param('id') id: string,
    @Body('employeeId') employeeId: unknown,
  ) {
    await this.owner(req, id);
    if (typeof employeeId !== 'string' || !ObjectId.isValid(employeeId)) {
      throw new BadRequestException('Выберите сотрудника компании');
    }

    const client = this.store.connection.getClient();
    const authClient = this.users.db.getClient();
    const deployment = (options: typeof client.options) =>
      options.srvHost ?? options.hosts.map(String).sort().join(',');
    const topology = await client.db('admin').command({ hello: 1 });
    if (
      deployment(client.options) !== deployment(authClient.options) ||
      (!topology.setName && topology.msg !== 'isdbgrid')
    ) {
      throw new ServiceUnavailableException(
        'Для смены владельца базы приложения и пользователей должны работать в одном кластере MongoDB с поддержкой транзакций',
      );
    }

    const previousId = new ObjectId(id);
    const nextId = new ObjectId(employeeId);
    const employeeFilter = {
      _id: nextId,
      parentTenantId: previousId,
      isActive: true,
      isBlocked: { $ne: true },
      invitePending: { $ne: true },
      identityStatus: { $nin: ['invited', 'blocked', 'disabled', 'deleted'] },
    };
    const users = client
      .db(this.users.db.name)
      .collection<
        Omit<User, 'parentTenantId'> & { parentTenantId?: ObjectId | null }
      >('users');
    const offices = this.store.connection.db!.collection('offices');

    if (
      this.identityService &&
      (await this.store.canonical('identities').findOne({ userId: id })) &&
      !(await this.store
        .canonical('identities')
        .findOne({ userId: employeeId }))
    ) {
      const employee = await this.users.findOne(employeeFilter);
      if (!employee) {
        throw new BadRequestException(
          'Выберите действующего сотрудника этой компании',
        );
      }
      await this.identityService.ensureFromUser(employee);
    }

    await this.store.transaction(async (session) => {
      const options = { session };
      const currentFilter = {
        _id: previousId,
        role: 'tenant',
        parentTenantId: null,
      };
      const current = await users.findOne(currentFilter, options);
      if (!current) throw new ConflictException('Владелец уже изменился');
      const employee = await users.findOne(employeeFilter, options);
      if (!employee) {
        throw new BadRequestException(
          'Выберите действующего сотрудника этой компании',
        );
      }

      const identities = this.store.canonical('identities');
      const memberships = this.store.canonical('memberships');
      const oldIdentity = await identities.findOne({ userId: id }, options);
      const newIdentity = await identities.findOne(
        { userId: employeeId },
        options,
      );
      const previousMembership =
        oldIdentity &&
        (await memberships.findOne(
          { subject: oldIdentity.subject, role: 'owner', status: 'active' },
          options,
        ));
      if (previousMembership) {
        const incoming =
          newIdentity &&
          (await memberships.findOne(
            {
              subject: newIdentity.subject,
              profileId: previousMembership.profileId,
              role: 'employee',
            },
            options,
          ));
        if (
          !incoming ||
          !membershipIsEffective(incoming) ||
          (await memberships.findOne(
            {
              subject: incoming.subject,
              profileId: { $ne: incoming.profileId },
              role: 'owner',
              status: 'active',
            },
            options,
          ))
        ) {
          throw new ConflictException(
            'У сотрудника нет действующего членства в профиле компании или уже есть другой профиль владельца',
          );
        }
        await memberships.updateOne(
          { _id: previousMembership._id },
          { $set: { role: 'employee' }, $inc: { revision: 1 } },
          options,
        );
        await memberships.updateOne(
          { _id: incoming._id },
          { $set: { role: 'owner' }, $inc: { revision: 1 } },
          options,
        );
        await this.store
          .canonical('profiles')
          .updateOne(
            { profileId: incoming.profileId },
            { $inc: { revision: 1, membershipSetRevision: 1 } },
            options,
          );
      }
      await identities.updateMany(
        { userId: { $in: [id, employeeId] } },
        { $inc: { contextRevision: 1 } },
        options,
      );

      const updatedAt = new Date();
      const companyFields = {
        company: current.company ?? '',
        companyShortName: current.companyShortName ?? '',
        companyLogo: current.companyLogo ?? '',
        profileType: current.profileType ?? 'company',
        legalForm: current.legalForm ?? null,
        employeeLimit: current.employeeLimit ?? null,
        properties: current.properties ?? [],
        office: current.office ?? '',
        floor: current.floor ?? '',
      };
      await users.updateOne(
        employeeFilter,
        {
          $set: { ...companyFields, role: 'tenant', updatedAt },
          $unset: { parentTenantId: '' },
        },
        options,
      );
      await users.updateMany(
        { parentTenantId: previousId },
        {
          $set: { parentTenantId: nextId, updatedAt },
        },
        options,
      );
      await users.updateOne(
        currentFilter,
        {
          $set: {
            role: BUILTIN_EMPLOYEE_ROLE,
            parentTenantId: nextId,
            updatedAt,
          },
        },
        options,
      );

      await offices.updateMany(
        { tenantId: previousId },
        { $set: { tenantId: nextId, updatedAt } },
        options,
      );
      await offices.updateMany(
        { tenantIds: previousId },
        {
          $set: { 'tenantIds.$[owner]': nextId, updatedAt },
        },
        { session, arrayFilters: [{ owner: previousId }] },
      );
      for (const name of ['company_notes', 'access_reviews']) {
        await this.store
          .collection(name)
          .updateMany(
            { ownerId: id },
            { $set: { ownerId: employeeId } },
            options,
          );
      }
      await this.store
        .collection('access_reviews')
        .deleteOne({ _id: employeeId, ownerId: employeeId }, options);
      await this.store.connection.db!.collection('audit_logs').insertOne(
        {
          action: 'company.owner.transfer',
          entityType: 'user',
          entityId: nextId,
          userId: new ObjectId(req.user.userId),
          userName: req.user.fullName,
          createdAt: updatedAt,
          details: { before: { ownerId: id }, after: { ownerId: employeeId } },
        },
        options,
      );
    });
    return { ownerId: employeeId };
  }
  @Get('access/due')
  @Header('Cache-Control', 'no-store')
  async due(@Req() req: Request) {
    if (req.user.role !== 'admin') throw new ForbiddenException();
    const end = new Date(Date.now() + 7 * 86400000 + 10800000)
      .toISOString()
      .slice(0, 10);
    const deadlines = await this.store
      .collection('access_reviews')
      .find({ date: { $lte: end } })
      .sort({ date: 1 })
      .toArray();
    if (!deadlines.length) return [];
    const employees = await this.users
      .find({ _id: { $in: deadlines.map((d) => d._id) }, isActive: true })
      .select('fullName parentTenantId')
      .lean();
    const byId = new Map(employees.map((e) => [String(e._id), e]));
    return deadlines.flatMap((row) => {
      const employee = byId.get(String(row._id));
      return employee && String(employee.parentTenantId) === row.ownerId
        ? [
            {
              ownerId: row.ownerId,
              id: row._id,
              date: row.date,
              name: employee.fullName,
            },
          ]
        : [];
    });
  }
  @Post(':id/access/:employee')
  async deadline(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('employee') employee: string,
    @Body('date') date: unknown,
  ) {
    await this.owner(req, id);
    if (
      !ObjectId.isValid(employee) ||
      !(await this.users.exists({
        _id: employee,
        parentTenantId: new Types.ObjectId(id),
      }))
    )
      throw new NotFoundException();
    const records = this.store.collection('access_reviews');
    if (date === '') {
      await records.deleteOne({ _id: employee, ownerId: id });
      return { ok: true };
    }
    if (
      typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw new BadRequestException('Укажите дату');
    await records.updateOne(
      { _id: employee },
      {
        $set: {
          ownerId: id,
          date,
          updatedBy: req.user.userId,
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    );
    return { ok: true };
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async dossier(@Req() req: Request, @Param('id') id: string) {
    await this.owner(req, id);
    const ids = [
      id,
      ...(
        await this.users
          .find({ parentTenantId: new Types.ObjectId(id) })
          .select('_id')
          .lean()
      ).map((r) => String(r._id)),
    ];
    const subjects = await this.store
      .canonical('identities')
      .distinct('subject', { userId: { $in: ids } });
    const can = (permission: string) =>
      req.user.permissions.includes(permission);
    const [passes, tickets, bookings, notes] = await Promise.all([
      can('passes.view_all')
        ? this.store.connection
            .db!.collection('passes')
            .find(
              { createdBy: { $in: ids.map((i) => new ObjectId(i)) } },
              {
                projection: {
                  passNumber: 1,
                  visitDate: 1,
                  status: 1,
                  checkedInAt: 1,
                  checkedOutAt: 1,
                },
              },
            )
            .sort({ createdAt: -1 })
            .limit(15)
            .toArray()
        : null,
      can('support.manage')
        ? this.store
            .collection('tickets')
            .find(
              { owner_subject: { $in: subjects } },
              {
                projection: {
                  id: 1,
                  subject: 1,
                  status: 1,
                  created_at: 1,
                  'service_order.name': 1,
                },
              },
            )
            .sort({ created_at: -1 })
            .limit(15)
            .toArray()
        : null,
      can('bookings.manage')
        ? this.store
            .collection('bookings')
            .find(
              { owner_subject: { $in: subjects } },
              {
                projection: {
                  id: 1,
                  number: 1,
                  date: 1,
                  'room.title': 1,
                  status: 1,
                },
              },
            )
            .sort({ created_at: -1 })
            .limit(15)
            .toArray()
        : null,
      this.store
        .collection('company_notes')
        .find(
          { ownerId: id },
          { projection: { text: 1, author: 1, createdAt: 1 } },
        )
        .sort({ createdAt: -1 })
        .limit(30)
        .toArray(),
    ]);
    const deadlines = await this.store
      .collection('access_reviews')
      .find({ ownerId: id })
      .toArray();
    return {
      passes,
      tickets,
      bookings,
      notes,
      deadlines: Object.fromEntries(
        deadlines.map((d) => [String(d._id), d.date]),
      ),
    };
  }
  @Post(':id/notes')
  async note(
    @Req() req: Request,
    @Param('id') id: string,
    @Body('text') text: unknown,
  ) {
    await this.owner(req, id);
    if (typeof text !== 'string' || !text.trim() || text.length > 1500)
      throw new BadRequestException('Введите текст до 1500 символов');
    await this.store.collection('company_notes').insertOne({
      ownerId: id,
      text: text.trim(),
      author: req.user.fullName,
      authorId: req.user.userId,
      createdAt: new Date(),
    });
    return { ok: true };
  }
}
