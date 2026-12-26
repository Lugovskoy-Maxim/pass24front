import { MongoMemoryServer } from 'mongodb-memory-server';
import { createConnection, Connection } from 'mongoose';
import { OperationsStore } from '../../operations/operations.store';
import { UserSchema } from '../../schemas';
import { QualityAdminController } from './quality.controller';
import { qualityDirectory } from './quality-tenants';
import { QualitySyncService } from './quality-sync.service';

describe('Quality recipient', () => {
  const match = qualityDirectory(
    [
      { id: 'a', number: '103', building: 'Добрынинский', tenantIds: ['1'] },
      { id: 'b', number: '103', building: 'Добрынинский-2', tenantIds: ['2'] },
      {
        id: 'c',
        number: '208',
        building: 'Измайловский',
        tenantIds: ['1', '2'],
      },
      { id: 'd', number: '301', building: 'Измайловский', tenantIds: ['3'] },
    ],
    [
      { id: '1', name: 'ООО «М-Стиль»', companyId: 8 },
      { id: '2', name: 'Студия Дизайн' },
    ],
  );
  it.each([
    ['Д-2/103-48 м². Ремонт', '', '2'],
    ['Д/103-23,5м · замок', '', '1'],
    ['Добрынинский-2, офис №103', '', '2'],
    ['Офис 103', 'ооо "М стиль"', '1'],
    ['оф. 103 · Студия дизайн', '', '2'],
    ['И/208', 'Студия Дизайн', '2'],
    ['103 — Студия дизайн', '', '2'],
  ])('matches %s by building and company', (title, company, id) => {
    expect(match({ title, company }).tenant?.id).toBe(id);
  });
  it('respects manual office and linked Bitrix company', () => {
    expect(
      match({ title: 'офис 103', manual: 'Добрынинский-2 · 103' }).tenant?.id,
    ).toBe('2');
    expect(
      match({ title: 'офис 208', companyId: 8, company: 'Новое название' })
        .tenant?.id,
    ).toBe('1');
  });
  it('does not send on collisions, inactive owners or conflicting signals', () => {
    expect(match({ title: 'офис 103' }).reason).toBe('ambiguous');
    expect(match({ title: 'И/208' }).reason).toBe('ambiguous');
    expect(match({ title: 'офис 301' }).reason).toBe('unavailable');
    expect(match({ title: 'Д/103', company: 'Студия Дизайн' }).reason).toBe(
      'conflict',
    );
    expect(match({ title: 'Д-2/103', companyId: 8 }).tenant).toBeUndefined();
  });
});

