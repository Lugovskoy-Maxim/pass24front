import { TENANT_FAQ, TENANT_GUIDES } from './tenant-help-updates';
import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  AppSettings,
  AppSettingsDocument,
} from '../schemas/app-settings.schema';
import {
  MSTYLE_BRAND_DEFAULTS,
  isLegacyBrandSettings,
} from '../brand/brand-defaults';
import {
  normalizeBlockedEmailDomains,
  resolveBlockedEmailDomains,
} from '../common/email-policy';
import {
  DEFAULT_FAQ_ITEMS,
  NormalizedFaqItem,
  normalizeFaqItems,
} from './faq-defaults';
import {
  DEFAULT_GUIDE_SECTIONS,
  NormalizedGuideSection,
  normalizeGuideSections,
} from './guide-defaults';
import { deepMergeUiLabels, UiLabels } from './ui-labels.defaults';
import {
  findManualTestIdentity,
  MANUAL_TEST_DEFAULT_DELIVERY_EMAIL,
} from '../integrations/mstyle-v2/mstyle-v2.manual-test-profiles';

/** Единственный документ настроек сайта в app_settings. */
const SETTINGS_KEY = 'global';
const MAX_ICON_LENGTH = 120_000;

/**
 * DTO настроек для admin + публичного /config.
 * faqItems / helpGuideSections — контент кнопки «Помощь» на фронте.
 */
export interface SiteSettingsDto {
  siteName: string;
  /** Версия UI (v.DDMMYY). Пустая строка — фронт использует дату сборки. */
  appVersion: string;
  siteIcon: string;
  siteIconLight: string;
  siteIconDark: string;
  siteTagline: string;
  sitePhone: string;
  siteEmail: string;
  brandMarkType: string;
  brandMarkText: string;
  brandShowName: boolean;
  brandNameBeforeMark: boolean;
  uiIconSelectChevron: string;
  themePrimary: string;
  themePrimaryHover: string;
  uiLabels: UiLabels;
  smsRegistrationEnabled: boolean;
  smsRegistrationDisabledMessage: string;
  smsRegistrationCodeText: string;
  /** Запрещённые домены email при регистрации (редактируется в админке). */
  blockedEmailDomains: string[];
  /** Кому слать письмо о новой заявке на регистрацию (ручной список). */
  registrationNotifyEmails: string[];
  /** Staff user ids — тоже уведомляем на их email. */
  registrationNotifyUserIds: string[];
  /** Показывать плавающую кнопку «Помощь». */
  helpButtonEnabled: boolean;
  tenantServiceRequestsEnabled: boolean;
  faqItems: NormalizedFaqItem[];
  helpGuideSections: NormalizedGuideSection[];
}

/**
 * Бренд, контакты, SMS-тексты, FAQ и инструкции помощи.
 * Хранение: app_settings (операционная БД pass24).
 * Публичный срез — AppConfigService.getPublicConfig().
 *
 * update() принимает «сырые» faq/guide (id optional) и нормализует
 * через normalizeFaqItems / normalizeGuideSections — иначе TS/DTO optional id ломает build.
 */
@Injectable()
export class SiteSettingsService implements OnModuleInit {
  constructor(
    @InjectModel(AppSettings.name)
    private appSettingsModel: Model<AppSettingsDocument>,
  ) {}

  async onModuleInit() {
    await this.ensureDefaults();
  }

  /** Первый запуск или миграция с LEGACY бренда PASS24 → M-STYLE defaults. */
  async ensureDefaults() {
    const existing = await this.appSettingsModel.findOne({ key: SETTINGS_KEY });
    if (!existing) {
      await this.appSettingsModel.create({
        key: SETTINGS_KEY,
        ...MSTYLE_BRAND_DEFAULTS,
      });
      return;
    }

    if (isLegacyBrandSettings(existing)) {
      await this.appSettingsModel.updateOne(
        { key: SETTINGS_KEY },
        { $set: { ...MSTYLE_BRAND_DEFAULTS } },
      );
      return;
    }

    if ((existing.tenantHelpVersion || 0) < 1) {
      const faq = normalizeFaqItems(existing.faqItems);
      const guides = normalizeGuideSections(existing.helpGuideSections);
      await this.appSettingsModel.updateOne(
        { key: SETTINGS_KEY, tenantHelpVersion: { $ne: 1 } },
        {
          $set: {
            faqItems: [
              ...faq,
              ...TENANT_FAQ.filter(
                (item) => !faq.some((row) => row.id === item.id),
              ),
            ],
            helpGuideSections: [
              ...guides,
              ...TENANT_GUIDES.filter(
                (item) => !guides.some((row) => row.id === item.id),
              ),
            ],
            tenantHelpVersion: 1,
          },
        },
      );
    }
  }

