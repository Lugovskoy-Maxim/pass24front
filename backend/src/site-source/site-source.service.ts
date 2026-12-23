import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'crypto';
import * as mysql from 'mysql2/promise';
import { dailyMysqlSlot, mysqlSourceFingerprint } from './site-source.schedule';
import { normalizeOfficeCategory } from '../office-services/office-services.rules';
import {
  decryptJson,
  encryptJson,
} from '../integrations/mstyle-v2/mstyle-v2.crypto';
import {
  AppSettings,
  AppSettingsDocument,
} from '../schemas/app-settings.schema';
import { Office, OfficeDocument } from '../schemas/office.schema';
import { Pass, PassDocument } from '../schemas/pass.schema';
import {
  PassTemplate,
  PassTemplateDocument,
} from '../schemas/pass-template.schema';
import { Property, PropertyDocument } from '../schemas/property.schema';
import { PropertyType } from '../schemas/enums';
import { NotificationsService } from '../notifications/notifications.service';
import {
  collectOfficeTenantIds,
  normalizeOfficeTenantIds,
} from '../common/office-tenants';

const SETTINGS_KEY = 'global';
const DEFAULT_PREFIX = 'wps_';

export type SiteMysqlMapping = {
  tablePrefix: string;
  roomPostType: string;
  roomNumberMeta: string;
  floorMeta: string;
  areaMeta: string;
  badgeMeta: string;
  availabilityMeta: string;
  officeFormatMeta: string;
  companyMeta: string;
  roomStatusMeta: string;
  businessCenterTaxonomy: string;
  roomTypeTaxonomy: string;
  serviceRequestsTable: string;
  serviceRequestMessagesTable: string;
  servicesTable: string;
};

const DEFAULT_MAPPING: SiteMysqlMapping = {
  tablePrefix: DEFAULT_PREFIX,
  roomPostType: 'tf_room',
  roomNumberMeta: 'room_number',
  floorMeta: 'tf_room_floor_number',
  areaMeta: 'room_area',
  badgeMeta: 'room_badges_0_text',
  availabilityMeta: 'tf_room_availability_status',
  officeFormatMeta: 'tf_room_office_format',
  companyMeta: '',
  roomStatusMeta: 'room_status',
  businessCenterTaxonomy: 'tf_business_center',
  roomTypeTaxonomy: 'tf_room_type',
  serviceRequestsTable: 'tf_service_requests',
  serviceRequestMessagesTable: 'tf_service_request_messages',
  servicesTable: 'tf_services',
};

const MAPPING_KEYS = Object.keys(DEFAULT_MAPPING) as Array<
  keyof SiteMysqlMapping
>;

type SourceOfficeItem = {
  externalId: string;
  number: string;
  floor?: string;
  areaSqm?: number;
  company?: string;
  title?: string;
  propertyCode?: string;
  propertyName?: string;
  officeFormat?: string;
  availability?: string;
  busyUntil?: string;
  roomStatus?: string;
  paymentStatus?: string;
  paidUntil?: string;
  isActive?: boolean;
};

type SiteLinkStatus = 'linked' | 'suggested' | 'unmatched';

export type ServiceRequestActor = {
  userId: string;
  parentTenantId?: string;
  email?: string;
  fullName?: string;
  company?: string;
  role?: string;
};

export type CreateServiceRequestInput = {
  topic: string;
  subject: string;
  body: string;
  office?: string;
};

type SiteLinksResult = {
  properties: Array<{
    sourceCode: string;
    sourceName: string;
    status: SiteLinkStatus;
    linkedId?: string;
    linkedName?: string;
    suggestedId?: string;
    suggestedName?: string;
  }>;
  offices: Array<{
    externalId: string;
    number: string;
    floor?: string;
    areaSqm?: number;
    company?: string;
    propertyName?: string;
    propertyCode?: string;
    status: SiteLinkStatus;
    linkedId?: string;
    linkedNumber?: string;
    suggestedId?: string;
    suggestedNumber?: string;
  }>;
  passProperties: Array<{
    id: string;
    name: string;
    code?: string;
    officesCount: number;
  }>;
  passOffices: Array<{
    id: string;
    number: string;
    propertyId?: string;
    externalId?: string;
    company?: string;
  }>;
  pendingChanges: boolean;
  lastCheckedAt?: string;
  lastChangedAt?: string;
  note?: string;
};

export type SiteMysqlPublic = {
  enabled: boolean;
  host: string;
  port: number;
  database: string;
  user: string;
  hasPassword: boolean;
  writeEnabled: boolean;
  autoSyncEnabled: boolean;
  autoSyncIntervalSec: number;
  autoSyncSchedule: 'daily' | 'interval';
  autoSyncTime: string;
  nextCheckAt?: string;
  lastSyncAt?: string;
  lastSyncResult?: { updated: number; skipped: number; total: number };
  lastSyncError?: string;
  history?: { at: string; status: string }[];
  autoApply: boolean;
  lastCheckedAt?: string;
  lastChangedAt?: string;
  pendingChanges: boolean;
} & SiteMysqlMapping;

export type ManualTestingPrincipalInput = {
  profileKey: string;
  identityKey: string;
  subject: string;
  role: 'owner' | 'employee';
  balanceMinutes: number;
  accrualOffsetDays: number | null;
  expiresOffsetDays: number | null;
};

