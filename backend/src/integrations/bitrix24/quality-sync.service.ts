import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { AUTH_CONNECTION } from '../../database/auth-database.constants';
import { User, type UserDocument } from '../../schemas';
import { loadQualityDirectory, type QualityMatch } from './quality-tenants';
import { ConfigService } from '@nestjs/config';
import { isEmail } from 'class-validator';
import { randomBytes } from 'node:crypto';
import { MailService } from '../../mail/mail.service';
import { parseMoscow } from '../../operations/operations.rules';
import { OperationsStore } from '../../operations/operations.store';
import { SmsService } from '../../sms/sms.service';
import { Bitrix24Client, Bitrix24Error } from './bitrix24.client';

type CrmContact = {
  TITLE?: string;
  EMAIL?: { VALUE?: string }[];
  PHONE?: { VALUE?: string }[];
};

const isRatingStage = (name?: string) =>
  /^\s*(Можно закрывать|Сделка успешна)\s*$/i.test(name ?? '');

interface QualityDeal {
  ID: string;
  TITLE: string;
  DATE_CREATE: string;
  MOVED_TIME?: string;
  CLOSED?: string;
  STAGE_ID: string;
  CREATED_BY_ID: string;
  ASSIGNED_BY_ID?: string;
  COMPANY_ID: string;
  CONTACT_ID?: string;
  SOURCE_ID: string;
  ORIGINATOR_ID: string;
  ORIGIN_ID: string;
}