  async get(): Promise<SiteSettingsDto> {
    const doc = await this.appSettingsModel
      .findOne({ key: SETTINGS_KEY })
      .lean();
    return this.map(doc);
  }

  async getMstyleMockResponsesEnabled(
    environmentDefault: boolean,
  ): Promise<{ enabled: boolean; overridden: boolean }> {
    const doc = await this.appSettingsModel
      .findOne({ key: SETTINGS_KEY })
      .select({ mstyleMockResponsesEnabled: 1 })
      .lean();
    const value = doc?.mstyleMockResponsesEnabled;
    return {
      enabled: typeof value === 'boolean' ? value : environmentDefault,
      overridden: typeof value === 'boolean',
    };
  }

  async setMstyleMockResponsesEnabled(enabled: boolean): Promise<boolean> {
    await this.appSettingsModel.updateOne(
      { key: SETTINGS_KEY },
      { $set: { mstyleMockResponsesEnabled: !!enabled } },
      { upsert: true },
    );
    return !!enabled;
  }

  async getMstyleManualTestingSettings() {
    const doc = await this.appSettingsModel
      .findOne({ key: SETTINGS_KEY })
      .select({
        mstyleManualTestingEnabled: 1,
        mstyleManualTestingDeliveryEmail: 1,
        mstyleManualTestingExpiresAt: 1,
      })
      .lean();
    const expiresAt = doc?.mstyleManualTestingExpiresAt
      ? new Date(doc.mstyleManualTestingExpiresAt)
      : null;
    const enabled =
      doc?.mstyleManualTestingEnabled === true &&
      !!expiresAt &&
      expiresAt.getTime() > Date.now();
    return {
      enabled,
      deliveryEmail:
        doc?.mstyleManualTestingDeliveryEmail?.trim().toLowerCase() ||
        MANUAL_TEST_DEFAULT_DELIVERY_EMAIL,
      expiresAt: expiresAt?.toISOString() || null,
    };
  }