@Injectable()
export class SiteSourceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SiteSourceService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking?: Promise<any>;
  private scheduledCheckRunning = false;

  constructor(
    private readonly config: ConfigService,
    @InjectModel(AppSettings.name)
    private readonly settings: Model<AppSettingsDocument>,
    @InjectModel(Office.name) private readonly offices: Model<OfficeDocument>,
    @InjectModel(Property.name)
    private readonly properties: Model<PropertyDocument>,
    @InjectModel(Pass.name) private readonly passes: Model<PassDocument>,
    @InjectModel(PassTemplate.name)
    private readonly templates: Model<PassTemplateDocument>,
    private readonly notifications: NotificationsService,
  ) {}

  async onModuleInit() {
    // Adopt the requested daily schedule once for an existing connection.
    // Subsequent admin changes, including disabling it, remain authoritative.
    await this.settings.updateOne(
      {
        key: SETTINGS_KEY,
        'siteMysql.enabled': true,
        'siteMysql.autoSyncSchedule': { $exists: false },
      },
      {
        $set: {
          'siteMysql.autoSyncSchedule': 'daily',
          'siteMysql.autoSyncTime': '03:00',
          'siteMysql.autoSyncEnabled': true,
          'siteMysql.autoApply': true,
        },
      },
    );
    this.restartTimer();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async getPublicConfig(): Promise<SiteMysqlPublic> {
    const raw = (await this.loadDoc()).siteMysql || {};
    const now = new Date();
    const slot = dailyMysqlSlot(now, raw.autoSyncTime || '03:00');
    const due =
      raw.autoSyncSchedule === 'interval'
        ? (Date.parse(raw.lastCheckedAt || '') || 0) +
          (Number(raw.autoSyncIntervalSec) || 86400) * 1000
        : raw.autoSyncLastDate && raw.autoSyncLastDate >= slot.key
          ? slot.next.getTime()
          : now.getTime();
    const nextCheckAt = new Date(
      Math.max(
        now.getTime(),
        due,
        new Date(raw.autoSyncRetryAt || 0).getTime(),
        new Date(raw.autoSyncLeaseUntil || 0).getTime(),
      ),
    ).toISOString();
    return {
      enabled: !!raw.enabled,
      host: raw.host || '',
      port: raw.port || 3306,
      database: raw.database || '',
      user: raw.user || '',
      hasPassword: !!raw.passwordEnc,
      writeEnabled: !!raw.writeEnabled,
      autoSyncEnabled: !!raw.autoSyncEnabled,
      autoSyncIntervalSec: Number(raw.autoSyncIntervalSec) || 86400,
      autoSyncSchedule: raw.autoSyncSchedule || 'daily',
      autoSyncTime: raw.autoSyncTime || '03:00',
      nextCheckAt: raw.enabled && raw.autoSyncEnabled ? nextCheckAt : undefined,
      lastSyncAt: raw.lastSyncAt,
      lastSyncResult: raw.lastSyncResult,
      lastSyncError: raw.lastSyncError,
      history: raw.history || [],
      autoApply: !!raw.autoApply,
      lastCheckedAt: raw.lastCheckedAt,
      lastChangedAt: raw.lastChangedAt,
      pendingChanges: !!raw.pendingChanges,
      ...this.resolveMapping(raw),
    };
  }

  async saveConfig(
    input: {
      enabled?: boolean;
      host?: string;
      port?: number;
      database?: string;
      user?: string;
      password?: string;
      writeEnabled?: boolean;
      autoSyncEnabled?: boolean;
      autoSyncIntervalSec?: number;
      autoSyncSchedule?: 'daily' | 'interval';
      autoSyncTime?: string;
      autoApply?: boolean;
    } & Partial<SiteMysqlMapping>,
  ): Promise<SiteMysqlPublic> {
    const doc = await this.loadDoc();
    const current = doc.siteMysql || {};
    const next = { ...current };
    if (input.enabled !== undefined) next.enabled = input.enabled;
    if (input.host !== undefined) next.host = input.host.trim();
    if (input.port !== undefined) next.port = Number(input.port) || 3306;
    if (input.database !== undefined) next.database = input.database.trim();
    if (input.user !== undefined) next.user = input.user.trim();
    for (const key of MAPPING_KEYS) {
      if (input[key] === undefined) continue;
      const value = String(input[key] ?? '').trim();
      next[key] = key === 'tablePrefix' ? value || DEFAULT_PREFIX : value;
    }
    if (input.password) {
      next.passwordEnc = encryptJson(this.secret(), input.password);
    }
    if (input.writeEnabled !== undefined)
      next.writeEnabled = input.writeEnabled;
    if (input.autoSyncEnabled !== undefined)
      next.autoSyncEnabled = input.autoSyncEnabled;
    if (input.autoSyncIntervalSec !== undefined) {
      next.autoSyncIntervalSec = Math.max(
        60,
        Number(input.autoSyncIntervalSec) || 300,
      );
    }
    next.autoSyncSchedule =
      input.autoSyncSchedule || current.autoSyncSchedule || 'daily';
    next.autoSyncTime = input.autoSyncTime || current.autoSyncTime || '03:00';
    if (input.autoApply !== undefined) next.autoApply = input.autoApply;
    const configKeys = [
      'enabled',
      'host',
      'port',
      'database',
      'user',
      'passwordEnc',
      'writeEnabled',
      'autoSyncEnabled',
      'autoSyncIntervalSec',
      'autoSyncSchedule',
      'autoSyncTime',
      'autoApply',
      ...MAPPING_KEYS,
    ];
    await this.settings.updateOne(
      { key: SETTINGS_KEY },
      {
        $set: Object.fromEntries(
          configKeys
            .filter((key) => next[key] !== undefined)
            .map((key) => [`siteMysql.${key}`, next[key]]),
        ),
      },
    );
    this.restartTimer();
    return this.getPublicConfig();
  }

  async testConnection() {
    const conn = await this.connect();
    try {
      const [rows] = await conn.query('SELECT DATABASE() AS db, NOW() AS now');
      const tables = await this.listTables(conn);
      return {
        ok: true,
        database: (rows as any[])[0]?.db,
        tables: tables.length,
        tableNames: tables.slice(0, 80),
      };
    } finally {
      await conn.end();
    }
  }

  /**
   * Restores only principals that were resolved from Pass' built-in manual
   * fixtures. This is intentionally independent from site-source writeEnabled:
   * that switch controls catalog/ticket synchronization, while this operation
   * is an explicit admin-only test-data reset guarded by the controller.
   */
  async prepareManualTestingData(
    principals: ManualTestingPrincipalInput[],
    resetActivity = false,
  ) {
    await this.assertLegacyOperationsWritable();
    if (!principals.length) {
      throw new BadRequestException('Нет тестовых субъектов для подготовки');
    }
    const subjects = principals.map((item) => item.subject);
    if (
      new Set(subjects).size !== subjects.length ||
      principals.some(
        (item) =>
          !/^usr_[A-Za-z0-9_-]{16,}$/.test(item.subject) ||
          !Number.isInteger(item.balanceMinutes) ||
          item.balanceMinutes < 0,
      )
    ) {
      throw new BadRequestException('Некорректный набор тестовых субъектов');
    }

    const cfg = await this.getPublicConfig();
    const conn = await this.connect();
    try {
      const tables = await this.listTables(conn);
      const prefix = await this.resolvePrefix(conn, tables);
      const name = (suffix: string) => `${prefix}${suffix}`;
      const principalTable = name('tf_pass_principals');
      if (!tables.includes(principalTable)) {
        throw new BadRequestException(`Таблица ${principalTable} не найдена`);
      }

      await conn.beginTransaction();
      try {
        let removedBookings = 0;
        let removedRequests = 0;
        if (resetActivity) {
          const result = await this.removeManualTestingActivity(
            conn,
            tables,
            prefix,
            subjects,
          );
          removedBookings = result.bookings;
          removedRequests = result.requests;
        }

        for (const principal of principals) {
          await conn.query(
            `INSERT INTO ${ident(principalTable)}
              (pass_environment, pass_subject, identity_status, balance_min,
               resident_hours_accrual_date, resident_hours_expires_date)
             VALUES ('production', ?, 'active', ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               identity_status = VALUES(identity_status),
               balance_min = VALUES(balance_min),
               resident_hours_accrual_date = VALUES(resident_hours_accrual_date),
               resident_hours_expires_date = VALUES(resident_hours_expires_date),
               updated_at = CURRENT_TIMESTAMP`,
            [
              principal.subject,
              principal.balanceMinutes,
              dateWithOffset(principal.accrualOffsetDays),
              dateWithOffset(principal.expiresOffsetDays),
            ],
          );
        }

        await conn.commit();
        return {
          ok: true,
          siteDatabase: cfg.database,
          principals: principals.length,
          resetActivity,
          removedBookings,
          removedRequests,
        };
      } catch (error) {
        await conn.rollback();
        throw error;
      }
    } finally {
      await conn.end();
    }
  }

  async assertLegacyOperationsWritable(): Promise<void> {
    const state = await this.settings.db
      .collection('mstyle_ops_settings')
      .findOne({ key: 'ownership' });
    if (state && (state.mode !== 'mstyle' || state.ever_opened)) {
      throw new BadRequestException(
        'Сброс прежних тестовых заявок и балансов отключён после переноса операций в Pass.',
      );
    }
  }

  private async removeManualTestingActivity(
    conn: mysql.Connection,
    tables: string[],
    prefix: string,
    subjects: string[],
  ) {
    const principalTable = `${prefix}tf_pass_principals`;
    const [principalRows] = await conn.query(
      `SELECT id FROM ${ident(principalTable)} WHERE pass_environment = 'production' AND pass_subject IN (?)`,
      [subjects],
    );
    const principalIds = (principalRows as Array<{ id: number }>).map((row) =>
      Number(row.id),
    );
    if (!principalIds.length) return { bookings: 0, requests: 0 };

    const bookingTable = `${prefix}tf_bookings`;
    const [bookingRows] = tables.includes(bookingTable)
      ? await conn.query(
          `SELECT id FROM ${ident(bookingTable)} WHERE pass_principal_id IN (?) FOR UPDATE`,
          [principalIds],
        )
      : [[]];
    const bookingIds = (bookingRows as Array<{ id: number }>).map((row) =>
      Number(row.id),
    );
    const requestTable = `${prefix}tf_service_requests`;
    const [requestRows] = tables.includes(requestTable)
      ? await conn.query(
          `SELECT id FROM ${ident(requestTable)} WHERE pass_principal_id IN (?)${
            bookingIds.length ? ' OR booking_id IN (?)' : ''
          } FOR UPDATE`,
          bookingIds.length ? [principalIds, bookingIds] : [principalIds],
        )
      : [[]];
    const requestIds = (requestRows as Array<{ id: number }>).map((row) =>
      Number(row.id),
    );

    const removeByIds = async (
      suffix: string,
      column: string,
      ids: number[],
    ) => {
      const table = `${prefix}${suffix}`;
      if (!ids.length || !tables.includes(table)) return;
      await conn.query(
        `DELETE FROM ${ident(table)} WHERE ${ident(column)} IN (?)`,
        [ids],
      );
    };

    await removeByIds('tf_service_request_messages', 'request_id', requestIds);
    await removeByIds('tf_service_requests', 'id', requestIds);
    await removeByIds('tf_booking_services', 'booking_id', bookingIds);
    await removeByIds('tf_booking_segments', 'booking_id', bookingIds);
    await removeByIds('tf_payments', 'booking_id', bookingIds);
    await removeByIds('tf_booking_events', 'booking_id', bookingIds);
    await removeByIds('tf_pass_booking_attendees', 'booking_id', bookingIds);
    await removeByIds('tf_pass_operation_links', 'booking_id', bookingIds);
    await removeByIds('tf_balance_transactions', 'booking_id', bookingIds);
    await removeByIds('tf_invoices', 'booking_id', bookingIds);
    await removeByIds('tf_bookings', 'id', bookingIds);
    await removeByIds('tf_balance_transactions', 'principal_id', principalIds);

    return { bookings: bookingIds.length, requests: requestIds.length };
  }

  async previewOffices() {
    const conn = await this.connect();
    try {
      const tables = await this.listTables(conn);
      const prefix = await this.resolvePrefix(conn, tables);
      const source = await this.resolveOfficeSource(conn, tables, prefix);
      const items: Array<
        SourceOfficeItem & {
          match: {
            propertyAction: 'link' | 'create';
            propertyId?: string;
            propertyName?: string;
            propertyCode?: string;
            officeAction: 'link' | 'update' | 'create';
            officeId?: string;
          };
        }
      > = [];
      for (const item of source.items) {
        const property = await this.findProperty(item);
        const office = property ? await this.findOffice(item, property) : null;
        items.push({
          ...item,
          match: {
            propertyAction: property ? 'link' : 'create',
            propertyId: property?._id.toString(),
            propertyName: property?.name || item.propertyName,
            propertyCode: property?.code || item.propertyCode,
            officeAction: office
              ? office.externalId === item.externalId
                ? 'update'
                : 'link'
              : 'create',
            officeId: office?._id.toString(),
          },
        });
      }
      return {
        source: { name: source.name, prefix: source.prefix },
        items,
      };
    } finally {
      await conn.end();
    }
  }

  async importOffices() {
    const preview = await this.previewOffices();
    let created = 0;
    let updated = 0;
    let linked = 0;
    let merged = 0;
    for (const item of preview.items) {
      const { property, merged: absorbed } = await this.ensureProperty(item);
      merged += absorbed;
      const hadOffice = await this.findOffice(item, property);
      await this.upsertOffice(item, property);
      if (!hadOffice) created += 1;
      else if (!hadOffice.externalId && item.externalId) linked += 1;
      else updated += 1;
    }
    return {
      source: preview.source.name,
      created,
      updated,
      linked,
      merged,
      skipped: 0,
      total: preview.items.length,
    };
  }

  async listLinks(): Promise<SiteLinksResult> {
    const cfg = await this.getPublicConfig();
    await this.collapseDuplicateCenters();
    const passProperties = await this.properties
      .find({
        type: PropertyType.BUSINESS_CENTER,
        isActive: { $ne: false },
      })
      .sort({ name: 1 })
      .lean();
    const passOffices = await this.offices.find().sort({ number: 1 }).lean();
    const mappedPass = {
      passProperties: passProperties.map((p) => ({
        id: p._id.toString(),
        name: p.name,
        code: p.code || undefined,
        officesCount: passOffices.filter(
          (o) => o.property?.toString() === p._id.toString(),
        ).length,
      })),
      passOffices: passOffices.map((o) => ({
        id: o._id.toString(),
        number: o.number,
        propertyId: o.property?.toString(),
        externalId: o.externalId || undefined,
        company: o.company,
      })),
      pendingChanges: cfg.pendingChanges,
      lastCheckedAt: cfg.lastCheckedAt,
      lastChangedAt: cfg.lastChangedAt,
    };
    if (!cfg.enabled || !cfg.host) {
      return {
        ...mappedPass,
        properties: [],
        offices: [],
        note: 'MySQL выключен',
      };
    }
    let preview: Awaited<ReturnType<SiteSourceService['previewOffices']>>;
    try {
      preview = await this.previewOffices();
    } catch (err) {
      return {
        ...mappedPass,
        properties: [],
        offices: [],
        note: err instanceof Error ? err.message : 'MySQL недоступен',
      };
    }
    const bcMap = new Map<
      string,
      { sourceCode: string; sourceName: string; suggestedId?: string }
    >();
    for (const item of preview.items) {
      const code = item.propertyCode || '';
      if (!code || bcMap.has(code)) continue;
      bcMap.set(code, {
        sourceCode: code,
        sourceName: item.propertyName || code,
        suggestedId: item.match?.propertyId,
      });
    }
    const properties = [...bcMap.values()].map((source) => {
      const linked = passProperties.find((p) => p.code === source.sourceCode);
      const suggested = source.suggestedId
        ? passProperties.find((p) => p._id.toString() === source.suggestedId)
        : undefined;
      return {
        sourceCode: source.sourceCode,
        sourceName: source.sourceName,
        status: (linked
          ? 'linked'
          : suggested
            ? 'suggested'
            : 'unmatched') as SiteLinkStatus,
        linkedId: linked?._id.toString(),
        linkedName: linked?.name,
        suggestedId:
          suggested && !linked ? suggested._id.toString() : undefined,
        suggestedName: suggested && !linked ? suggested.name : undefined,
      };
    });
    const offices = preview.items.map((item) => {
      const linked = passOffices.find((o) => o.externalId === item.externalId);
      const suggested =
        !linked && item.match?.officeId
          ? passOffices.find((o) => o._id.toString() === item.match?.officeId)
          : undefined;
      return {
        externalId: item.externalId,
        number: item.number,
        floor: item.floor,
        areaSqm: item.areaSqm,
        company: item.company,
        propertyName: item.propertyName,
        propertyCode: item.propertyCode,
        status: (linked
          ? 'linked'
          : suggested
            ? 'suggested'
            : 'unmatched') as SiteLinkStatus,
        linkedId: linked?._id.toString(),
        linkedNumber: linked?.number,
        suggestedId: suggested?._id.toString(),
        suggestedNumber: suggested?.number,
      };
    });
    return { ...mappedPass, properties, offices };
  }

  async confirmLinks(input: {
    properties?: Array<{ sourceCode: string; targetId: string }>;
    offices?: Array<{ externalId: string; targetId: string }>;
  }) {
    let properties = 0;
    let offices = 0;
    for (const item of input.properties || []) {
      const property = await this.properties.findById(item.targetId);
      if (!property) throw new NotFoundException('БЦ не найден');
      const previous = await this.properties.findOne({
        code: item.sourceCode,
        _id: { $ne: property._id },
      });
      await this.stampPropertyCode(property, item.sourceCode, true);
      if (previous) await this.absorbProperty(previous, property);
      properties += 1;
    }
    await this.collapseDuplicateCenters();
    const preview =
      input.offices?.length || input.properties?.length
        ? await this.previewOffices().catch(() => null)
        : null;
    const sourceByExt = new Map(
      (preview?.items || []).map((row) => [row.externalId, row]),
    );
    for (const item of input.offices || []) {
      const office = await this.offices.findById(item.targetId);
      if (!office) throw new NotFoundException('Офис не найден');
      if (office.externalId && office.externalId !== item.externalId) {
        throw new BadRequestException(
          `Офис ${office.number} уже связан с ${office.externalId}`,
        );
      }
      office.externalId = item.externalId;
      const source = sourceByExt.get(item.externalId);
      if (source) await this.applySourceToOffice(office, source);
      else await office.save();
      offices += 1;
    }
    return { properties, offices };
  }

  async confirmSuggested(input?: { properties?: boolean; offices?: boolean }) {
    const links = await this.listLinks();
    const doProps = input?.properties !== false;
    const doOffices = input?.offices !== false;
    return this.confirmLinks({
      properties: doProps
        ? links.properties
            .filter((item) => item.status === 'suggested' && item.suggestedId)
            .map((item) => ({
              sourceCode: item.sourceCode,
              targetId: item.suggestedId!,
            }))
        : [],
      offices: doOffices
        ? links.offices
            .filter((item) => item.status === 'suggested' && item.suggestedId)
            .map((item) => ({
              externalId: item.externalId,
              targetId: item.suggestedId!,
            }))
        : [],
    });
  }

  async unlink(input: { propertyId?: string; officeId?: string }) {
    if (input.propertyId) {
      await this.properties.updateOne(
        { _id: input.propertyId },
        { $unset: { code: 1 } },
      );
    }
    if (input.officeId) {
      await this.offices.updateOne(
        { _id: input.officeId },
        { $unset: { externalId: 1 } },
      );
    }
    return { ok: true };
  }

  async syncLinked(sourceItems?: SourceOfficeItem[]) {
    const items = sourceItems || (await this.previewOffices()).items;
    let updated = 0;
    let skipped = 0;
    for (const item of items) {
      if (!item.externalId) {
        skipped += 1;
        continue;
      }
      const office = await this.offices.findOne({
        externalId: item.externalId,
      });
      if (!office) {
        skipped += 1;
        continue;
      }
      if (item.propertyCode) {
        const property = await this.properties.findOne({
          code: item.propertyCode,
        });
        if (property) office.property = property._id as any;
      }
      await this.applySourceToOffice(office, item);
      updated += 1;
    }
    await this.markPending(false);
    return { updated, skipped, total: items.length };
  }

  async pushOffice(
    officeId: string,
    patch?: {
      number?: string;
      floor?: string;
      areaSqm?: number;
      company?: string;
      availability?: string;
    },
  ) {
    const cfg = await this.getPublicConfig();
    if (!cfg.writeEnabled) {
      throw new BadRequestException(
        'Запись в MySQL выключена. Включите writeEnabled.',
      );
    }
    const office = await this.offices.findById(officeId);
    if (!office?.externalId) {
      throw new BadRequestException('Офис не связан с MySQL (нет externalId)');
    }
    const postId = sourcePostId(office.externalId);
    if (!postId) {
      throw new BadRequestException(
        `Непонятный externalId: ${office.externalId}`,
      );
    }
    const mapping = await this.currentMapping();
    const number = patch?.number ?? office.number;
    const floor = patch?.floor ?? office.floor;
    const area = patch?.areaSqm ?? office.areaSqm;
    const company = patch?.company ?? office.company;
    const conn = await this.connect();
    try {
      const tables = await this.listTables(conn);
      const prefix = await this.resolvePrefix(conn, tables);
      const postmeta = `${prefix}postmeta`;
      if (!tables.includes(postmeta)) {
        throw new BadRequestException(`Нет таблицы ${postmeta}`);
      }
      await this.upsertMeta(
        conn,
        postmeta,
        postId,
        mapping.roomNumberMeta,
        number,
      );
      if (floor != null)
        await this.upsertMeta(conn, postmeta, postId, mapping.floorMeta, floor);
      if (area != null)
        await this.upsertMeta(
          conn,
          postmeta,
          postId,
          mapping.areaMeta,
          String(area),
        );
      if (mapping.companyMeta && company != null) {
        await this.upsertMeta(
          conn,
          postmeta,
          postId,
          mapping.companyMeta,
          company,
        );
      }
      if (patch?.availability && mapping.availabilityMeta) {
        await this.upsertMeta(
          conn,
          postmeta,
          postId,
          mapping.availabilityMeta,
          patch.availability,
        );
      }
    } finally {
      await conn.end();
    }
    if (patch?.number) office.number = patch.number;
    if (patch?.floor !== undefined) office.floor = patch.floor || undefined;
    if (patch?.areaSqm !== undefined) office.areaSqm = patch.areaSqm;
    if (patch?.company !== undefined)
      office.company = patch.company || undefined;
    await office.save();
    return { ok: true, externalId: office.externalId, postId };
  }

  checkSource() {
    if (this.checking) return this.checking;
    const record = async (status: string) => {
      try {
        await this.settings.updateOne(
          { key: SETTINGS_KEY },
          {
            $push: {
              'siteMysql.history': {
                $each: [{ at: new Date().toISOString(), status }],
                $position: 0,
                $slice: 30,
              },
            },
          },
        );
      } catch {
        this.logger.warn('Failed to store MySQL check history');
      }
    };
    this.checking = this.performSourceCheck()
      .then(
        async (result) => {
          await record(
            result.autoApplied
              ? 'Обновлено ' +
                  result.result?.updated +
                  ' · без связи ' +
                  result.result?.skipped
              : result.pendingChanges
                ? 'Ожидает сверки'
                : 'Проверено',
          );
          return result;
        },
        async (error) => {
          await record('Ошибка проверки');
          throw error;
        },
      )
      .finally(() => {
        this.checking = undefined;
      });
    return this.checking;
  }

  private async performSourceCheck() {
    const conn = await this.connect();
    try {
      const tables = await this.listTables(conn);
      const prefix = await this.resolvePrefix(conn, tables);
      const mapping = await this.currentMapping();
      const source = await this.resolveOfficeSource(conn, tables, prefix);
      if (source.name === 'not_found')
        throw new BadRequestException(
          'Источник офисов MySQL не найден. Проверьте настройки таблиц.',
        );
      const tickets = tableName(prefix, mapping.serviceRequestsTable);
      const groups: Record<string, unknown[]> = { offices: source.items };
      for (const suffix of [
        mapping.serviceRequestsTable,
        mapping.serviceRequestMessagesTable,
        mapping.servicesTable,
      ]) {
        const table = tableName(prefix, suffix);
        if (tables.includes(table)) {
          const [rows] = await conn.query(`SELECT * FROM ${ident(table)}`);
          groups[table] = rows as unknown[];
        }
      }
      const fingerprint = mysqlSourceFingerprint(groups);
      const doc = await this.loadDoc();
      const raw = doc.siteMysql || {};
      const changed =
        !!raw.lastFingerprint && raw.lastFingerprint !== fingerprint;
      const lastCheckedAt = new Date().toISOString();
      const pendingChanges =
        changed ||
        !!raw.pendingChanges ||
        (!!raw.autoApply && !raw.lastFingerprint);
      await this.settings.updateOne(
        { key: SETTINGS_KEY },
        {
          $set: {
            'siteMysql.lastCheckedAt': lastCheckedAt,
            'siteMysql.lastFingerprint': fingerprint,
            'siteMysql.pendingChanges': pendingChanges,
            ...(changed ? { 'siteMysql.lastChangedAt': lastCheckedAt } : {}),
          },
        },
      );
      const autoApplied = !!(
        raw.autoApply &&
        (changed || pendingChanges || !raw.lastFingerprint)
      );
      let result:
        | { updated: number; skipped: number; total: number }
        | undefined;
      if (autoApplied) {
        result = await this.syncLinked(source.items);
        await this.settings.updateOne(
          { key: SETTINGS_KEY },
          {
            $set: {
              'siteMysql.lastSyncAt': lastCheckedAt,
              'siteMysql.lastSyncResult': result,
              'siteMysql.lastSyncError': '',
            },
          },
        );
      }
      return {
        fingerprint,
        changed,
        pendingChanges: autoApplied ? false : pendingChanges,
        lastCheckedAt,
        lastChangedAt: changed ? lastCheckedAt : raw.lastChangedAt,
        rooms: { n: source.items.length },
        tickets: { n: groups[tickets]?.length || 0 },
        autoApplied,
        result,
      };
    } finally {
      await conn.end();
    }
  }

  async listTickets(limit = 50): Promise<{
    stub: boolean;
    note?: string;
    table?: string;
    fields: string[];
    items: Array<{
      id?: unknown;
      status?: unknown;
      title?: unknown;
      topic?: unknown;
      office?: unknown;
      created?: unknown;
      requester?: unknown;
      company?: unknown;
      raw: Record<string, unknown>;
    }>;
  }> {
    const cfg = await this.getPublicConfig();
    if (!cfg.enabled || !cfg.host) {
      return {
        stub: true,
        note: 'MySQL выключен',
        items: [],
        fields: [],
      };
    }
    const conn = await this.connect();
    try {
      const tables = await this.listTables(conn);
      const prefix = await this.resolvePrefix(conn, tables);
      const mapping = await this.currentMapping();
      const table = tableName(prefix, mapping.serviceRequestsTable);
      if (!tables.includes(table)) {
        return {
          stub: true,
          note: `Таблица ${table} не найдена. Заготовка готова — задайте имя в настройках MySQL.`,
          items: [],
          fields: [],
        };
      }
      const cols = await this.tableColumns(conn, table);
      const idColumn = firstColumn(cols, ['id', 'ID', 'request_id']);
      const [ticketRows] = await conn.query(
        `SELECT * FROM ${ident(table)}${
          idColumn ? ` ORDER BY ${ident(idColumn)} DESC` : ''
        } LIMIT ${Math.min(limit, 200)}`,
      );
      const sample = (ticketRows as Record<string, unknown>[]).map(plainRow);
      return {
        stub: false,
        table,
        fields: cols,
        items: sample.map((row) => ({
          id: pick(row, ['id', 'ID', 'request_id']),
          status: pick(row, ['status', 'state', 'request_status']),
          title: pick(row, ['title', 'subject', 'name', 'topic']),
          topic: pick(row, ['topic', 'category', 'type', 'request_type']),
          office: pick(row, ['office', 'room', 'room_number', 'office_number']),
          created: pick(row, ['created_at', 'created', 'date', 'post_date']),
          requester: pick(row, [
            'requester',
            'requester_name',
            'author_name',
            'user_name',
          ]),
          company: pick(row, ['company', 'company_name', 'organization']),
          raw: row,
        })),
      };
    } finally {
      await conn.end();
    }
  }

  async listTicketsForActor(actor: ServiceRequestActor, canManage: boolean) {
    const result = await this.listTickets(200);
    if (canManage) return result;

    const items = result.items.filter((item) =>
      ticketBelongsToActor(item.raw, actor),
    );
    return {
      ...result,
      items,
      note:
        result.note ||
        (result.items.length > 0 && items.length === 0
          ? 'Показаны только заявки вашей компании. Старые заявки без email или идентификатора владельца скрыты.'
          : undefined),
    };
  }

  async getTicketForActor(
    id: string,
    actor: ServiceRequestActor,
    canManage: boolean,
  ) {
    const detail = await this.getTicket(id);
    if (!canManage && !ticketBelongsToActor(detail.ticket.raw || {}, actor)) {
      throw new NotFoundException('Заявка не найдена');
    }
    return detail;
  }

  async createTicket(
    actor: ServiceRequestActor,
    input: CreateServiceRequestInput,
  ) {
    void [actor, input];
    throw new BadRequestException(
      'Обращения перенесены в /api/admin/service-requests. Запись в MySQL прекращена.',
    );
  }

  async updateTicketStatus(id: string, status: string) {
    void [id, status];
    throw new BadRequestException(
      'Обращения перенесены в /api/admin/service-requests. Запись в MySQL прекращена.',
    );
  }

  async getTicket(id: string) {
    const list = await this.listTickets(200);
    const item = list.items.find((row) => String(row.id) === String(id));
    if (!item && !list.stub) throw new NotFoundException('Заявка не найдена');
    const conn = await this.connect();
    try {
      const tables = await this.listTables(conn);
      const prefix = await this.resolvePrefix(conn, tables);
      const mapping = await this.currentMapping();
      const messagesTable = tableName(
        prefix,
        mapping.serviceRequestMessagesTable,
      );
      let messages: Record<string, unknown>[] = [];
      let stub = !tables.includes(messagesTable);
      if (!stub) {
        const cols = await this.tableColumns(conn, messagesTable);
        const fk = [
          'request_id',
          'service_request_id',
          'ticket_id',
          'parent_id',
        ].find((name) => cols.includes(name));
        if (fk) {
          const [rows] = await conn.query(
            `SELECT * FROM ${ident(messagesTable)} WHERE ${ident(fk)} = ? ORDER BY 1 ASC LIMIT 100`,
            [id],
          );
          messages = (rows as Record<string, unknown>[]).map(plainRow);
        } else {
          stub = true;
        }
      }
      return {
        ticket: item || { id, raw: {} },
        messages,
        stub,
        note: stub
          ? 'Таблица сообщений не сопоставлена. Заготовка: POST /admin/site-source/tickets/:id/messages'
          : undefined,
      };
    } finally {
      await conn.end();
    }
  }

  async addTicketMessage(
    id: string,
    body: string,
    actor?: ServiceRequestActor,
  ) {
    void [id, body, actor];
    throw new BadRequestException(
      'Обращения перенесены в /api/admin/service-requests. Запись в MySQL прекращена.',
    );
  }

  private async resolveOfficeSource(
    conn: mysql.Connection,
    tables: string[],
    prefix: string,
  ) {
    const mapping = await this.currentMapping();
    const posts = `${prefix}posts`;
    const postmeta = `${prefix}postmeta`;
    const items: SourceOfficeItem[] = [];

    if (!tables.includes(posts)) {
      return { name: 'not_found', prefix, mapping, items };
    }

    const rows = await this.samplePosts(
      conn,
      ident(posts),
      mapping.roomPostType,
    );
    const ids = rows.map((r) => r.ID);
    const financeByRoom = await this.loadRoomFinance(
      conn,
      tables,
      prefix,
      ids.map(String),
    );
    const metaKeys = [
      mapping.roomNumberMeta,
      mapping.floorMeta,
      mapping.areaMeta,
      mapping.badgeMeta,
      mapping.availabilityMeta,
      mapping.officeFormatMeta,
      mapping.companyMeta,
      mapping.roomStatusMeta,
      'room_busy_until',
    ].filter(Boolean);
    const meta = tables.includes(postmeta)
      ? await this.loadMeta(conn, ident(postmeta), ids, metaKeys)
      : new Map<string, Record<string, string>>();
    const bc = mapping.businessCenterTaxonomy
      ? await this.loadTaxonomy(
          conn,
          tables,
          prefix,
          ids,
          mapping.businessCenterTaxonomy,
        )
      : new Map<string, { termId: string; name: string; slug: string }>();
    const roomType = mapping.roomTypeTaxonomy
      ? await this.loadTaxonomy(
          conn,
          tables,
          prefix,
          ids,
          mapping.roomTypeTaxonomy,
        )
      : new Map<string, { termId: string; name: string; slug: string }>();

    for (const row of rows) {
      const id = String(row.ID);
      const m = meta.get(id) || {};
      const number = officeNumber(
        m[mapping.roomNumberMeta],
        row.post_title,
        id,
      );
      const area =
        num(m[mapping.areaMeta]) ?? areaFromBadge(m[mapping.badgeMeta]);
      const bcInfo = bc.get(id);
      const companyFromMeta = mapping.companyMeta
        ? str(m[mapping.companyMeta])
        : undefined;
      const finance = financeByRoom.get(id);
      items.push({
        externalId: `${mapping.roomPostType}:${id}`,
        number,
        title: str(row.post_title) || number,
        floor: str(m[mapping.floorMeta]),
        areaSqm: area,
        company:
          companyFromMeta || roomType.get(id)?.name || roomType.get(id)?.slug,
        propertyCode: bcInfo
          ? `${mapping.businessCenterTaxonomy}:${bcInfo.termId}`
          : undefined,
        propertyName: bcInfo?.name,
        officeFormat: str(m[mapping.officeFormatMeta]),
        availability: str(m[mapping.availabilityMeta]),
        busyUntil: normalizeBusyUntil(m.room_busy_until),
        roomStatus: str(m[mapping.roomStatusMeta]),
        paymentStatus: finance?.paymentStatus,
        paidUntil: finance?.paidUntil,
        isActive: row.post_status === 'publish',
      });
    }

    return {
      name: `${posts}.${mapping.roomPostType}`,
      prefix,
      mapping,
      items,
    };
  }

  private async ensureProperty(item: SourceOfficeItem) {
    let property = await this.findProperty(item);
    if (property) {
      if (property.isActive === false) {
        property.isActive = true;
        await property.save();
      }
      const previous = item.propertyCode
        ? await this.properties.findOne({
            code: item.propertyCode,
            _id: { $ne: property._id },
          })
        : null;
      await this.stampPropertyCode(property, item.propertyCode, true);
      const absorbed = previous
        ? await this.absorbProperty(previous, property)
        : 0;
      return { property, merged: absorbed };
    }
    const name = item.propertyName?.trim() || 'Бизнес-центр (сайт)';
    property = await this.properties.create({
      name,
      address: name,
      type: PropertyType.BUSINESS_CENTER,
      code: item.propertyCode?.trim() || undefined,
      isActive: true,
    });
    return { property, merged: 0 };
  }

  private async findProperty(item: SourceOfficeItem) {
    const code = item.propertyCode?.trim() || '';
    const name = item.propertyName?.trim() || '';
    const byCode = code ? await this.properties.findOne({ code }) : null;
    const centers = await this.properties
      .find({ type: PropertyType.BUSINESS_CENTER })
      .exec();
    const byName = name
      ? centers.filter((itemBc) => normName(itemBc.name) === normName(name))
      : [];

    if (byCode) {
      const named = byName.find(
        (itemBc) => itemBc._id.toString() !== byCode._id.toString(),
      );
      if (named) {
        const [codeCount, nameCount] = await Promise.all([
          this.offices.countDocuments({ property: byCode._id }),
          this.offices.countDocuments({ property: named._id }),
        ]);
        if (nameCount >= codeCount) return named;
      }
      return byCode;
    }

    if (byName.length === 1) return byName[0];
    if (byName.length > 1) {
      return byName.find((itemBc) => !itemBc.code) || byName[0];
    }

    if (!name) {
      const withOffices: PropertyDocument[] = [];
      for (const center of centers) {
        const count = await this.offices.countDocuments({
          property: center._id,
        });
        if (count > 0) withOffices.push(center);
      }
      if (withOffices.length === 1) return withOffices[0];
      if (centers.length === 1) return centers[0];
    }

    return null;
  }

  private async stampPropertyCode(
    property: PropertyDocument,
    rawCode?: string,
    force = false,
  ) {
    const code = rawCode?.trim();
    if (!code || property.code === code) return;
    const holder = await this.properties.findOne({
      code,
      _id: { $ne: property._id },
    });
    if (holder) {
      const [holderCount, mine] = await Promise.all([
        this.offices.countDocuments({ property: holder._id }),
        this.offices.countDocuments({ property: property._id }),
      ]);
      if (!force && holderCount > mine) return;
      holder.set('code', undefined);
      await holder.save();
      await this.properties.updateOne(
        { _id: holder._id },
        { $unset: { code: 1 } },
      );
    }
    property.code = code;
    await property.save();
  }

  private async findOffice(item: SourceOfficeItem, property: PropertyDocument) {
    if (item.externalId) {
      const byExt = await this.offices.findOne({
        externalId: item.externalId,
      });
      if (byExt) return byExt;
    }
    const byNumber = await this.offices.findOne({
      property: property._id,
      number: item.number,
    });
    if (byNumber) return byNumber;
    const orphans = await this.offices.find({
      number: item.number,
      $or: [
        { externalId: { $exists: false } },
        { externalId: null },
        { externalId: '' },
      ],
    });
    if (orphans.length === 1) return orphans[0];
    return null;
  }

  private async upsertOffice(
    item: SourceOfficeItem,
    property: PropertyDocument,
  ) {
    let office = await this.findOffice(item, property);
    if (!office) {
      return this.offices.create({
        property: property._id,
        number: item.number,
        title: item.title || item.number,
        floor: item.floor || undefined,
        areaSqm: item.areaSqm,
        company: item.company || undefined,
        isActive: item.isActive !== false,
        externalId: item.externalId,
        availability: item.availability,
        officeFormat: normalizeOfficeCategory(item.officeFormat),
        busyUntil: item.busyUntil,
        roomStatus: item.roomStatus,
        paymentStatus: item.paymentStatus,
        paidUntil: item.paidUntil,
      });
    }

    if (office.property.toString() !== property._id.toString()) {
      const clash = await this.offices.findOne({
        property: property._id,
        number: item.number,
        _id: { $ne: office._id },
      });
      if (clash) {
        await this.mergeOfficeDocs(clash, office);
        await this.retireOffice(office, clash);
        office = clash;
      } else {
        office.property = property._id as any;
      }
    }

    if (item.externalId && !office.externalId)
      office.externalId = item.externalId;
    await this.applySourceToOffice(office, item);
    return office;
  }

  private async absorbProperty(from: PropertyDocument, into: PropertyDocument) {
    const fromOffices = await this.offices.find({ property: from._id });
    let merged = 0;
    for (const src of fromOffices) {
      const dest = await this.offices.findOne({
        property: into._id,
        number: src.number,
        _id: { $ne: src._id },
      });
      if (dest) {
        await this.mergeOfficeDocs(dest, src);
        await this.retireOffice(src, dest);
        merged += 1;
      } else {
        src.property = into._id as any;
        await src.save();
        merged += 1;
      }
    }
    from.isActive = false;
    from.set('code', undefined);
    await from.save();
    await this.properties.updateOne({ _id: from._id }, { $unset: { code: 1 } });
    return merged;
  }

  private async applySourceToOffice(
    office: OfficeDocument,
    item: SourceOfficeItem,
  ) {
    const prevPayment = office.paymentStatus;
    if (item.number) office.number = item.number;
    if (item.title) office.title = item.title;
    if (item.floor) office.floor = item.floor;
    if (item.areaSqm != null) office.areaSqm = item.areaSqm;
    if (item.company) office.company = item.company;
    if (item.availability !== undefined)
      office.availability = item.availability;
    if (item.officeFormat !== undefined)
      office.officeFormat = normalizeOfficeCategory(item.officeFormat);
    if (item.busyUntil !== undefined) office.busyUntil = item.busyUntil;
    if (item.roomStatus !== undefined) office.roomStatus = item.roomStatus;
    if (item.paymentStatus !== undefined)
      office.paymentStatus = item.paymentStatus;
    if (item.paidUntil !== undefined) office.paidUntil = item.paidUntil;
    office.isActive = item.isActive !== false;
    const nextPayment = office.paymentStatus;
    const alert = nextPayment === 'unpaid' || nextPayment === 'overdue';
    const occupants = collectOfficeTenantIds(office);
    if (
      occupants.length &&
      alert &&
      office.lastNotifiedPayment !== nextPayment
    ) {
      for (const tenantId of occupants) {
        await this.notifications.notifyOfficeStatus({
          tenantId,
          officeLabel: office.title || office.number,
          paymentStatus: nextPayment || 'unpaid',
          paidUntil: office.paidUntil,
        });
      }
      office.lastNotifiedPayment = nextPayment;
    }
    if (!alert && prevPayment && prevPayment !== nextPayment) {
      office.lastNotifiedPayment = undefined;
    }
    await office.save();
  }

  private async loadRoomFinance(
    conn: mysql.Connection,
    tables: string[],
    prefix: string,
    roomIds: string[],
  ) {
    const out = new Map<
      string,
      { paymentStatus?: string; paidUntil?: string }
    >();
    if (!roomIds.length) return out;

    const profiles = `${prefix}tf_client_profiles`;
    if (tables.includes(profiles)) {
      const sample = await this.sampleTable(conn, profiles);
      for (const row of sample) {
        let data: any = {};
        try {
          data = JSON.parse(String(row.data_json || '{}'));
        } catch {
          continue;
        }
        const policy = data.office_rent_policy || {};
        const rooms: Array<{ room_id?: number }> = data.resident_offices || [];
        const paidUntil = String(policy.paid_until || '').trim();
        let paymentStatus: string | undefined;
        if (paidUntil) {
          paymentStatus =
            new Date(paidUntil).getTime() < Date.now() ? 'overdue' : 'paid';
        } else if (policy.enabled) {
          paymentStatus = 'unpaid';
        }
        if (!paymentStatus) continue;
        for (const room of rooms) {
          const id = room?.room_id != null ? String(room.room_id) : '';
          if (id && roomIds.includes(id) && !out.has(id)) {
            out.set(id, { paymentStatus, paidUntil: paidUntil || undefined });
          }
        }
      }
    }

    const bookings = `${prefix}tf_bookings`;
    if (tables.includes(bookings)) {
      const cols = await this.tableColumns(conn, bookings);
      if (cols.includes('room_id') && cols.includes('payment_status')) {
        const [rows] = await conn.query(
          `SELECT room_id, payment_status FROM ${ident(bookings)}
           WHERE room_id IN (${roomIds.map(() => '?').join(',')})
           AND payment_status IN ('unpaid','overdue','paid')
           ORDER BY id DESC`,
          roomIds,
        );
        for (const row of rows as Array<{
          room_id: number;
          payment_status: string;
        }>) {
          const id = String(row.room_id);
          if (!out.has(id) && row.payment_status) {
            out.set(id, { paymentStatus: row.payment_status });
          }
        }
      }
    }
    return out;
  }

  private collapsing: Promise<{ hidden: number }> | null = null;

  async collapseDuplicateCenters() {
    if (this.collapsing) return this.collapsing;
    this.collapsing = this.reconcileFromSite().finally(() => {
      this.collapsing = null;
    });
    return this.collapsing;
  }

  private async reconcileFromSite() {
    const cfg = await this.getPublicConfig();
    if (cfg.enabled && cfg.host) {
      try {
        await this.ensureMissingFromSite();
      } catch (err) {
        this.logger.warn(
          `reconcile MySQL: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    return this.runCollapseDuplicates();
  }

  private async ensureMissingFromSite() {
    const preview = await this.previewOffices();
    const byCode = new Map<string, SourceOfficeItem>();
    for (const item of preview.items) {
      if (item.propertyCode && !byCode.has(item.propertyCode)) {
        byCode.set(item.propertyCode, item);
      }
    }
    for (const item of byCode.values()) {
      await this.ensureProperty(item);
    }
    for (const item of preview.items) {
      const { property } = await this.ensureProperty(item);
      const existing = await this.findOffice(item, property);
      if (!existing) {
        await this.offices.create({
          property: property._id,
          number: item.number,
          title: item.title || item.number,
          floor: item.floor || undefined,
          areaSqm: item.areaSqm,
          company: item.company || undefined,
          isActive: item.isActive !== false,
          externalId: item.externalId,
          availability: item.availability,
          officeFormat: normalizeOfficeCategory(item.officeFormat),
          busyUntil: item.busyUntil,
          roomStatus: item.roomStatus,
          paymentStatus: item.paymentStatus,
          paidUntil: item.paidUntil,
        });
        continue;
      }
      if (existing.property.toString() !== property._id.toString()) {
        const clash = await this.offices.findOne({
          property: property._id,
          number: item.number,
          _id: { $ne: existing._id },
        });
        if (clash) {
          await this.mergeOfficeDocs(clash, existing);
          await this.retireOffice(existing, clash);
        } else {
          existing.property = property._id as any;
          await this.applySourceToOffice(existing, item);
        }
      }
    }
  }

  private async runCollapseDuplicates() {
    const centers = await this.properties
      .find({
        type: PropertyType.BUSINESS_CENTER,
        isActive: { $ne: false },
      })
      .exec();
    const groups = new Map<string, PropertyDocument[]>();
    for (const center of centers) {
      const key = normName(center.name);
      if (!key) continue;
      const list = groups.get(key) || [];
      list.push(center);
      groups.set(key, list);
    }
    let hidden = 0;
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const counts = await Promise.all(
        group.map((center) =>
          this.offices.countDocuments({ property: center._id }),
        ),
      );
      let winnerIndex = 0;
      for (let i = 1; i < group.length; i += 1) {
        if (counts[i] > counts[winnerIndex]) winnerIndex = i;
      }
      const siteIndex = group.findIndex((center) =>
        isSiteBusinessCenterCode(center.code),
      );
      const winner =
        siteIndex >= 0 && counts[siteIndex] >= counts[winnerIndex]
          ? group[siteIndex]
          : group[winnerIndex];
      const siteCode =
        group.find((center) => isSiteBusinessCenterCode(center.code))?.code ||
        group.find((center) => center.code)?.code;
      if (siteCode) await this.stampPropertyCode(winner, siteCode, true);
      for (const loser of group) {
        if (loser._id.toString() === winner._id.toString()) continue;
        if (
          loser.address &&
          loser.address !== loser.name &&
          (!winner.address || winner.address === winner.name)
        ) {
          winner.address = loser.address;
        }
        if (/^бц\s/i.test(loser.name) && !/^бц\s/i.test(winner.name)) {
          winner.name = loser.name;
        }
        await winner.save();
        await this.absorbProperty(loser, winner);
        hidden += 1;
      }
    }
    for (const center of centers) {
      if (center.isActive === false) continue;
      const count = await this.offices.countDocuments({
        property: center._id,
      });
      if (count === 0 && !center.code) {
        center.isActive = false;
        await center.save();
        hidden += 1;
      }
    }
    return { hidden };
  }

  private async mergeOfficeDocs(keep: OfficeDocument, drop: OfficeDocument) {
    const hasKeep = (keep.serviceRevision || 0) > 0;
    const hasDrop = (drop.serviceRevision || 0) > 0;
    if (
      hasKeep &&
      hasDrop &&
      JSON.stringify(keep.serviceDetails) !==
        JSON.stringify(drop.serviceDetails)
    )
      throw new BadRequestException(
        'У дубликатов офиса различаются ручные настройки обслуживания. Сверьте карточки перед объединением',
      );
    if (!hasKeep && hasDrop) {
      keep.serviceDetails = drop.serviceDetails;
      keep.serviceRevision = drop.serviceRevision;
    }
    if (!keep.externalId && drop.externalId) keep.externalId = drop.externalId;
    if (!keep.floor && drop.floor) keep.floor = drop.floor;
    if (keep.areaSqm == null && drop.areaSqm != null)
      keep.areaSqm = drop.areaSqm;
    if (!keep.company && drop.company) keep.company = drop.company;
    const merged = normalizeOfficeTenantIds([
      ...collectOfficeTenantIds(keep),
      ...collectOfficeTenantIds(drop),
    ]);
    keep.tenantIds = merged;
    if (merged.length) keep.tenantId = merged[0];
    else if (!keep.tenantId && drop.tenantId) keep.tenantId = drop.tenantId;
    await keep.save();
  }

  private async retireOffice(drop: OfficeDocument, keep: OfficeDocument) {
    await this.passes.updateMany(
      { officeId: drop._id },
      { officeId: keep._id, property: keep.property },
    );
    await this.templates.updateMany(
      { officeId: drop._id },
      { officeId: keep._id },
    );
    const db = this.offices.db.db!;
    const oldId = String(drop._id),
      newId = String(keep._id);
    await db
      .collection('mstyle_ops_tickets')
      .updateMany({ office_id: oldId }, { $set: { office_id: newId } });
    await db
      .collection('mstyle_ops_bookings')
      .updateMany({ office_id: oldId }, { $set: { office_id: newId } });
    const oldLinks = [oldId, drop.externalId].filter(Boolean);
    const newLink = keep.externalId || newId;
    for (const collection of ['mstyle_ops_tickets', 'mstyle_v2_profiles']) {
      const field =
        collection === 'mstyle_v2_profiles' ? 'officeIds' : 'office_ids';
      await db
        .collection(collection)
        .updateMany({ [field]: { $in: oldLinks } }, [
          {
            $set: {
              [field]: {
                $setUnion: [
                  {
                    $map: {
                      input: `$${field}`,
                      as: 'link',
                      in: {
                        $cond: [
                          { $in: ['$$link', oldLinks] },
                          newLink,
                          '$$link',
                        ],
                      },
                    },
                  },
                  [],
                ],
              },
            },
          },
        ]);
    }
    await this.offices.deleteOne({ _id: drop._id });
  }

  private async connect() {
    const cfg = await this.loadDoc();
    const mysqlCfg = cfg.siteMysql || {};
    if (!mysqlCfg.enabled) {
      throw new BadRequestException('Подключение к MySQL сайта выключено');
    }
    if (!mysqlCfg.host || !mysqlCfg.database || !mysqlCfg.user) {
      throw new BadRequestException('Заполните host, database и user');
    }
    let password = '';
    if (mysqlCfg.passwordEnc) {
      try {
        password = decryptJson<string>(this.secret(), mysqlCfg.passwordEnc);
      } catch {
        throw new BadRequestException('Не удалось расшифровать пароль MySQL');
      }
    }
    try {
      return await mysql.createConnection({
        host: mysqlCfg.host,
        port: mysqlCfg.port || 3306,
        user: mysqlCfg.user,
        password,
        database: mysqlCfg.database,
        connectTimeout: 8000,
      });
    } catch (err) {
      throw new ServiceUnavailableException(
        err instanceof Error ? err.message : 'MySQL недоступен',
      );
    }
  }

  private async listTables(conn: mysql.Connection): Promise<string[]> {
    const [rows] = await conn.query('SHOW TABLES');
    return (rows as Record<string, string>[]).map(
      (row) => Object.values(row)[0],
    );
  }

  private async sampleTable(
    conn: mysql.Connection,
    table: string,
    limit?: number,
  ) {
    const [rows] = await conn.query(
      `SELECT * FROM ${ident(table)}${limit ? ` LIMIT ${Math.min(limit, 200)}` : ''}`,
    );
    return (rows as Record<string, unknown>[]).map(plainRow);
  }

  private async samplePosts(
    conn: mysql.Connection,
    postsIdent: string,
    postType: string,
  ) {
    const [rows] = await conn.query(
      `SELECT ID, post_title, post_status, post_date FROM ${postsIdent}
       WHERE post_type = ? AND post_status IN ('publish','private')
       ORDER BY ID ASC`,
      [postType],
    );
    return rows as Array<{
      ID: number;
      post_title: string;
      post_status: string;
      post_date: Date;
    }>;
  }

  private async loadMeta(
    conn: mysql.Connection,
    postmetaIdent: string,
    ids: Array<string | number>,
    keys?: string[],
  ) {
    const map = new Map<string, Record<string, string>>();
    if (!ids.length) return map;
    const keyFilter =
      keys && keys.length
        ? ` AND meta_key IN (${keys.map(() => '?').join(',')})`
        : '';
    const [rows] = await conn.query(
      `SELECT post_id, meta_key, meta_value FROM ${postmetaIdent} WHERE post_id IN (${ids
        .map(() => '?')
        .join(',')})${keyFilter} ORDER BY meta_id ASC`,
      keys && keys.length ? [...ids, ...keys] : ids,
    );
    for (const row of rows as Array<{
      post_id: number;
      meta_key: string;
      meta_value: string;
    }>) {
      const key = String(row.post_id);
      const cur = map.get(key) || {};
      cur[row.meta_key] = row.meta_value;
      map.set(key, cur);
    }
    return map;
  }

  private restartTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.timer = setInterval(() => {
      void this.runScheduledCheck();
    }, 60000);
    this.timer.unref();
    void this.runScheduledCheck();
  }

  async runScheduledCheck(now = new Date()) {
    if (this.scheduledCheckRunning) return;
    this.scheduledCheckRunning = true;
    try {
      const raw = (await this.loadDoc()).siteMysql || {};
      if (!raw.enabled || !raw.autoSyncEnabled) return;
      const daily = raw.autoSyncSchedule !== 'interval';
      const slot = dailyMysqlSlot(now, raw.autoSyncTime || '03:00');
      if (daily && raw.autoSyncLastDate && raw.autoSyncLastDate >= slot.key)
        return;
      if (
        !daily &&
        now.getTime() <
          Date.parse(raw.lastCheckedAt || '') +
            (Number(raw.autoSyncIntervalSec) || 86400) * 1000
      )
        return;
      const lease = randomUUID();
      const claimed = await this.settings.findOneAndUpdate(
        {
          key: SETTINGS_KEY,
          'siteMysql.enabled': true,
          'siteMysql.autoSyncEnabled': true,
          ...(daily
            ? { 'siteMysql.autoSyncLastDate': { $not: { $gte: slot.key } } }
            : {
                'siteMysql.lastCheckedAt': raw.lastCheckedAt || {
                  $exists: false,
                },
              }),
          $and: [
            {
              $or: [
                { 'siteMysql.autoSyncLeaseUntil': { $exists: false } },
                { 'siteMysql.autoSyncLeaseUntil': { $lte: now } },
              ],
            },
            {
              $or: [
                { 'siteMysql.autoSyncRetryAt': { $exists: false } },
                { 'siteMysql.autoSyncRetryAt': { $lte: now } },
              ],
            },
          ],
        },
        {
          $set: {
            'siteMysql.autoSyncLeaseUntil': new Date(now.getTime() + 600000),
            'siteMysql.autoSyncLease': lease,
          },
        },
      );
      if (!claimed) return;
      const heartbeat = setInterval(() => {
        void this.settings
          .updateOne(
            { key: SETTINGS_KEY, 'siteMysql.autoSyncLease': lease },
            {
              $set: {
                'siteMysql.autoSyncLeaseUntil': new Date(Date.now() + 600000),
              },
            },
          )
          .catch(() => undefined);
      }, 60000);
      heartbeat.unref();
      try {
        await this.checkSource();
        await this.settings.updateOne(
          { key: SETTINGS_KEY, 'siteMysql.autoSyncLease': lease },
          {
            $set: {
              ...(daily ? { 'siteMysql.autoSyncLastDate': slot.key } : {}),
              'siteMysql.lastSyncError': '',
            },
            $unset: {
              'siteMysql.autoSyncLeaseUntil': '',
              'siteMysql.autoSyncLease': '',
              'siteMysql.autoSyncRetryAt': '',
            },
          },
        );
      } catch {
        await this.settings.updateOne(
          { key: SETTINGS_KEY, 'siteMysql.autoSyncLease': lease },
          {
            $set: {
              'siteMysql.lastSyncError':
                'Не удалось проверить MySQL. Автоматический повтор через час.',
              'siteMysql.autoSyncRetryAt': new Date(now.getTime() + 3600000),
            },
            $unset: {
              'siteMysql.autoSyncLeaseUntil': '',
              'siteMysql.autoSyncLease': '',
            },
          },
        );
        this.logger.warn('Daily MySQL check failed; retry scheduled.');
      } finally {
        clearInterval(heartbeat);
      }
    } catch {
      this.logger.warn('MySQL schedule is temporarily unavailable.');
    } finally {
      this.scheduledCheckRunning = false;
    }
  }

  private async markPending(value: boolean) {
    await this.settings.updateOne(
      { key: SETTINGS_KEY },
      { $set: { 'siteMysql.pendingChanges': value } },
    );
  }

  private async upsertMeta(
    conn: mysql.Connection,
    postmeta: string,
    postId: string,
    key: string,
    value: string,
  ) {
    if (!key) return;
    const [rows] = await conn.query(
      `SELECT meta_id FROM ${ident(postmeta)} WHERE post_id = ? AND meta_key = ? LIMIT 1`,
      [postId, key],
    );
    const existing = (rows as Array<{ meta_id: number }>)[0];
    if (existing) {
      await conn.query(
        `UPDATE ${ident(postmeta)} SET meta_value = ? WHERE meta_id = ?`,
        [value, existing.meta_id],
      );
      return;
    }
    await conn.query(
      `INSERT INTO ${ident(postmeta)} (post_id, meta_key, meta_value) VALUES (?, ?, ?)`,
      [postId, key, value],
    );
  }

  private async tableColumns(conn: mysql.Connection, table: string) {
    const [rows] = await conn.query(`SHOW COLUMNS FROM ${ident(table)}`);
    return (rows as Array<{ Field: string }>).map((row) => row.Field);
  }

  private async currentMapping(): Promise<SiteMysqlMapping> {
    const raw = (await this.loadDoc()).siteMysql || {};
    return this.resolveMapping(raw);
  }

  private resolveMapping(
    raw: Partial<SiteMysqlMapping> & Record<string, unknown>,
  ): SiteMysqlMapping {
    const out = { ...DEFAULT_MAPPING };
    for (const key of MAPPING_KEYS) {
      const value = raw[key];
      if (typeof value === 'string' && value.trim()) {
        out[key] = value.trim();
      } else if (key === 'companyMeta' && typeof value === 'string') {
        out[key] = value.trim();
      }
    }
    return out;
  }

  private async resolvePrefix(
    conn: mysql.Connection,
    tables: string[],
  ): Promise<string> {
    const configured = ((await this.currentMapping()).tablePrefix || '').trim();
    if (configured && tables.includes(`${configured}posts`)) return configured;
    if (tables.includes('wps_posts')) return 'wps_';
    if (tables.includes('wp_posts')) return 'wp_';
    return configured || DEFAULT_PREFIX;
  }

  private async loadTaxonomy(
    conn: mysql.Connection,
    tables: string[],
    prefix: string,
    ids: Array<string | number>,
    taxonomy: string,
  ) {
    const map = new Map<
      string,
      { termId: string; name: string; slug: string }
    >();
    const rel = `${prefix}term_relationships`;
    const tax = `${prefix}term_taxonomy`;
    const terms = `${prefix}terms`;
    if (
      !ids.length ||
      !tables.includes(rel) ||
      !tables.includes(tax) ||
      !tables.includes(terms)
    ) {
      return map;
    }
    const [rows] = await conn.query(
      `SELECT tr.object_id AS object_id, t.term_id AS term_id, t.name AS name, t.slug AS slug
       FROM ${ident(rel)} tr
       INNER JOIN ${ident(tax)} tt ON tt.term_taxonomy_id = tr.term_taxonomy_id
       INNER JOIN ${ident(terms)} t ON t.term_id = tt.term_id
       WHERE tt.taxonomy = ? AND tr.object_id IN (${ids.map(() => '?').join(',')})`,
      [taxonomy, ...ids],
    );
    for (const row of rows as Array<{
      object_id: number;
      term_id: number;
      name: string;
      slug: string;
    }>) {
      map.set(String(row.object_id), {
        termId: String(row.term_id),
        name: row.name,
        slug: row.slug,
      });
    }
    return map;
  }

  private async loadDoc() {
    const doc = await this.settings.findOne({ key: SETTINGS_KEY });
    if (!doc) throw new BadRequestException('Настройки сайта не найдены');
    return doc;
  }

  private secret() {
    return (
      this.config.get<string>('MSTYLE_PII_KEY') ||
      this.config.get<string>('JWT_SECRET') ||
      'mstyle-v2-dev-pii-key'
    );
  }
}

function normalizeBusyUntil(raw?: string) {
  const value = String(raw || '').trim();
  if (!value) return undefined;
  const compact = value.replace(/-/g, '');
  if (/^\d{8}$/.test(compact)) {
    return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return value;
}

function sourcePostId(externalId: string) {
  const match = String(externalId).match(/:(\d+)$/);
  return match?.[1];
}

function pick(row: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    if (row[key] != null && String(row[key]).trim() !== '') return row[key];
  }
  return undefined;
}

function firstColumn(columns: string[], candidates: string[]) {
  return candidates.find((candidate) => columns.includes(candidate));
}

function ticketBelongsToActor(
  row: Record<string, unknown>,
  actor: ServiceRequestActor,
) {
  const actorIds = new Set(
    [actor.userId, actor.parentTenantId].filter(Boolean).map(String),
  );
  const ownerValue = pick(row, [
    'tenant_external_id',
    'owner_external_id',
    'pass_user_id',
    'requester_external_id',
    'tenant_id',
    'owner_id',
    'requester_id',
    'created_by',
  ]);
  if (ownerValue != null && actorIds.has(String(ownerValue))) return true;

  const actorEmail = String(actor.email || '')
    .trim()
    .toLowerCase();
  const requestEmail = String(
    pick(row, ['requester_email', 'user_email', 'author_email', 'email']) || '',
  )
    .trim()
    .toLowerCase();
  return !!actorEmail && actorEmail === requestEmail;
}

function isSiteBusinessCenterCode(code?: string) {
  return /tf[_-]?business[_-]?center/i.test(String(code || ''));
}

export function normalizeBusinessCenterName(value?: string) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/^(бц|бизнес[-\s]?центр|business\s*center|bc)\s+/i, '')
    .replace(/[\s_]+/g, ' ')
    .trim();
}

function normName(value?: string) {
  return normalizeBusinessCenterName(value);
}

function ident(name: string) {
  return `\`${String(name).replace(/`/g, '')}\``;
}

function tableName(prefix: string, suffix: string) {
  const name = String(suffix || '').trim();
  if (!name) return `${prefix}`;
  if (name.startsWith(prefix)) return name;
  return `${prefix}${name.replace(/^_/, '')}`;
}

function dateWithOffset(offsetDays: number | null): string | null {
  if (offsetDays === null) return null;
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function officeNumber(
  roomNumber?: string,
  title?: string,
  fallback?: string,
): string {
  const direct = str(roomNumber);
  if (direct) return direct;
  const fromTitle = String(title || '').match(
    /(?:офис|№|#|-)\s*([0-9A-Za-zА-Яа-я/-]+)/i,
  );
  if (fromTitle?.[1]) return fromTitle[1];
  return str(title) || fallback || '';
}

function areaFromBadge(value?: string): number | undefined {
  const match = String(value || '')
    .replace(/\s/g, '')
    .match(/(\d+(?:[.,]\d+)?)\s*м/i);
  if (!match) return undefined;
  return num(match[1].replace(',', '.'));
}

function str(value: unknown): string | undefined {
  if (value == null) return undefined;
  const out = String(value).trim();
  return out || undefined;
}

function num(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function plainRow(row: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (Buffer.isBuffer(value)) out[key] = value.toString('utf8');
    else if (value instanceof Date) out[key] = value.toISOString();
    else out[key] = value;
  }
  return out;
}
