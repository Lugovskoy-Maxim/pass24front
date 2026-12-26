import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AppSettingsDocument = HydratedDocument<AppSettings>;

@Schema({ timestamps: true, collection: 'app_settings' })
export class AppSettings {
  @Prop({ required: true, unique: true, default: 'global' })
  key: string;

  @Prop({ default: 'M-STYLE' })
  siteName: string;

  /** Версия сайта для UI (например v.220726). Пусто — fallback на дату сборки фронта. */
  @Prop({ default: '' })
  appVersion: string;

  @Prop({ default: '/brand/mstyle-logo-light.svg' })
  siteIcon: string;

  /** Логотип для светлой темы (тёмный знак на светлом фоне) */
  @Prop({ default: '/brand/mstyle-logo-light.svg' })
  siteIconLight: string;

  /** Логотип для тёмной темы (светлый знак на тёмном фоне) */
  @Prop({ default: '/brand/mstyle-logo.svg' })
  siteIconDark: string;

  @Prop({ default: 'Пропуска для арендаторов бизнес-центра' })
  siteTagline: string;

  @Prop({ default: '+7 495 663-00-00' })
  sitePhone: string;

  @Prop({ default: 'renta@mstyle.ru' })
  siteEmail: string;

  /** image — картинка (siteIcon), text — текстовый знак (brandMarkText) */
  @Prop({ default: 'image' })
  brandMarkType: string;

  @Prop({ default: 'M' })
  brandMarkText: string;

  @Prop({ default: true })
  brandShowName: boolean;

  @Prop({ default: true })
  brandNameBeforeMark: boolean;

  /** Имя иконки Lucide для выпадающих списков */
  @Prop({ default: 'chevron-down' })
  uiIconSelectChevron: string;

  @Prop({ default: '#eb711c' })
  themePrimary: string;

  @Prop({ default: '#d55700' })
  themePrimaryHover: string;

  @Prop({ type: Object, default: {} })
  uiLabels: Record<string, unknown>;

  /**
   * Явное переопределение mock-ответов Mstyle v2 из админки.
   * undefined — использовать безопасный default окружения.
   */
  @Prop({ type: Boolean, default: undefined })
  mstyleMockResponsesEnabled?: boolean;

  @Prop({ type: Boolean, default: false })
  mstyleManualTestingEnabled?: boolean;

  @Prop({ lowercase: true, trim: true, default: 'ninzak@ya.ru' })
  mstyleManualTestingDeliveryEmail?: string;

  @Prop({ type: Date, default: null })
  mstyleManualTestingExpiresAt?: Date | null;

  /** Регистрация арендаторов по SMS (код на телефон) */
  @Prop({ default: true })
  smsRegistrationEnabled: boolean;

  @Prop({ default: 'Скоро функция будет работать' })
  smsRegistrationDisabledMessage: string;

  @Prop({
    default: 'Код подтверждения регистрации: {code}. Действует 15 минут.',
  })
  smsRegistrationCodeText: string;

  /**
   * Запрещённые email-домены при регистрации (gmail.com, outlook.com…).
   * null/отсутствует — дефолтный список; [] — без доп. блокировок (остаётся проверка зоны .ru).
   */
  @Prop({ type: [String], default: undefined })
  blockedEmailDomains?: string[];

  /**
   * Email для уведомлений о новых заявках на регистрацию арендаторов.
   * Ручной список + emails staff (см. registrationNotifyUserIds).
   */
  @Prop({ type: [String], default: [] })
  registrationNotifyEmails?: string[];

  /** Staff (admin/security/bc_admin), которых тоже уведомляем по их email. */
  @Prop({ type: [String], default: [] })
  registrationNotifyUserIds?: string[];

  /** Показывать плавающую кнопку «Помощь» на фронте */
  @Prop({ default: true })
  helpButtonEnabled: boolean;

  /** Приём обращений арендаторов включается администратором после доработки. */
  @Prop({ default: false })
  tenantServiceRequestsEnabled: boolean;

  /** Вопросы и ответы для панели помощи */
  @Prop({
    type: [
      {
        id: { type: String },
        question: { type: String },
        answer: { type: String },
      },
    ],
    default: [],
  })
  faqItems: Array<{ id: string; question: string; answer: string }>;

  @Prop({ type: Number, default: 0 })
  tenantHelpVersion?: number;

  /** Разделы инструкций для панели помощи */
  @Prop({
    type: [
      {
        id: { type: String },
        title: { type: String },
        steps: { type: [String], default: [] },
        paragraphs: { type: [String], default: [] },
      },
    ],
    default: [],
  })
  helpGuideSections: Array<{
    id: string;
    title: string;
    steps: string[];
    paragraphs: string[];
  }>;

  /** Read-only MySQL сайта (офисы / заявки). Пароль — encrypted blob. */
  @Prop({ type: Object, default: {} })
  siteMysql?: {
    history?: { at: string; status: string }[];
    enabled?: boolean;
    host?: string;
    port?: number;
    database?: string;
    user?: string;
    passwordEnc?: {
      keyVersion: number;
      iv: string;
      tag: string;
      ciphertext: string;
    };
    tablePrefix?: string;
    roomPostType?: string;
    roomNumberMeta?: string;
    floorMeta?: string;
    areaMeta?: string;
    badgeMeta?: string;
    availabilityMeta?: string;
    officeFormatMeta?: string;
    companyMeta?: string;
    roomStatusMeta?: string;
    businessCenterTaxonomy?: string;
    roomTypeTaxonomy?: string;
    serviceRequestsTable?: string;
    serviceRequestMessagesTable?: string;
    servicesTable?: string;
    writeEnabled?: boolean;
    autoSyncEnabled?: boolean;
    autoSyncIntervalSec?: number;
    autoSyncSchedule?: 'daily' | 'interval';
    autoSyncTime?: string;
    autoSyncLastDate?: string;
    autoSyncLeaseUntil?: Date;
    autoSyncLease?: string;
    autoSyncRetryAt?: Date;
    lastSyncAt?: string;
    lastSyncResult?: { updated: number; skipped: number; total: number };
    lastSyncError?: string;
    autoApply?: boolean;
    lastFingerprint?: string;
    lastCheckedAt?: string;
    lastChangedAt?: string;
    pendingChanges?: boolean;
  };
}

export const AppSettingsSchema = SchemaFactory.createForClass(AppSettings);