  async setMstyleManualTestingSettings(input: {
    enabled: boolean;
    deliveryEmail: string;
    expiresInHours?: number;
  }) {
    const deliveryEmail = input.deliveryEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(deliveryEmail)) {
      throw new BadRequestException('Укажите корректную почту');
    }
    const expiresAt = input.enabled
      ? new Date(
          Date.now() +
            Math.min(168, Math.max(1, input.expiresInHours || 24)) * 3_600_000,
        )
      : null;
    await this.appSettingsModel.updateOne(
      { key: SETTINGS_KEY },
      {
        $set: {
          mstyleManualTestingEnabled: !!input.enabled,
          mstyleManualTestingDeliveryEmail: deliveryEmail,
          mstyleManualTestingExpiresAt: expiresAt,
        },
      },
      { upsert: true },
    );
    return {
      enabled: !!input.enabled,
      deliveryEmail,
      expiresAt: expiresAt?.toISOString() || null,
    };
  }

  async resolveManualTestContact(type: 'email' | 'phone', value: string) {
    const identity = findManualTestIdentity(type, value);
    if (!identity) return null;
    const settings = await this.getMstyleManualTestingSettings();
    return { ...settings, identity };
  }

  async update(data: {
    siteName?: string;
    appVersion?: string;
    siteIcon?: string;
    siteIconLight?: string;
    siteIconDark?: string;
    siteTagline?: string;
    sitePhone?: string;
    siteEmail?: string;
    brandMarkType?: string;
    brandMarkText?: string;
    brandShowName?: boolean;
    brandNameBeforeMark?: boolean;
    uiIconSelectChevron?: string;
    themePrimary?: string;
    themePrimaryHover?: string;
    uiLabels?: Record<string, unknown>;
    smsRegistrationEnabled?: boolean;
    smsRegistrationDisabledMessage?: string;
    smsRegistrationCodeText?: string;
    blockedEmailDomains?: string[];
    registrationNotifyEmails?: string[];
    registrationNotifyUserIds?: string[];
    helpButtonEnabled?: boolean;
    tenantServiceRequestsEnabled?: boolean;
    /** Сырой список из DTO — id опционален, нормализуется внутри */
    faqItems?: Array<{ id?: string; question?: string; answer?: string }>;
    helpGuideSections?: Array<{
      id?: string;
      title?: string;
      steps?: string[];
      paragraphs?: string[];
    }>;
  }): Promise<SiteSettingsDto> {
    for (const field of [
      'siteIcon',
      'siteIconLight',
      'siteIconDark',
    ] as const) {
      const value = data[field];
      if (value !== undefined && value.length > MAX_ICON_LENGTH) {
        throw new BadRequestException(
          'Иконка слишком большая. Загрузите файл до 80 КБ.',
        );
      }
    }

    const update: Partial<AppSettings> = {};
    if (data.siteName !== undefined)
      update.siteName = data.siteName.trim() || MSTYLE_BRAND_DEFAULTS.siteName;
    if (data.appVersion !== undefined) {
      // Пустая строка допустима — сброс на версию сборки фронта
      update.appVersion = data.appVersion.trim().slice(0, 32);
    }
    if (data.siteIcon !== undefined) update.siteIcon = data.siteIcon.trim();
    if (data.siteIconLight !== undefined) {
      update.siteIconLight = data.siteIconLight.trim();
      update.siteIcon = data.siteIconLight.trim();
    }
    if (data.siteIconDark !== undefined)
      update.siteIconDark = data.siteIconDark.trim();
    if (data.siteTagline !== undefined)
      update.siteTagline = data.siteTagline.trim();
    if (data.sitePhone !== undefined) update.sitePhone = data.sitePhone.trim();
    if (data.siteEmail !== undefined) update.siteEmail = data.siteEmail.trim();
    if (data.brandMarkType !== undefined) {
      update.brandMarkType = data.brandMarkType === 'text' ? 'text' : 'image';
    }
    if (data.brandMarkText !== undefined) {
      update.brandMarkText =
        data.brandMarkText.trim().slice(0, 8) ||
        MSTYLE_BRAND_DEFAULTS.brandMarkText;
    }
    if (data.brandShowName !== undefined)
      update.brandShowName = !!data.brandShowName;
    if (data.brandNameBeforeMark !== undefined)
      update.brandNameBeforeMark = !!data.brandNameBeforeMark;
    if (data.uiIconSelectChevron !== undefined) {
      update.uiIconSelectChevron =
        data.uiIconSelectChevron.trim() ||
        MSTYLE_BRAND_DEFAULTS.uiIconSelectChevron;
    }
    if (data.themePrimary !== undefined) {
      update.themePrimary = this.normalizeHexColor(
        data.themePrimary,
        MSTYLE_BRAND_DEFAULTS.themePrimary,
      );
    }
    if (data.themePrimaryHover !== undefined) {
      update.themePrimaryHover = this.normalizeHexColor(
        data.themePrimaryHover,
        MSTYLE_BRAND_DEFAULTS.themePrimaryHover,
      );
    }
    if (data.uiLabels !== undefined) {
      update.uiLabels = deepMergeUiLabels(data.uiLabels);
    }
    if (data.smsRegistrationEnabled !== undefined) {
      update.smsRegistrationEnabled = !!data.smsRegistrationEnabled;
    }
    if (data.smsRegistrationDisabledMessage !== undefined) {
      const message = data.smsRegistrationDisabledMessage.trim();
      update.smsRegistrationDisabledMessage =
        message || MSTYLE_BRAND_DEFAULTS.smsRegistrationDisabledMessage;
    }
    if (data.smsRegistrationCodeText !== undefined) {
      const text = data.smsRegistrationCodeText.trim();
      update.smsRegistrationCodeText = text.includes('{code}')
        ? text
        : MSTYLE_BRAND_DEFAULTS.smsRegistrationCodeText;
    }
    if (data.blockedEmailDomains !== undefined) {
      // Пустой массив допустим: только проверка зоны .ru, без списка free-mail
      update.blockedEmailDomains = normalizeBlockedEmailDomains(
        data.blockedEmailDomains,
      );
    }
    if (data.registrationNotifyEmails !== undefined) {
      update.registrationNotifyEmails = this.normalizeEmailList(
        data.registrationNotifyEmails,
      );
    }
    if (data.registrationNotifyUserIds !== undefined) {
      update.registrationNotifyUserIds = [
        ...new Set(
          (data.registrationNotifyUserIds || [])
            .map((id) => (id || '').trim())
            .filter((id) => !!id && /^[a-fA-F0-9]{24}$/.test(id)),
        ),
      ].slice(0, 50);
    }
    if (data.helpButtonEnabled !== undefined) {
      update.helpButtonEnabled = !!data.helpButtonEnabled;
    }
    if (data.tenantServiceRequestsEnabled !== undefined) {
      update.tenantServiceRequestsEnabled = data.tenantServiceRequestsEnabled;
    }
    if (data.faqItems !== undefined) {
      update.faqItems = normalizeFaqItems(data.faqItems);
    }
    if (data.helpGuideSections !== undefined) {
      update.helpGuideSections = normalizeGuideSections(data.helpGuideSections);
    }

    const doc = await this.appSettingsModel
      .findOneAndUpdate(
        { key: SETTINGS_KEY },
        { $set: update },
        { returnDocument: 'after', upsert: true },
      )
      .lean();

    return this.map(doc);
  }

  private map(doc?: Partial<AppSettings> | null): SiteSettingsDto {
    const legacyIcon = doc?.siteIcon?.trim() || '';
    const siteIconLight =
      doc?.siteIconLight?.trim() ||
      legacyIcon ||
      MSTYLE_BRAND_DEFAULTS.siteIconLight;
    const siteIconDark =
      doc?.siteIconDark?.trim() ||
      legacyIcon ||
      MSTYLE_BRAND_DEFAULTS.siteIconDark;

    return {
      siteName: doc?.siteName?.trim() || MSTYLE_BRAND_DEFAULTS.siteName,
      appVersion: (doc?.appVersion ?? '').toString().trim().slice(0, 32),
      siteIcon: siteIconLight,
      siteIconLight,
      siteIconDark,
      siteTagline:
        doc?.siteTagline?.trim() || MSTYLE_BRAND_DEFAULTS.siteTagline,
      sitePhone: doc?.sitePhone?.trim() || MSTYLE_BRAND_DEFAULTS.sitePhone,
      siteEmail: doc?.siteEmail?.trim() || MSTYLE_BRAND_DEFAULTS.siteEmail,
      brandMarkType: doc?.brandMarkType === 'text' ? 'text' : 'image',
      brandMarkText:
        doc?.brandMarkText?.trim() || MSTYLE_BRAND_DEFAULTS.brandMarkText,
      brandShowName: doc?.brandShowName !== false,
      brandNameBeforeMark: doc?.brandNameBeforeMark !== false,
      uiIconSelectChevron:
        doc?.uiIconSelectChevron?.trim() ||
        MSTYLE_BRAND_DEFAULTS.uiIconSelectChevron,
      themePrimary: this.normalizeHexColor(
        doc?.themePrimary,
        MSTYLE_BRAND_DEFAULTS.themePrimary,
      ),
      themePrimaryHover: this.normalizeHexColor(
        doc?.themePrimaryHover,
        MSTYLE_BRAND_DEFAULTS.themePrimaryHover,
      ),
      uiLabels: deepMergeUiLabels(doc?.uiLabels),
      smsRegistrationEnabled: doc?.smsRegistrationEnabled !== false,
      smsRegistrationDisabledMessage:
        doc?.smsRegistrationDisabledMessage?.trim() ||
        MSTYLE_BRAND_DEFAULTS.smsRegistrationDisabledMessage,
      smsRegistrationCodeText: doc?.smsRegistrationCodeText
        ?.trim()
        ?.includes('{code}')
        ? doc.smsRegistrationCodeText.trim()
        : MSTYLE_BRAND_DEFAULTS.smsRegistrationCodeText,
      blockedEmailDomains: resolveBlockedEmailDomains(
        // undefined field → defaults; explicit [] stays empty
        Array.isArray(doc?.blockedEmailDomains)
          ? doc.blockedEmailDomains
          : undefined,
      ),
      registrationNotifyEmails: this.normalizeEmailList(
        doc?.registrationNotifyEmails || [],
      ),
      registrationNotifyUserIds: Array.isArray(doc?.registrationNotifyUserIds)
        ? doc.registrationNotifyUserIds.map(String).filter(Boolean).slice(0, 50)
        : [],
      helpButtonEnabled: doc?.helpButtonEnabled !== false,
      tenantServiceRequestsEnabled: doc?.tenantServiceRequestsEnabled === true,
      faqItems: normalizeFaqItems(
        doc?.faqItems?.length ? doc.faqItems : DEFAULT_FAQ_ITEMS,
      ),
      helpGuideSections: normalizeGuideSections(
        doc?.helpGuideSections?.length
          ? doc.helpGuideSections
          : DEFAULT_GUIDE_SECTIONS,
      ),
    };
  }

  private normalizeHexColor(
    value: string | undefined,
    fallback: string,
  ): string {
    const trimmed = value?.trim() || '';
    return /^#[0-9A-Fa-f]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
  }

  private normalizeEmailList(raw: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw || []) {
      const e = (item || '').trim().toLowerCase();
      if (!e || !e.includes('@') || seen.has(e)) continue;
      seen.add(e);
      out.push(e);
      if (out.length >= 50) break;
    }
    return out;
  }
}