describe('Automatic rating invitation', () => {
  let mongo: MongoMemoryServer;
  let db: Connection;
  let store: OperationsStore;
  let service: QualitySyncService;
  const mail = jest.fn(),
    sms = jest.fn();
  const deals: any[] = [];
  let company: Record<string, unknown>;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
    db = await createConnection(mongo.getUri()).asPromise();
    store = new OperationsStore(db);
    const users = db.model('User', UserSchema);
    const user = await users.create({
      role: 'tenant',
      company: 'ООО «Пример»',
      email: 'tenant@example.org',
      phone: '8 (999) 123-45-67',
      isActive: true,
    });
    await db
      .db!.collection('offices')
      .insertOne({ tenantId: user._id, number: '315' });
    const client = {
      funnel: async () => ({
        id: 9,
        stages: [{ id: 'WON', name: 'Сделка успешна' }],
      }),
      originator: () => 'PASS',
      author: async () => '',
      call: async (method: string, query: any) => {
        if (method === 'crm.deal.list')
          return { result: deals.filter((d) => +d.ID > query.filter['>ID']) };
        if (method === 'crm.company.get') {
          expect(query.id).toBe(34);
          return { result: company };
        }
        if (method === 'crm.contact.get')
          return { result: { PHONE: [{ VALUE: '+7 999 123 45 68' }] } };
        throw Error('unexpected CRM request');
      },
    };
    service = new QualitySyncService(
      store,
      client as any,
      {
        get: (key: string) =>
          key === 'PUBLIC_APP_URL' ? 'https://pass.example.org' : undefined,
      } as any,
      { isConfigured: () => true, sendServiceRequestEmail: mail } as any,
      { ratingTextEnabled: async () => true, sendRatingText: sms } as any,
      users as any,
    );
  }, 60000);
  afterAll(async () => {
    await db?.close();
    await mongo?.stop();
  });
  beforeEach(async () => {
    await store.collection('quality_tickets').deleteMany({});
    await store.collection('quality_sync').deleteMany({});
    await store.collection('quality_sync').insertOne({
      _id: 'deals',
      scannedAt: new Date(Date.now() - 10000),
      categoryId: 9,
      officeFormat: 5,
    });
    deals.splice(0, deals.length, {
      ID: '91',
      TITLE: 'Офис 315 · уборка',
      DATE_CREATE: new Date().toISOString(),
      STAGE_ID: 'WON',
      CLOSED: 'Y',
      MOVED_TIME: new Date().toISOString(),
    });
    company = {
      TITLE: 'Другая компания',
      EMAIL: [{ VALUE: 'invalid' }, { VALUE: 'billing@example.org' }],
      PHONE: [{ VALUE: '8(999)1234569' }],
    };
    mail.mockReset();
    sms.mockReset();
  });
  const ticket = () =>
    store.collection('quality_tickets').findOne({ _id: '91' });
  it('emails the matched PASS owner once without a CRM contact', async () => {
    await service.sync();
    await service.sync();
    expect(mail).toHaveBeenCalledTimes(1);
    expect(sms).not.toHaveBeenCalled();
    expect(mail).toHaveBeenCalledWith(
      'tenant@example.org',
      expect.any(String),
      expect.stringContaining('/q/'),
    );
    expect(await ticket()).toMatchObject({
      tenantName: 'ООО «Пример»',
      requests: [{ deliveryStatus: 'sent', deliveryChannel: 'email' }],
    });
  });
  it('prefills the live PASS address without CRM and refuses a stale tenant', async () => {
    await service.sync();
    const crm = { enabled: () => true, dealEmail: jest.fn() };
    const controller = new QualityAdminController(
      store,
      crm as any,
      undefined,
      undefined,
      db.model('User') as any,
    );
    await expect(controller.emailRecipient('91')).resolves.toEqual({
      source: 'pass',
      email: 'tenant@example.org',
    });
    await store
      .collection('quality_tickets')
      .updateOne({ _id: '91' }, { $set: { tenantId: 'old' } });
    await expect(controller.emailRecipient('91')).rejects.toMatchObject({
      status: 409,
    });
    expect(crm.dealEmail).not.toHaveBeenCalled();
  });
  it('reuses the chat invitation for delivery and skips answered requests', async () => {
    await store.collection('quality_tickets').insertOne({
      _id: '91',
      requests: [
        { autoChat: true, chat: true, token: 'in-chat', createdAt: new Date() },
      ],
    });
    await service.sync();
    await service.sync();
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail).toHaveBeenCalledWith(
      'tenant@example.org',
      expect.any(String),
      expect.stringContaining('/q/in-chat'),
    );
    expect((await ticket())?.requests).toHaveLength(1);
    await store.collection('quality_tickets').updateOne(
      { _id: '91' },
      {
        $set: {
          requests: [
            {
              autoChat: true,
              chat: true,
              token: 'answered',
              answer: { score: 5 },
            },
          ],
        },
      },
    );
    await service.sync();
    expect(mail).toHaveBeenCalledTimes(1);
  });
  it('sends one company email on an observed closure even when MOVED_TIME is missing', async () => {
    Object.assign(deals[0], {
      TITLE: 'Вынос коробок',
      COMPANY_ID: '34',
      CONTACT_ID: '7',
      STAGE_ID: 'NEW',
      DATE_CREATE: '2025-01-01',
      MOVED_TIME: undefined,
    });
    await service.sync();
    expect(mail).not.toHaveBeenCalled();
    deals[0].STAGE_ID = 'WON';
    await service.sync();
    await service.sync();
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail).toHaveBeenCalledWith(
      'billing@example.org',
      expect.any(String),
      expect.stringContaining('/q/'),
    );
    expect(sms).not.toHaveBeenCalled();
    expect((await ticket())?.requests[0].recipientSource).toBe(
      'bitrix_company',
    );
  });
  it('uses only the linked company phone when no tenant or company email exists', async () => {
    delete company.EMAIL;
    Object.assign(deals[0], {
      TITLE: 'Д/120-106м Вынос коробок',
      COMPANY_ID: '34',
      CONTACT_ID: '7',
    });
    await service.sync();
    expect(mail).not.toHaveBeenCalled();
    expect(sms).toHaveBeenCalledWith(
      '79991234569',
      expect.stringContaining('/q/'),
    );
  });
  it('uses the company phone after a failed company email', async () => {
    mail.mockRejectedValueOnce(Error('SMTP'));
    Object.assign(deals[0], {
      TITLE: 'Замена лампы',
      COMPANY_ID: '34',
      CONTACT_ID: '7',
    });
    await service.sync();
    expect(sms).toHaveBeenCalledWith(
      '79991234569',
      expect.stringContaining((await ticket())?.requests[0].token),
    );
  });
  it('keeps the tenant ahead of the company card', async () => {
    company.TITLE = 'Пример';
    Object.assign(deals[0], { COMPANY_ID: '34', CONTACT_ID: '7' });
    await service.sync();
    expect(mail).toHaveBeenCalledWith(
      'tenant@example.org',
      expect.any(String),
      expect.any(String),
    );
  });
  it('blocks a conflicting office and company', async () => {
    Object.assign(deals[0], { COMPANY_ID: '34' });
    await service.sync();
    expect(mail).not.toHaveBeenCalled();
    expect(sms).not.toHaveBeenCalled();
    expect((await ticket())?.deliverySkipped).toBe('match');
  });
  it('does not re-send old closed tickets after a stage timestamp edit', async () => {
    deals[0].MOVED_TIME = '2020-01-01T10:00:00Z';
    await service.sync();
    deals[0].MOVED_TIME = new Date().toISOString();
    await service.sync();
    expect(mail).not.toHaveBeenCalled();
    expect(sms).not.toHaveBeenCalled();
  });
  it('uses the same invitation for SMS after email failure', async () => {
    mail.mockRejectedValueOnce(Error('SMTP'));
    await service.sync();
    await service.sync();
    const row = await ticket();
    expect(row?.requests).toHaveLength(1);
    expect(row?.requests[0]).toMatchObject({
      deliveryStatus: 'sent',
      deliveryChannel: 'sms',
      emailFailed: true,
    });
    expect(sms).toHaveBeenCalledTimes(1);
    expect(sms).toHaveBeenCalledWith(
      '79991234567',
      expect.stringContaining(row?.requests[0].token),
    );
    expect(mail.mock.calls[0][2]).toContain(row?.requests[0].token);
  });
  it('sends an SMS when the CRM contact has no email', async () => {
    Object.assign(deals[0], { TITLE: 'Починить дверь', CONTACT_ID: '7' });
    await service.sync();
    expect(sms).toHaveBeenCalledWith(
      '79991234568',
      expect.stringContaining('/q/'),
    );
    expect(mail).not.toHaveBeenCalled();
  });
  it('uses the PASS phone when mail is disabled', async () => {
    const available = jest
      .spyOn((service as any).mail, 'isConfigured')
      .mockReturnValue(false);
    try {
      await service.sync();
      expect(mail).not.toHaveBeenCalled();
      expect(sms).toHaveBeenCalledWith(
        '79991234567',
        expect.stringContaining('/q/'),
      );
    } finally {
      available.mockRestore();
    }
  });
  it('records failure without duplicating requests', async () => {
    mail.mockRejectedValueOnce(Error('SMTP'));
    sms.mockRejectedValueOnce(Error('SMS'));
    await service.sync();
    await service.sync();
    expect((await ticket())?.requests).toMatchObject([
      { deliveryStatus: 'failed' },
    ]);
    expect(mail).toHaveBeenCalledTimes(1);
    expect(sms).toHaveBeenCalledTimes(1);
  });
  it('skips first import, historical records and excluded tickets', async () => {
    await store.collection('quality_sync').deleteMany({});
    await service.sync();
    deals[0].MOVED_TIME = '2020-01-01T10:00:00Z';
    await service.sync();
    await store
      .collection('quality_tickets')
      .updateOne({ _id: '91' }, { $set: { excluded: true } });
    deals[0].MOVED_TIME = new Date().toISOString();
    await service.sync();
    expect(mail).not.toHaveBeenCalled();
    expect(sms).not.toHaveBeenCalled();
  });
});
