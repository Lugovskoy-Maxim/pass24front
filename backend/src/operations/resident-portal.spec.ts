import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Connection, createConnection } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { AccessConfigService } from '../access/access-config.service';
import { JwtStrategy } from '../auth/jwt.strategy';
import { ObjectId } from 'mongodb';
import { User, UserSchema } from '../schemas';
import { CompanyDossierController } from './company-dossier.controller';
import { OperationsStore } from './operations.store';
import { ResidentPortalController } from './resident-portal.controller';
import {
  QualityRatingController,
  QualityAdminController,
} from '../integrations/bitrix24/quality.controller';

describe('resident portal', () => {
  let db: Connection,
    server: MongoMemoryReplSet,
    store: OperationsStore,
    portal: ResidentPortalController;
  const owner = new ObjectId(),
    property = new ObjectId(),
    ctx = {
      user: {
        userId: String(owner),
        role: 'tenant',
        permissions: ['passes.view_own'],
        isActive: true,
        propertyIds: [],
      },
    };
  beforeAll(async () => {
    server = await MongoMemoryReplSet.create({
      binary: { version: '7.0.24' },
      replSet: { count: 1 },
    });
    db = await createConnection(server.getUri()).asPromise();
    store = new OperationsStore(db);
    portal = new ResidentPortalController(store);
  }, 60000);
  afterAll(async () => {
    await db?.close();
    await server?.stop();
  });
  it('allows one historical review for a completed personal pass only', async () => {
    await db.collection('passes').insertMany([
      {
        passNumber: 'A',
        createdBy: owner,
        status: 'completed',
        createdAt: new Date('2024-01-01'),
      },
      { passNumber: 'B', createdBy: owner, status: 'expired' },
      { passNumber: 'C', createdBy: new ObjectId(), status: 'completed' },
    ]);
    expect((await portal.pending(ctx, 'pass')).items.map((i) => i.id)).toEqual([
      'A',
    ]);
    await expect(portal.rate(ctx, 'pass', 'C', 3, 'Долго')).rejects.toThrow();
    await expect(portal.rate(ctx, 'pass', 'A', 6, '')).rejects.toThrow();
    const results = await Promise.allSettled(
      [1, 2].map(() => portal.rate(ctx, 'pass', 'A', 5, '$отлично')),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await portal.pending(ctx, 'pass')).items).toHaveLength(0);
    const row = await store
      .collection('quality_tickets')
      .findOne({ _id: 'pass:A' });
    expect(row?.requests[0].answer.comment).toBe('$отлично');
    const monday = new Date(Date.now() + 10800000);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const report = await new QualityAdminController(store).list(
      monday.toISOString().slice(0, 10),
      undefined,
      'false',
      '1',
      '25',
      'true',
      'pass:A',
    );
    expect(report.tickets).toHaveLength(1);
    const passes = await new QualityAdminController(store).list(
      undefined,
      undefined,
      'false',
      '1',
      '25',
      'false',
      '',
      'pass',
    );
    expect(passes.tickets[0]._id).toBe('pass:A');
    expect(report.report).toMatchObject({ answered: 1, average: 5 });
    expect(report.tickets[0].ratingAvailable).toBe(false);
  });
  it('uses an existing CRM request and excludes answered, cancelled and foreign orders', async () => {
    await store.canonical('identities').insertOne({
      userId: String(owner),
      subject: 'person',
      identityStatus: 'active',
    });
    await store.collection('tickets').insertMany(
      [1, 2, 3, 4, 5].map((id) => ({
        id,
        subject: 'Заказ',
        owner_subject: id === 4 ? 'other' : 'person',
        status: id === 3 ? 'cancelled' : 'completed',
        ...(id <= 2 && { bitrix: { deal_id: id } }),
      })),
    );
    await store.collection('quality_tickets').insertMany([
      {
        _id: '1',
        passTicketId: '1',
        requests: [{ token: 'old' }, { token: 'latest' }],
      },
      { _id: '2', passTicketId: '2', requests: [{ answer: { score: 4 } }] },
    ]);
    expect(
      (await portal.pending(ctx, 'service')).items.map((i) => i.id).sort(),
    ).toEqual(['1', '5']);
    await portal.rate(ctx, 'service', '1', 4, 'хорошо');
    await expect(portal.rate(ctx, 'service', '5', 3, '  ')).rejects.toThrow(
      'Расскажите, что не понравилось',
    );
    await portal.rate(ctx, 'service', '5', 3, 'Заявку закрыли поздно');
    await store
      .collection('tickets')
      .updateOne({ id: 5 }, { $set: { 'bitrix.deal_id': 505 } });
    await expect(portal.rate(ctx, 'service', '5', 5, '')).rejects.toThrow();
    await expect(
      new QualityRatingController(store).answer('old', 1, ''),
    ).rejects.toThrow('Расскажите, что не понравилось');
    await new QualityRatingController(store).answer('old', 1, 'Долго');
    const row = await store.collection('quality_tickets').findOne({ _id: '1' });
    expect(row?.requests).toHaveLength(2);
    expect(row?.requests[0].answer).toBeUndefined();
    expect(row?.requests[1].answer.score).toBe(4);
    expect((await portal.pending(ctx, 'service')).items).toHaveLength(0);
  });
  it('rates selected passes once and skips passes outside the account', async () => {
    await db.collection('passes').insertMany([
      { passNumber: 'batch-1', createdBy: owner, status: 'completed' },
      { passNumber: 'batch-2', createdBy: owner, status: 'completed' },
      {
        passNumber: 'batch-other',
        createdBy: new ObjectId(),
        status: 'completed',
      },
    ]);
    const ids = ['batch-1', 'batch-2', 'batch-1', 'batch-other'];
    await expect(portal.ratePasses(ctx, ids, 3, '  ')).rejects.toThrow(
      'Расскажите, что не понравилось',
    );
    await expect(
      portal.ratePasses(ctx, ids, 3, 'Долго ждали'),
    ).resolves.toEqual({
      saved: ['batch-1', 'batch-2'],
      skipped: ['batch-other'],
    });
    const tickets = await store
      .collection('quality_tickets')
      .find({
        portalOrder: { $in: ['pass:batch-1', 'pass:batch-2'] },
      })
      .toArray();
    expect(tickets.map((ticket) => ticket.requests[0].answer.comment)).toEqual([
      'Долго ждали',
      'Долго ждали',
    ]);
    await expect(portal.ratePasses(ctx, ['batch-1'], 5, '')).resolves.toEqual({
      saved: [],
      skipped: ['batch-1'],
    });
  });
  it('keeps company notes, deadlines and private activity within administrator permissions', async () => {
    const users = db.model(User.name, UserSchema);
    const person = new ObjectId(),
      company = new ObjectId();
    await users.collection.insertMany([
      { _id: company, role: 'tenant' },
      {
        _id: person,
        parentTenantId: company,
        isActive: true,
        fullName: 'Мария',
      },
    ]);
    const dossier = new CompanyDossierController(store, users);
    const admin = {
      user: {
        role: 'admin',
        permissions: ['admin.users'],
        userId: String(owner),
        fullName: 'Администратор',
      },
    };
    const id = String(company),
      employee = String(person);
    await expect(
      dossier.dossier({ user: { ...admin.user, role: 'tenant' } }, id),
    ).rejects.toThrow();
    await expect(
      dossier.deadline(admin, id, String(owner), '2026-01-01'),
    ).rejects.toThrow();
    await dossier.note(admin, id, 'Тест');
    await dossier.deadline(
      admin,
      id,
      employee,
      new Date().toISOString().slice(0, 10),
    );
    expect(await dossier.due(admin)).toHaveLength(1);
    const result = await dossier.dossier(admin, id);
    expect(result.notes[0].text).toBe('Тест');
    expect(result.tickets).toBeNull();
    expect(result.passes).toBeNull();
    expect(result.bookings).toBeNull();
    await dossier.deadline(admin, id, employee, '');
    expect(await dossier.due(admin)).toHaveLength(0);
  });
  it('limits announcements to the assigned building and publication period', async () => {
    await db.collection('properties').insertOne({ _id: property, name: 'А' });
    const admin = { user: { ...ctx.user, role: 'admin' } };
    const body = {
      propertyId: String(property),
      kind: 'repair',
      title: 'Ремонт',
      text: 'Холл',
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 360000).toISOString(),
    };
    await expect(portal.publish(ctx, body)).rejects.toThrow();
    await portal.publish(admin, body);
    expect((await portal.manage(admin)).centers).toEqual([
      { id: String(property), name: 'А' },
    ]);
    expect((await portal.manage(ctx)).centers).toHaveLength(0);
    await portal.publish(admin, {
      ...body,
      startsAt: new Date(Date.now() + 180000).toISOString(),
    });
    expect(await portal.notices(ctx)).toHaveLength(0);
    await db
      .collection('offices')
      .insertOne({ tenantIds: [owner], isActive: true, property });
    const list = await portal.notices(ctx);
    expect(list).toHaveLength(1);
    await portal.withdraw(admin, String(list[0]._id));
    expect(await portal.notices(ctx)).toHaveLength(0);
  });

  it('transfers offices and updates JWT permissions without changing account identities', async () => {
    const auth = await createConnection(
      server.getUri('transfer_auth'),
    ).asPromise();
    try {
      const users = auth.model(User.name, UserSchema);
      const old = await users.create({ role: 'tenant', company: 'Компания' });
      const incoming = await users.create({
        role: 'tenant_employee',
        parentTenantId: old._id,
      });
      const coworker = await users.create({
        role: 'tenant_employee',
        parentTenantId: old._id,
      });
      const outsider = await users.create({
        role: 'tenant_employee',
        parentTenantId: new ObjectId(),
      });
      const office = await db.collection('offices').insertOne({
        tenantId: old._id,
        tenantIds: [old._id, outsider._id],
      });
      const dossier = new CompanyDossierController(store, users);
      const actor = {
        user: { ...ctx.user, role: 'admin', fullName: 'Администратор' },
      };
      const previous = String(old._id);
      const next = String(incoming._id);
      await store.canonical('identities').insertMany([
        { userId: previous, subject: 'old', contextRevision: 1 },
        { userId: next, subject: 'new', contextRevision: 1 },
      ]);
      await store.canonical('memberships').insertMany([
        {
          subject: 'old',
          profileId: 'company',
          role: 'owner',
          status: 'active',
          revision: 1,
        },
        {
          subject: 'new',
          profileId: 'company',
          role: 'employee',
          status: 'active',
          revision: 1,
        },
      ]);
      await store.canonical('profiles').insertOne({
        profileId: 'company',
        revision: 1,
        membershipSetRevision: 1,
      });
      await expect(
        dossier.transferOwner(actor, previous, String(outsider._id)),
      ).rejects.toThrow();
      expect((await users.findById(old._id))?.role).toBe('tenant');
      await expect(
        dossier.transferOwner(actor, previous, next),
      ).resolves.toEqual({ ownerId: next });
      expect(
        (await users.findById(coworker._id))?.parentTenantId?.toString(),
      ).toBe(next);
      expect(
        await db.collection('offices').findOne({ _id: office.insertedId }),
      ).toMatchObject({
        tenantId: incoming._id,
        tenantIds: [incoming._id, outsider._id],
      });
      expect(
        await store.canonical('memberships').findOne({ subject: 'new' }),
      ).toMatchObject({ role: 'owner', revision: 2 });
      expect(
        await store.canonical('memberships').findOne({ subject: 'old' }),
      ).toMatchObject({ role: 'employee', revision: 2 });
      const strategy = new JwtStrategy(new ConfigService(), users, {
        getPermissionsForRole: async (role: string) =>
          role === 'tenant' ? ['tenant.owner'] : [],
      } as AccessConfigService);
      const request = {} as Request;
      expect(
        await strategy.validate(request, {
          sub: next,
          role: 'tenant_employee',
        }),
      ).toMatchObject({
        role: 'tenant',
        permissions: ['tenant.owner'],
        parentTenantId: undefined,
      });
      expect(
        await strategy.validate(request, { sub: previous, role: 'tenant' }),
      ).toMatchObject({
        role: 'tenant_employee',
        permissions: [],
        parentTenantId: next,
      });
      await expect(
        dossier.transferOwner(actor, previous, next),
      ).rejects.toThrow();
    } finally {
      await auth.close();
    }
  });
});