@Injectable()
export class QualitySyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QualitySyncService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    private readonly store: OperationsStore,
    private readonly client: Bitrix24Client,
    private readonly config?: ConfigService,
    private readonly mail?: MailService,
    private readonly sms?: SmsService,
    @Optional()
    @InjectModel(User.name, AUTH_CONNECTION)
    private readonly users?: Model<UserDocument>,
  ) {}

  async onModuleInit() {
    await this.store
      .collection('quality_tickets')
      .createIndexes([
        { key: { createdAt: -1, _id: -1 } },
        { key: { 'requests.createdAt': 1 } },
        { key: { 'requests.answer.receivedAt': 1 } },
      ]);
    await this.store
      .collection('quality_tickets')
      .createIndex({ 'requests.token': 1 }, { unique: true, sparse: true });
    if (!this.client.enabled()) return;
    this.timer = setInterval(() => void this.sync(), 60000);
    this.timer.unref();
    void this.sync();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async sync() {
    if (this.running) return;
    this.running = true;
    try {
      const startedAt = new Date();
      const state = this.store.collection('quality_sync');
      const checkpoint = await state.findOne({ _id: 'deals' });
      const funnel = await this.client.funnel();
      const stages = new Map(funnel.stages.map(({ id, name }) => [id, name]));
      const tickets = this.store.collection('quality_tickets');
      const resolveTenant = await loadQualityDirectory(this.store, this.users);
      const field = this.config
        ?.get<string>('BITRIX_QUALITY_EMAIL_FIELD')
        ?.trim();
      const emailField =
        field && /^UF_CRM_[A-Z0-9_]+$/i.test(field) ? field : undefined;
      const companies = new Map<number, CrmContact>();
      // Keep the first scan boundary even when CRM reports a change late.
      const sameFunnel =
        checkpoint?.categoryId === funnel.id &&
        checkpoint.scannedAt instanceof Date;
      const automaticSince = sameFunnel
        ? (checkpoint.automaticSince ?? checkpoint.scannedAt)
        : startedAt;
      let afterId = 0;
      while (true) {
        const { result } = await this.client.call<QualityDeal[]>(
          'crm.deal.list',
          {
            order: { ID: 'ASC' },
            start: -1,
            filter: {
              CATEGORY_ID: funnel.id,
              '>ID': afterId,
              ...(checkpoint?.officeFormat === 5 &&
              checkpoint.categoryId === funnel.id &&
              checkpoint.scannedAt
                ? {
                    '>=DATE_MODIFY': new Date(
                      checkpoint.scannedAt.getTime() - 60000,
                    ).toISOString(),
                  }
                : {}),
            },
            select: [
              'ID',
              'TITLE',
              'DATE_CREATE',
              'MOVED_TIME',
              'CLOSED',
              'STAGE_ID',
              'CREATED_BY_ID',
              'ASSIGNED_BY_ID',
              'COMPANY_ID',
              'CONTACT_ID',
              ...(emailField ? [emailField] : []),
              'SOURCE_ID',
              'ORIGINATOR_ID',
              'ORIGIN_ID',
            ],
          },
        );
        if (!Array.isArray(result)) throw new Error('Invalid deal list');
        if (!result.length) break;
        for (const deal of result) {
          const dealId = Number(deal.ID);
          const createdAt = new Date(deal.DATE_CREATE);
          const movedAt = new Date(deal.MOVED_TIME ?? '');
          const closedAt =
            deal.CLOSED === 'Y' && Number.isFinite(movedAt.getTime())
              ? movedAt
              : null;
          if (
            !Number.isSafeInteger(dealId) ||
            dealId <= afterId ||
            !Number.isFinite(createdAt.getTime())
          ) {
            throw new Error('Invalid deal record');
          }
          const passTicketId =
            deal.ORIGINATOR_ID === this.client.originator()
              ? String(deal.ORIGIN_ID || '')
              : '';
          const passTicket = passTicketId
            ? await this.store.collection('tickets').findOne(
                { id: Number(passTicketId), 'bitrix.deal_id': dealId },
                {
                  projection: {
                    requester_name: 1,
                    created_at: 1,
                    office_id: 1,
                    owner_subject: 1,
                  },
                },
              )
            : null;
          // A ticket can be rated locally before Bitrix assigns its deal.
          const localReview =
            passTicket &&
            (await tickets.findOne(
              { _id: 'service:' + passTicketId, portalRated: true },
              { projection: { _id: 1 } },
            ));
          // The Pass CRM worker writes the resolved tenant company to the deal.
          const companyId =
            /^[1-9]\d*$/.test(deal.COMPANY_ID) &&
            Number.isSafeInteger(Number(deal.COMPANY_ID))
              ? Number(deal.COMPANY_ID)
              : null;
          if (companyId && !companies.has(companyId)) {
            try {
              const { result } = await this.client.call<CrmContact>(
                'crm.company.get',
                { id: companyId },
              );
              companies.set(companyId, result ?? {});
            } catch (error) {
              if (
                !(error instanceof Bitrix24Error) ||
                ![
                  'not_found',
                  'error_not_found',
                  'access_denied',
                  'http_403',
                  'http_404',
                ].includes(error.code.toLowerCase())
              )
                throw error;
              companies.set(companyId, {});
            }
          }
          const companyCard = companyId ? companies.get(companyId) : undefined;
          const company = String(companyCard?.TITLE ?? '').trim();
          const input = {
            title: deal.TITLE,
            company,
            companyId,
            officeId: passTicket?.office_id,
            subject: passTicket?.owner_subject,
          };
          const auto = resolveTenant(input);
          const id = localReview ? localReview._id : String(dealId);
          const existing = await tickets.findOne(
            { _id: id },
            {
              projection: {
                officeId: 1,
                stageId: 1,
                stageName: 1,
                ratingStageSeen: 1,
                deliveryPending: 1,
              },
            },
          );
          const stageName = stages.get(deal.STAGE_ID) ?? deal.STAGE_ID;
          const ready = isRatingStage(stageName);
          const previouslyReady =
            existing?.ratingStageSeen ??
            (existing?.stageId
              ? isRatingStage(
                  stages.get(existing.stageId) ?? existing.stageName,
                )
              : undefined);
          const eventTime = Number.isFinite(movedAt.getTime())
            ? movedAt
            : createdAt;
          const recent =
            eventTime.getTime() >= automaticSince.getTime() - 1000 &&
            eventTime <= startedAt;
          const deliver =
            !localReview &&
            sameFunnel &&
            ready &&
            (previouslyReady === false ||
              (previouslyReady === undefined && recent) ||
              existing?.deliveryPending === true);
          const manual = existing?.officeId;
          const match = manual ? resolveTenant({ ...input, manual }) : auto;
          const creatorId = String(deal.CREATED_BY_ID || '');
          const creatorName =
            passTicket?.requester_name ||
            (creatorId ? await this.client.author(creatorId) : '');
          await tickets.updateOne(
            { _id: id },
            {
              $set: {
                title: deal.TITLE,
                createdAt:
                  passTicket?.created_at &&
                  Number.isFinite(parseMoscow(passTicket.created_at))
                    ? new Date(parseMoscow(passTicket.created_at))
                    : createdAt,
                closedAt,
                stageId: deal.STAGE_ID,
                stageName,
                ratingStageSeen: ready,
                deliveryPending: !!deliver,
                source: passTicketId ? 'Pass' : deal.SOURCE_ID || 'Битрикс24',
                creatorId,
                creatorName,
                assigneeName: deal.ASSIGNED_BY_ID
                  ? await this.client.author(String(deal.ASSIGNED_BY_ID))
                  : undefined,
                companyId,
                autoOfficeId: auto.office,
                tenantName: match.tenant?.name || '',
                tenantId: match.tenant?.id || null,
                tenantMatch: match.reason,
                companyName: company || '',
                passTicketId,
              },
            },
            { upsert: true },
          );
          if (deliver) {
            await this.sendRating(
              String(dealId),
              deal,
              match,
              manual,
              companyCard,
              emailField,
            );
            await tickets.updateOne(
              { _id: id, stageId: deal.STAGE_ID },
              { $unset: { deliveryPending: '' } },
            );
          }
          afterId = dealId;
        }
      }
      await state.updateOne(
        { _id: 'deals' },
        {
          $set: { categoryId: funnel.id, officeFormat: 5, automaticSince },
          $max: { scannedAt: startedAt, completedAt: new Date() },
        },
        { upsert: true },
      );
    } catch (error) {
      const code = error instanceof Bitrix24Error ? error.code : 'sync_failed';
      this.logger.warn(
        `Не удалось синхронизировать заявки для контроля качества (${code})`,
      );
    } finally {
      this.running = false;
    }
  }

  private async sendRating(
    id: string,
    deal: QualityDeal,
    match: QualityMatch,
    manual: string | undefined,
    company?: CrmContact,
    formField?: string,
  ) {
    const tickets = this.store.collection<{
      _id: string;
      requests: {
        token: string;
        createdAt: Date;
        autoChat?: boolean;
        deliveryChannel: string;
        deliveryStatus: string;
        recipientSource: string;
        emailFailed?: boolean;
        answer?: unknown;
      }[];
    }>('quality_tickets');
    const eligible = {
      _id: id,
      excluded: { $ne: true },
      portalRated: { $ne: true },
      $or: [
        { 'requests.0': { $exists: false } },
        {
          'requests.0.autoChat': true,
          'requests.0.deliveryStatus': { $exists: false },
          'requests.0.answer': { $exists: false },
          'requests.1': { $exists: false },
        },
      ],
      officeId: manual || { $in: ['', null] },
      stageId: deal.STAGE_ID,
      tenantId: match.tenant?.id || null,
    };
    const skip = async (reason: string) => {
      await tickets.updateOne(eligible, { $set: { deliverySkipped: reason } });
    };
    if (
      !match.tenant &&
      match.reason !== 'none' &&
      !(match.reason === 'unavailable' && company)
    )
      return skip('match');
    const origin =
      this.config?.get<string>('PUBLIC_APP_URL')?.trim() ||
      this.mail?.getPublicAppOrigin?.();
    let url: URL;
    try {
      url = new URL(origin || '');
    } catch {
      return skip('url');
    }
    if (!['http:', 'https:'].includes(url.protocol)) return skip('url');
    const candidate = await tickets.findOne(eligible, {
      projection: { requests: 1 },
    });
    if (!candidate) return;

    const validEmail = (value: unknown) =>
      typeof value === 'string' &&
      value.trim().length <= 254 &&
      isEmail(value.trim())
        ? value.trim()
        : '';
    const validPhone = (value: unknown) => {
      if (typeof value !== 'string' || !/^\+?[\d ()-]+$/.test(value.trim()))
        return '';
      const digits = value.replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7');
      return /^7\d{10}$/.test(digits) ? digits : '';
    };
    let email = validEmail(match.tenant?.email);
    let phone = validPhone(match.tenant?.phone);
    let recipientSource = match.tenant ? 'pass' : 'bitrix';
    // Never mix an email from one recipient with the phone of another.
    if (!match.tenant && company) {
      recipientSource = 'bitrix_company';
      email =
        company.EMAIL?.map((v) => validEmail(v.VALUE)).find(Boolean) || '';
      phone =
        company.PHONE?.map((v) => validPhone(v.VALUE)).find(Boolean) || '';
    }
    if (!match.tenant && !email && !phone && match.reason === 'none') {
      recipientSource = 'bitrix';
      const field = formField
        ? (deal as unknown as Record<string, unknown>)[formField]
        : undefined;
      email =
        (Array.isArray(field) ? field : [field])
          .map(validEmail)
          .find(Boolean) || '';
      const contactId = Number(deal.CONTACT_ID);
      if (Number.isSafeInteger(contactId) && contactId > 0) {
        try {
          const { result } = await this.client.call<CrmContact>(
            'crm.contact.get',
            { id: contactId },
          );
          email ||=
            result?.EMAIL?.map((v) => validEmail(v.VALUE)).find(Boolean) || '';
          phone =
            result?.PHONE?.map((v) => validPhone(v.VALUE)).find(Boolean) || '';
        } catch (error) {
          if (
            !email &&
            (!(error instanceof Bitrix24Error) ||
              !/^(not_found|error_not_found|access_denied|http_403|http_404)$/i.test(
                error.code,
              ))
          )
            throw error;
        }
      }
    }
    if (!email && !phone) return skip('contact');
    const mail = email && this.mail?.isConfigured() ? this.mail : null;
    const sms = phone ? this.sms : undefined;
    if (!mail && !(await sms?.ratingTextEnabled()))
      return skip(phone ? 'sms' : 'channel');
    const chatToken = candidate.requests?.[0]?.token;
    const token = chatToken || randomBytes(16).toString('base64url');
    const link = new URL('/q/' + token, url).href;
    let channel = mail ? 'email' : 'sms';
    const claimed = await tickets.updateOne(
      {
        ...eligible,
        ...(chatToken
          ? { 'requests.0.token': chatToken }
          : { 'requests.0': { $exists: false } }),
      },
      {
        $unset: { deliverySkipped: '' },
        ...(chatToken
          ? {
              $set: {
                'requests.0.deliveryChannel': channel,
                'requests.0.deliveryStatus': 'sending',
                'requests.0.recipientSource': recipientSource,
              },
            }
          : {
              $push: {
                requests: {
                  token,
                  createdAt: new Date(),
                  deliveryChannel: channel,
                  deliveryStatus: 'sending',
                  recipientSource,
                },
              },
            }),
      },
    );
    if (!claimed.modifiedCount) return;
    const request = { _id: id, 'requests.token': token };
    let sent = false;
    if (mail) {
      try {
        await mail.sendServiceRequestEmail(
          email,
          'Оцените работу по заявке №' + id,
          'Здравствуйте! Пожалуйста, оцените работу по заявке №' +
            id +
            '. Ссылка для оценки ' +
            link,
        );
        sent = true;
      } catch {
        this.logger.warn('Не удалось отправить письмо об оценке заявки №' + id);
      }
    }
    if (!sent && sms && (!mail || (await sms.ratingTextEnabled()))) {
      if (mail) {
        const fallback = await tickets.updateOne(
          {
            ...request,
            excluded: { $ne: true },
            portalRated: { $ne: true },
            requests: { $elemMatch: { token, answer: { $exists: false } } },
          },
          {
            $set: {
              'requests.$.deliveryChannel': 'sms',
              'requests.$.emailFailed': true,
            },
          },
        );
        if (!fallback.modifiedCount) {
          await tickets.updateOne(request, {
            $set: { 'requests.$.deliveryStatus': 'failed' },
          });
          return;
        }
      }
      channel = 'sms';
      try {
        await sms.sendRatingText(phone, 'Оцените заявку №' + id + ' ' + link);
        sent = true;
      } catch {
        this.logger.warn('Не удалось отправить СМС об оценке заявки №' + id);
      }
    }
    await tickets.updateOne(request, {
      $set: {
        'requests.$.deliveryStatus': sent ? 'sent' : 'failed',
        'requests.$.deliveryChannel': channel,
      },
    });
  }
}
