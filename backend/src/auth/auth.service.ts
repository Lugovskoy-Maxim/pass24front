import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { resolvePersonName, splitFullName } from '../common/person-name';
import {
  mapProfileChangeRequest,
  profileFieldsEqual,
} from '../common/profile-change';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { AccessConfigService } from '../access/access-config.service';
import {
  BUILTIN_EMPLOYEE_ROLE,
  BUILTIN_EMPLOYEE_ROLE_LABELS,
} from '../access/access.constants';
import { AuditService } from '../audit/audit.service';
import { AUTH_CONNECTION } from '../database/auth-database.constants';
import { MailService } from '../mail/mail.service';
import { SmsService } from '../sms/sms.service';
import { generateOtpCode } from '../common/otp-code';
import { normalizeRuMobilePhone } from '../common/phone';
import {
  isAllowedRegistrationEmail,
  REGISTRATION_EMAIL_POLICY_MESSAGE,
} from '../common/email-policy';
import {
  Office,
  OfficeDocument,
  Pass,
  PassDocument,
  Property,
  PropertyDocument,
  RegistrationPending,
  RegistrationPendingDocument,
  User,
  UserDocument,
} from '../schemas';
import { parseClosedWeekdays } from '../common/bookable-visit-dates';
import { resolveTenantOwnerId } from '../common/tenant-owner';
import { officeAssignedToQuery } from '../common/office-tenants';
import { AcceptInviteDto } from './dto/accept-invite.dto';
import { ConfirmEmailVerifyDto } from './dto/confirm-email-verify.dto';
import { ConfirmPasswordResetDto } from './dto/confirm-password-reset.dto';
import { ConfirmRegistrationDto } from './dto/confirm-registration.dto';
import { CreateTenantEmployeeDto } from './dto/create-tenant-employee.dto';
import {
  applyUserIdentityDefaults,
  defaultProfileType,
  deriveIdentityStatus,
  identityView,
  normalizeLegalForm,
  resolveEmployeeLimit,
} from '../common/pass-identity';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { RequestPasswordResetDto } from './dto/request-password-reset.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import {
  DEV_TEST_ACCOUNTS,
  DEV_TEST_ACCOUNT_EMAILS,
} from '../database/dev-test-accounts';
import { SiteSettingsService } from '../site-settings/site-settings.service';
import { OfficeServicesService } from '../office-services/office-services.service';

/** Антиспам: SMS OTP регистрации — не чаще 1 раза за интервал. */
const SMS_RESEND_INTERVAL_MS = 2 * 60 * 1000;
/** Антиспам для email OTP (сброс пароля, verify email, resend invite). */
const EMAIL_CODE_RESEND_INTERVAL_MS = 5 * 60 * 1000;
/** TTL одноразовых кодов (регистрация / reset / verify). */
const CODE_TTL_MS = 15 * 60 * 1000;
/** Срок жизни ссылки-приглашения сотрудника. */
const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
const INVITE_TTL_HOURS = 72;

/**
 * Идентичность: login, регистрация (email/SMS), password reset, email verify,
 * CRUD сотрудников арендатора, профиль.
 *
 * User / RegistrationPending — AUTH_CONNECTION (pass24_auth).
 * Office / Property / Pass — default connection (pass24).
 *
 * Модель арендатора:
 * - role=tenant, без parentTenantId → владелец компании
 * - parentTenantId → сотрудник (роль tenant_employee)
 * После register/confirm пользователь isActive=false до одобрения админом.
 */
@Injectable()
export class AuthService {
  constructor(
    @InjectModel(User.name, AUTH_CONNECTION)
    private userModel: Model<UserDocument>,
    @InjectModel(RegistrationPending.name, AUTH_CONNECTION)
    private pendingModel: Model<RegistrationPendingDocument>,
    @InjectModel(Office.name) private officeModel: Model<OfficeDocument>,
    @InjectModel(Property.name) private propertyModel: Model<PropertyDocument>,
    /** Нужен для переназначения пропусков при удалении сотрудника. */
    @InjectModel(Pass.name) private passModel: Model<PassDocument>,
    private jwtService: JwtService,
    private accessConfigService: AccessConfigService,
    private auditService: AuditService,
    private mailService: MailService,
    private smsService: SmsService,
    private siteSettingsService: SiteSettingsService,
    private officeServices: OfficeServicesService,
  ) {}

  /**
   * Шаг 1 регистрации: pending + OTP.
   * phone → SMS Aero Mobile ID (SIM-PUSH / SMS); email → код на почту.
   * passwordConfirm обязателен; rate-limit SMS/MA по lastCodeSentAt.
   */
  async requestRegistrationCode(dto: RegisterDto) {
    if (dto.password !== dto.passwordConfirm) {
      throw new BadRequestException('Пароли не совпадают');
    }

    const email = dto.email?.toLowerCase().trim() || undefined;
    const phone = normalizeRuMobilePhone(dto.phone);
    const channel = this.resolveVerificationChannel(dto, email, phone);

    if (channel === 'email' && !email) {
      throw new BadRequestException('Укажите email для подтверждения');
    }
    if (channel === 'phone' && !phone) {
      throw new BadRequestException(
        'Укажите номер телефона в формате +79XXXXXXXXX',
      );
    }
    const siteSettings = await this.siteSettingsService.get();
    // Email (основной или доп. при SMS): зона .ru + список запрещённых доменов из админки
    if (
      email &&
      !isAllowedRegistrationEmail(email, {
        blockedDomains: siteSettings.blockedEmailDomains,
      })
    ) {
      throw new BadRequestException(REGISTRATION_EMAIL_POLICY_MESSAGE);
    }
    if (channel === 'phone') {
      if (!siteSettings.smsRegistrationEnabled) {
        throw new BadRequestException(
          siteSettings.smsRegistrationDisabledMessage,
        );
      }
    }

    if (email) {
      const existingEmail = await this.findUserByEmail(email);
      if (existingEmail) {
        throw new ConflictException(
          'Пользователь с таким email уже существует',
        );
      }
    }
    if (phone) {
      const existingPhone = await this.findUserByPhone(phone);
      if (existingPhone) {
        throw new ConflictException(
          'Пользователь с таким телефоном уже существует',
        );
      }
    }

    let personName;
    try {
      personName = resolvePersonName(dto);
    } catch {
      throw new BadRequestException('Укажите фамилию и имя');
    }

    const pendingKey = channel === 'phone' ? { phone } : { email };
    const existingPending = await this.pendingModel.findOne(pendingKey).lean();

    let retryAfterSeconds = 0;
    const reuseMobileSession =
      channel === 'phone' &&
      !!existingPending?.mobileIdRequestId &&
      existingPending.expiresAt.getTime() > Date.now() &&
      existingPending.lastCodeSentAt &&
      (retryAfterSeconds = this.getRetryAfterSeconds(
        existingPending.lastCodeSentAt,
        SMS_RESEND_INTERVAL_MS,
      )) > 0;

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CODE_TTL_MS);

    const pendingData: Record<string, unknown> = {
      verificationChannel: channel,
      expiresAt: reuseMobileSession ? existingPending.expiresAt : expiresAt,
      lastCodeSentAt: reuseMobileSession ? existingPending.lastCodeSentAt : now,
      password: passwordHash,
      fullName: personName.fullName,
      lastName: personName.lastName,
      firstName: personName.firstName,
      middleName: personName.middleName,
      birthDate: dto.birthDate?.trim() || undefined,
      company: dto.company?.trim() || '',
    };
    if (email) pendingData.email = email;
    if (phone) pendingData.phone = phone;

    let unset: Record<string, 1>;
    if (channel === 'phone') {
      if (reuseMobileSession) {
        // Форма могла быть закрыта или сброшена. Возвращаем действующую серверную
        // сессию, обновляя регистрационные данные, но не отправляя второй push.
        pendingData.mobileIdRequestId = existingPending.mobileIdRequestId;
        if (existingPending.mobileIdAuthType) {
          pendingData.mobileIdAuthType = existingPending.mobileIdAuthType;
        }
      } else {
        // Mobile ID: код генерирует SMS Aero (SIM-PUSH → SMS OTP)
        const mid = await this.smsService.startMobileAuth(phone!);
        pendingData.mobileIdRequestId = mid.requestId;
        if (mid.authType) pendingData.mobileIdAuthType = mid.authType;
        retryAfterSeconds = Math.floor(SMS_RESEND_INTERVAL_MS / 1000);
      }
      unset = { codeHash: 1 };
    } else {
      const code = generateOtpCode();
      pendingData.codeHash = await bcrypt.hash(code, 10);
      await this.mailService.sendRegistrationCode(email!, code);
      unset = { mobileIdRequestId: 1, mobileIdAuthType: 1 };
    }

    const pending = await this.pendingModel.findOneAndUpdate(
      pendingKey,
      { $set: pendingData, $unset: unset },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );

    return {
      verificationRequired: true,
      verificationChannel: channel,
      message:
        channel === 'phone'
          ? reuseMobileSession
            ? `Продолжаем ранее начатое подтверждение номера ${phone}`
            : `Запрос подтверждения отправлен на ${phone} (мобильная авторизация)`
          : `Код подтверждения отправлен на ${email}`,
      expiresInMinutes: 15,
      retryAfterSeconds: channel === 'phone' ? retryAfterSeconds : 0,
      registrationId: channel === 'phone' ? String(pending._id) : undefined,
    };
  }

  async getRegistrationStatus(registrationId: string) {
    if (!Types.ObjectId.isValid(registrationId)) {
      throw new BadRequestException('Некорректный идентификатор регистрации');
    }

    const pending = await this.pendingModel
      .findById(registrationId)
      .select('+password')
      .lean();

    if (!pending || pending.verificationChannel !== 'phone' || !pending.phone) {
      throw new NotFoundException(
        'Запрос регистрации не найден или уже завершён',
      );
    }
    if (pending.expiresAt.getTime() < Date.now()) {
      await this.pendingModel.deleteOne({ _id: pending._id });
      return {
        status: 'expired' as const,
        message: 'Время подтверждения истекло',
      };
    }
    if (!pending.mobileIdRequestId) {
      throw new BadRequestException('Сессия мобильной авторизации не найдена');
    }

    const verified = await this.smsService.isMobileAuthVerified(
      pending.mobileIdRequestId,
    );
    if (!verified) {
      return { status: 'waiting' as const };
    }

    const result = await this.confirmRegistration({
      phone: pending.phone,
      // confirmRegistration сначала повторно проверяет статус Mobile ID;
      // код при подтверждённом SIM-PUSH не используется.
      code: '0000',
    });
    return { status: 'confirmed' as const, ...result };
  }

  async confirmRegistration(dto: ConfirmRegistrationDto) {
    const email = dto.email?.toLowerCase().trim() || undefined;
    const phone = normalizeRuMobilePhone(dto.phone);
    if (!email && !phone) {
      throw new BadRequestException('Укажите email или телефон');
    }

    const pendingFilter = phone ? { phone } : { email };
    const pending = await this.pendingModel
      .findOne(pendingFilter)
      .select('+codeHash +password')
      .lean();

    if (!pending) {
      throw new BadRequestException(
        'Код не найден. Запросите новый код регистрации.',
      );
    }

    if (pending.expiresAt.getTime() < Date.now()) {
      await this.pendingModel.deleteOne(pendingFilter);
      throw new BadRequestException(
        'Код истёк. Запросите новый код регистрации.',
      );
    }

    if (pending.verificationChannel === 'phone') {
      const requestId = pending.mobileIdRequestId;
      if (!requestId) {
        throw new BadRequestException(
          'Сессия мобильной авторизации не найдена. Запросите код снова.',
        );
      }
      const codeOk = await this.smsService.verifyMobileAuth(
        requestId,
        dto.code,
      );
      if (!codeOk) {
        throw new BadRequestException('Неверный код подтверждения');
      }
    } else {
      if (!pending.codeHash) {
        throw new BadRequestException(
          'Код не найден. Запросите новый код регистрации.',
        );
      }
      const codeOk = await bcrypt.compare(dto.code, pending.codeHash);
      if (!codeOk) {
        throw new BadRequestException('Неверный код подтверждения');
      }
    }

    if (pending.email) {
      const emailPolicy = await this.siteSettingsService.get();
      if (
        !isAllowedRegistrationEmail(pending.email, {
          blockedDomains: emailPolicy.blockedEmailDomains,
        })
      ) {
        await this.pendingModel.deleteOne(pendingFilter);
        throw new BadRequestException(REGISTRATION_EMAIL_POLICY_MESSAGE);
      }
      const existingEmail = await this.findUserByEmail(pending.email);
      if (existingEmail) {
        await this.pendingModel.deleteOne(pendingFilter);
        throw new ConflictException(
          'Пользователь с таким email уже существует',
        );
      }
    }
    if (pending.phone) {
      const existingPhone = await this.findUserByPhone(pending.phone);
      if (existingPhone) {
        await this.pendingModel.deleteOne(pendingFilter);
        throw new ConflictException(
          'Пользователь с таким телефоном уже существует',
        );
      }
    }

    const emailVerified =
      pending.verificationChannel === 'email' && !!pending.email;

    let user: UserDocument;
    try {
      const identitySeed = applyUserIdentityDefaults({
        fullName: pending.fullName,
        company: pending.company,
        isActive: false,
        isBlocked: false,
        invitePending: false,
        role: 'tenant',
      });
      user = await this.userModel.create({
        email: pending.email || undefined,
        phone: pending.phone || undefined,
        fullName: pending.fullName,
        lastName: pending.lastName,
        firstName: pending.firstName,
        middleName: pending.middleName,
        birthDate: pending.birthDate,
        company: pending.company,
        role: 'tenant',
        password: pending.password,
        isActive: false,
        emailVerified,
        passSubject: identitySeed.passSubject,
        identityStatus: identitySeed.identityStatus,
        authVersion: 1,
        displayName: pending.fullName,
        profileType: identitySeed.profileType,
        legalForm: identitySeed.legalForm,
        privateDataComplete: false,
      } as any);
    } catch (err) {
      await this.pendingModel.deleteOne(pendingFilter);
      throw this.mapUserCreateConflict(err);
    }

    await this.pendingModel.deleteOne(pendingFilter);

    await this.auditService.log({
      action: 'user.registration_request',
      entityType: 'user',
      entityId: user._id,
      details: {
        email: user.email,
        fullName: user.fullName,
        company: user.company,
        phone: user.phone,
        verificationChannel: pending.verificationChannel,
      },
    });

    // письмо админам (ошибка SMTP не ломает регистрацию)
    void this.notifyAdminsAboutRegistration(user).catch(() => undefined);

    const offices = await this.getUserOffices(user._id.toString());
    const token = this.generateToken(user);
    return {
      pendingApproval: true,
      message: 'Профиль успешно подтверждён. Вы вошли в аккаунт.',
      user: await this.toUserDto(user, offices),
      token,
    };
  }

  /** Кому слать: manual emails + email выбранных staff. */
  private async notifyAdminsAboutRegistration(user: {
    fullName?: string;
    company?: string;
    email?: string;
    phone?: string;
  }) {
    const settings = await this.siteSettingsService.get();
    const emails = new Set<string>(
      (settings.registrationNotifyEmails || [])
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    );

    const staffIds = (settings.registrationNotifyUserIds || []).filter((id) =>
      /^[a-fA-F0-9]{24}$/.test(id),
    );
    if (staffIds.length) {
      const staff = await this.userModel
        .find({
          _id: { $in: staffIds },
          role: { $in: ['admin', 'security', 'bc_admin'] },
          isActive: { $ne: false },
          email: { $exists: true, $nin: [null, ''] },
        })
        .select('email')
        .lean();
      for (const s of staff) {
        if (s.email) emails.add(String(s.email).toLowerCase());
      }
    }

    if (!emails.size) return;

    const origin = this.mailService.getPublicAppOrigin();
    await this.mailService.sendRegistrationAdminAlert({
      to: [...emails],
      fullName: user.fullName || '',
      company: user.company || '',
      email: user.email,
      phone: user.phone,
      adminUsersUrl: `${origin}/admin/users?category=tenants&highlight=registration`,
    });
  }

  /** Сброс пароля по email. Если аккаунта нет — предлагаем contact admin (recoveryChannel). */
  async requestPasswordReset(dto: RequestPasswordResetDto) {
    const siteSettings = await this.siteSettingsService.get();
    const adminContact = {
      phone: siteSettings.sitePhone || undefined,
      email: siteSettings.siteEmail || undefined,
    };

    if (dto.phone) {
      const phone = normalizeRuMobilePhone(dto.phone);
      if (!phone) {
        throw new BadRequestException(
          'Некорректный номер телефона. Формат: +7 9XX XXX-XX-XX',
        );
      }

      const resetToken = `${Date.now().toString(36)}.${crypto.randomBytes(32).toString('hex')}`;
      const tokenHash = crypto
        .createHash('sha256')
        .update(resetToken)
        .digest('hex');
      const user = await this.findUserByPhone(phone);

      // Ответ не раскрывает, существует ли номер в системе.
      if (!user) {
        return {
          recoveryChannel: 'phone' as const,
          resetToken,
          message:
            'Если номер привязан к аккаунту, на телефон отправлен запрос подтверждения.',
          expiresInMinutes: 15,
          retryAfterSeconds: Math.floor(SMS_RESEND_INTERVAL_MS / 1000),
          contact: adminContact,
        };
      }

      const now = new Date();
      let requestId = user.passwordResetMobileIdRequestId;
      let retryAfterSeconds = user.passwordResetLastSentAt
        ? this.getRetryAfterSeconds(
            user.passwordResetLastSentAt,
            SMS_RESEND_INTERVAL_MS,
          )
        : 0;

      if (
        !requestId ||
        !user.passwordResetExpiresAt ||
        user.passwordResetExpiresAt <= now ||
        retryAfterSeconds <= 0
      ) {
        const mobileAuth = await this.smsService.startMobileAuth(phone);
        requestId = mobileAuth.requestId;
        retryAfterSeconds = Math.floor(SMS_RESEND_INTERVAL_MS / 1000);
      }

      await this.userModel.updateOne(
        { _id: user._id },
        {
          $set: {
            passwordResetTokenHash: tokenHash,
            passwordResetMobileIdRequestId: requestId,
            passwordResetExpiresAt: new Date(now.getTime() + CODE_TTL_MS),
            passwordResetLastSentAt: now,
          },
          $unset: {
            passwordResetVerifiedAt: 1,
            passwordResetCodeHash: 1,
          },
        },
      );

      return {
        recoveryChannel: 'phone' as const,
        resetToken,
        message: 'Подтвердите SIM-PUSH на телефоне. Ожидаем ответ от сервера.',
        expiresInMinutes: 15,
        retryAfterSeconds,
        contact: adminContact,
      };
    }

    if (!dto.email) {
      throw new BadRequestException('Укажите номер телефона или email');
    }
    const email = dto.email.toLowerCase().trim();
    const user = await this.userModel
      .findOne({ email })
      .select('+passwordResetCodeHash')
      .exec();

    if (!user) {
      return {
        recoveryChannel: 'admin' as const,
        message:
          'Аккаунт с таким email не найден. Восстановление по почте недоступно — свяжитесь с администратором.',
        contact: adminContact,
      };
    }

    if (!user.email) {
      return {
        recoveryChannel: 'admin' as const,
        message:
          'У этой учётной записи нет email. Восстановление пароля — через администратора.',
        contact: adminContact,
      };
    }

    if (user.passwordResetLastSentAt) {
      const retryAfterSeconds = this.getRetryAfterSeconds(
        user.passwordResetLastSentAt,
        EMAIL_CODE_RESEND_INTERVAL_MS,
      );
      if (retryAfterSeconds > 0) {
        throw new BadRequestException(
          `Повторная отправка кода возможна через ${this.formatRetryWait(retryAfterSeconds)}. Не чаще 1 раза в 5 минут.`,
        );
      }
    }

    const code = generateOtpCode();
    const codeHash = await bcrypt.hash(code, 10);
    const now = new Date();
    user.passwordResetCodeHash = codeHash;
    user.passwordResetExpiresAt = new Date(now.getTime() + CODE_TTL_MS);
    user.passwordResetLastSentAt = now;
    await user.save();

    await this.mailService.sendPasswordResetCode(email, code);

    return {
      recoveryChannel: 'email' as const,
      message: `Код восстановления отправлен на ${email}`,
      expiresInMinutes: 15,
      retryAfterSeconds: Math.floor(EMAIL_CODE_RESEND_INTERVAL_MS / 1000),
      contact: adminContact,
    };
  }

  async getPasswordResetStatus(resetToken: string) {
    const tokenHash = crypto
      .createHash('sha256')
      .update(resetToken)
      .digest('hex');
    const user = await this.userModel
      .findOne({ passwordResetTokenHash: tokenHash })
      .select('+passwordResetTokenHash')
      .exec();

    // Не раскрываем, был ли номер найден при создании запроса; фиктивный токен
    // живёт столько же, сколько реальная сессия.
    if (!user) {
      const issuedAt = Number.parseInt(resetToken.split('.', 1)[0], 36);
      if (Number.isFinite(issuedAt) && Date.now() - issuedAt >= CODE_TTL_MS) {
        return {
          status: 'expired' as const,
          message: 'Время подтверждения истекло',
        };
      }
      return { status: 'waiting' as const };
    }

    if (
      !user.passwordResetExpiresAt ||
      user.passwordResetExpiresAt.getTime() < Date.now()
    ) {
      await this.clearMobilePasswordReset(user._id);
      return {
        status: 'expired' as const,
        message: 'Время подтверждения истекло',
      };
    }
    if (user.passwordResetVerifiedAt) {
      return { status: 'confirmed' as const };
    }
    if (!user.passwordResetMobileIdRequestId) {
      return { status: 'waiting' as const };
    }

    const verified = await this.smsService.isMobileAuthVerified(
      user.passwordResetMobileIdRequestId,
    );
    if (!verified) return { status: 'waiting' as const };

    user.passwordResetVerifiedAt = new Date();
    await user.save();
    return { status: 'confirmed' as const };
  }

  async confirmPasswordReset(dto: ConfirmPasswordResetDto) {
    if (dto.password !== dto.passwordConfirm) {
      throw new BadRequestException('Пароли не совпадают');
    }

    if (dto.resetToken) {
      return this.confirmMobilePasswordReset(dto);
    }
    if (!dto.email || !dto.code) {
      throw new BadRequestException('Запрос восстановления не найден');
    }

    const email = dto.email.toLowerCase().trim();
    const user = await this.userModel
      .findOne({ email })
      .select('+password +passwordResetCodeHash')
      .exec();

    if (!user?.passwordResetCodeHash || !user.passwordResetExpiresAt) {
      throw new BadRequestException(
        'Код не найден. Запросите восстановление пароля заново.',
      );
    }

    if (user.passwordResetExpiresAt.getTime() < Date.now()) {
      await this.userModel.updateOne(
        { _id: user._id },
        { $unset: { passwordResetCodeHash: 1, passwordResetExpiresAt: 1 } },
      );
      throw new BadRequestException(
        'Код истёк. Запросите восстановление пароля заново.',
      );
    }

    const codeOk = await bcrypt.compare(dto.code, user.passwordResetCodeHash);
    if (!codeOk) {
      throw new BadRequestException('Неверный код подтверждения');
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);
    await this.userModel.updateOne(
      { _id: user._id },
      {
        $set: {
          password: passwordHash,
          ...(user.email ? { emailVerified: true } : {}),
        },
        $inc: { authVersion: 1 },
        $unset: {
          passwordResetCodeHash: 1,
          passwordResetExpiresAt: 1,
          passwordResetLastSentAt: 1,
        },
      },
    );

    await this.auditService.log({
      action: 'user.password_reset',
      entityType: 'user',
      entityId: user._id,
      details: { email: user.email },
    });

    return {
      message: 'Пароль успешно изменён. Войдите с новым паролем.',
    };
  }

  private async confirmMobilePasswordReset(dto: ConfirmPasswordResetDto) {
    const tokenHash = crypto
      .createHash('sha256')
      .update(dto.resetToken!)
      .digest('hex');
    const user = await this.userModel
      .findOne({ passwordResetTokenHash: tokenHash })
      .select('+password +passwordResetTokenHash')
      .exec();

    if (
      !user ||
      !user.passwordResetVerifiedAt ||
      !user.passwordResetExpiresAt ||
      user.passwordResetExpiresAt.getTime() < Date.now()
    ) {
      throw new BadRequestException(
        'Подтверждение не найдено или истекло. Запросите восстановление заново.',
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const updated = await this.userModel.updateOne(
      { _id: user._id, passwordResetTokenHash: tokenHash },
      {
        $set: { password: passwordHash },
        $inc: { authVersion: 1 },
        $unset: {
          passwordResetTokenHash: 1,
          passwordResetMobileIdRequestId: 1,
          passwordResetVerifiedAt: 1,
          passwordResetExpiresAt: 1,
          passwordResetLastSentAt: 1,
          passwordResetCodeHash: 1,
        },
      },
    );
    if (updated.modifiedCount !== 1) {
      throw new BadRequestException('Сессия восстановления уже использована');
    }

    await this.auditService.log({
      action: 'user.password_reset',
      entityType: 'user',
      entityId: user._id,
      details: { phone: user.phone, method: 'mobile_id' },
    });

    return { message: 'Пароль успешно изменён. Войдите с новым паролем.' };
  }

  private async clearMobilePasswordReset(userId: Types.ObjectId) {
    await this.userModel.updateOne(
      { _id: userId },
      {
        $unset: {
          passwordResetTokenHash: 1,
          passwordResetMobileIdRequestId: 1,
          passwordResetVerifiedAt: 1,
          passwordResetExpiresAt: 1,
          passwordResetLastSentAt: 1,
        },
      },
    );
  }

  /** JWT-пользователь: код на свой email, если emailVerified=false. */
  async requestEmailVerification(userId: string) {
    const user = await this.userModel
      .findById(userId)
      .select('+emailVerifyCodeHash')
      .exec();
    if (!user) throw new UnauthorizedException();

    const email = user.email?.trim().toLowerCase();
    if (!email) {
      throw new BadRequestException(
        'У аккаунта нет email. Обратитесь к администратору, чтобы указать почту.',
      );
    }

    if (user.emailVerified) {
      throw new BadRequestException('Email уже подтверждён');
    }

    if (user.emailVerifyLastSentAt) {
      const retryAfterSeconds = this.getRetryAfterSeconds(
        user.emailVerifyLastSentAt,
        EMAIL_CODE_RESEND_INTERVAL_MS,
      );
      if (retryAfterSeconds > 0) {
        throw new BadRequestException(
          `Повторная отправка кода возможна через ${this.formatRetryWait(retryAfterSeconds)}. Не чаще 1 раза в 5 минут.`,
        );
      }
    }

    const code = generateOtpCode();
    const codeHash = await bcrypt.hash(code, 10);
    const now = new Date();
    user.emailVerifyCodeHash = codeHash;
    user.emailVerifyExpiresAt = new Date(now.getTime() + CODE_TTL_MS);
    user.emailVerifyLastSentAt = now;
    await user.save();

    await this.mailService.sendEmailVerificationCode(email, code);

    return {
      message: `Код подтверждения отправлен на ${email}`,
      expiresInMinutes: 15,
      retryAfterSeconds: Math.floor(EMAIL_CODE_RESEND_INTERVAL_MS / 1000),
    };
  }

  async confirmEmailVerification(userId: string, dto: ConfirmEmailVerifyDto) {
    const user = await this.userModel
      .findById(userId)
      .select('+emailVerifyCodeHash')
      .exec();
    if (!user) throw new UnauthorizedException();

    if (!user.email) {
      throw new BadRequestException('У аккаунта нет email');
    }

    if (user.emailVerified) {
      const offices = await this.getUserOffices(
        userId,
        user.parentTenantId?.toString(),
      );
      return {
        message: 'Email уже подтверждён',
        user: await this.toUserDto(user, offices),
      };
    }

    if (!user.emailVerifyCodeHash || !user.emailVerifyExpiresAt) {
      throw new BadRequestException('Сначала запросите код подтверждения');
    }

    if (user.emailVerifyExpiresAt.getTime() < Date.now()) {
      await this.userModel.updateOne(
        { _id: user._id },
        { $unset: { emailVerifyCodeHash: 1, emailVerifyExpiresAt: 1 } },
      );
      throw new BadRequestException('Код истёк. Запросите новый код.');
    }

    const codeOk = await bcrypt.compare(dto.code, user.emailVerifyCodeHash);
    if (!codeOk) {
      throw new BadRequestException('Неверный код подтверждения');
    }

    await this.userModel.updateOne(
      { _id: user._id },
      {
        $set: { emailVerified: true },
        $unset: {
          emailVerifyCodeHash: 1,
          emailVerifyExpiresAt: 1,
          emailVerifyLastSentAt: 1,
        },
      },
    );

    user.emailVerified = true;

    await this.auditService.log({
      action: 'user.email_verified',
      entityType: 'user',
      entityId: user._id,
      actor: { userId, email: user.email, role: user.role },
      details: { email: user.email },
    });

    const offices = await this.getUserOffices(
      userId,
      user.parentTenantId?.toString(),
    );
    return {
      message: 'Email успешно подтверждён',
      user: await this.toUserDto(user, offices),
    };
  }

  // login / email / телефон + password; createTestUser только в dev
  async login(dto: LoginDto) {
    const loginRaw = (dto.login || dto.email || '').trim();
    if (!loginRaw) {
      throw new UnauthorizedException('Неверный логин или пароль');
    }

    const login = loginRaw.toLowerCase();
    const phone = normalizeRuMobilePhone(loginRaw);
    const orConditions: Record<string, string | { $in: string[] }>[] = [
      { username: login },
      { email: login },
    ];
    if (phone)
      orConditions.push({ phone: { $in: this.phoneLookupVariants(phone) } });

    const user = (await this.userModel
      .findOne({
        $or: orConditions,
      })
      .select('+password')) as any;

    if (!user) {
      if (DEV_TEST_ACCOUNT_EMAILS.has(login)) {
        return this.createTestUser(login, dto.password);
      }
      throw new UnauthorizedException('Неверный логин или пароль');
    }

    if (user.invitePending) {
      throw new UnauthorizedException(
        'Аккаунт ещё не активирован. Откройте ссылку из письма-приглашения и задайте пароль.',
      );
    }

    const isValid = await bcrypt.compare(dto.password, user.password || '');
    if (!isValid) {
      throw new UnauthorizedException('Неверный логин или пароль');
    }

    // Отключённый сотрудник — нельзя войти (владелец с isActive=false может — ждёт одобрения)
    if (user.parentTenantId && user.isActive === false) {
      throw new UnauthorizedException(
        'Учётная запись отключена владельцем компании. Обратитесь к руководителю.',
      );
    }

    if (user.isBlocked) {
      throw new UnauthorizedException(
        'Учётная запись заблокирована. Обратитесь к администратору бизнес-центра.',
      );
    }

    const offices = await this.getUserOffices(
      user._id.toString(),
      user.parentTenantId?.toString(),
    );
    const token = this.generateToken(user);
    return { user: await this.toUserDto(user, offices), token };
  }

  async requestKioskSms(phoneInput: unknown, deviceToken: string) {
    const phone =
      typeof phoneInput === 'string' && phoneInput.length <= 32
        ? normalizeRuMobilePhone(phoneInput)
        : null;
    if (!phone)
      throw new BadRequestException('Укажите корректный мобильный номер');
    const channel = this.smsService.textEnabled() ? 'sms' : 'mobile';
    if (channel === 'mobile' && !this.smsService.isConfigured())
      throw new ServiceUnavailableException(
        'Подтверждение по телефону недоступно. Войдите с паролем.',
      );
    const user = await this.findUserByPhone(phone);
    if (!user) return { ok: true, channel };

    const deviceHash = crypto
      .createHash('sha256')
      .update(deviceToken)
      .digest('hex');
    const code = generateOtpCode(6);
    const hash = crypto
      .createHmac('sha256', deviceToken)
      .update(phone + ':' + code)
      .digest('hex');
    const sentAt = new Date();
    const updated = await this.userModel.updateOne(
      {
        _id: user._id,
        phone: user.phone,
        isActive: true,
        isBlocked: { $ne: true },
        invitePending: { $ne: true },
        role: { $in: ['tenant', 'tenant_employee'] },
        $or: [
          { kioskSmsSentAt: { $exists: false } },
          {
            kioskSmsSentAt: {
              $lte: new Date(+sentAt - SMS_RESEND_INTERVAL_MS),
            },
          },
        ],
      },
      {
        $set: {
          kioskSmsHash: hash,
          kioskSmsDeviceHash: deviceHash,
          kioskSmsAttempts: 5,
          kioskSmsSentAt: sentAt,
        },
        $unset: { kioskMobileRequestId: 1 },
      },
    );
    if (updated.modifiedCount) {
      const challenge = {
        _id: user._id,
        kioskSmsHash: hash,
        kioskSmsSentAt: sentAt,
      };
      try {
        if (channel === 'sms') {
          await this.smsService.sendText(
            phone,
            `Код входа в киоск Pass: ${code}`,
          );
        } else {
          const { requestId } = await this.smsService.startMobileAuth(phone);
          await this.userModel.updateOne(challenge, {
            $set: { kioskMobileRequestId: requestId },
          });
        }
      } catch {
        await this.userModel.updateOne(challenge, {
          $unset: {
            kioskSmsHash: 1,
            kioskSmsDeviceHash: 1,
            kioskSmsAttempts: 1,
            kioskSmsSentAt: 1,
          },
        });
        throw new ServiceUnavailableException(
          'Не удалось отправить подтверждение. Войдите с паролем или повторите попытку.',
        );
      }
    }
    return { ok: true, channel };
  }

  async confirmKioskSms(
    phoneInput: unknown,
    code: unknown,
    deviceToken: string,
    mobile = false,
  ) {
    const error = new UnauthorizedException(
      mobile && code === ''
        ? 'Подтверждение не получено или истекло. Проверьте уведомление на телефоне.'
        : 'Код неверен или истёк',
    );
    const phone =
      typeof phoneInput === 'string' && phoneInput.length <= 32
        ? normalizeRuMobilePhone(phoneInput)
        : null;
    if (
      !phone ||
      typeof code !== 'string' ||
      !(mobile ? /^(?:\d{4,8})?$/.test(code) : /^\d{6}$/.test(code))
    )
      throw error;
    const hash = crypto
      .createHmac('sha256', deviceToken)
      .update(phone + ':' + code)
      .digest('hex');
    const filter = {
      phone: { $in: this.phoneLookupVariants(phone) },
      isActive: true,
      isBlocked: { $ne: true },
      invitePending: { $ne: true },
      role: { $in: ['tenant', 'tenant_employee'] },
      kioskSmsSentAt: { $gt: new Date(Date.now() - 5 * 60_000) },
      kioskSmsAttempts: { $gt: 0 },
      kioskSmsDeviceHash: crypto
        .createHash('sha256')
        .update(deviceToken)
        .digest('hex'),
    };
    if (mobile) {
      const challenge = await this.userModel
        .findOneAndUpdate(
          { ...filter, kioskMobileRequestId: { $exists: true } },
          { $inc: { kioskSmsAttempts: -1 } },
        )
        .select('+kioskMobileRequestId');
      if (
        !challenge?.kioskMobileRequestId ||
        !(await this.smsService.verifyMobileAuth(
          challenge.kioskMobileRequestId,
          code,
        ))
      ) {
        throw error;
      }
      const consumed = await this.userModel.updateOne(
        {
          ...filter,
          _id: challenge._id,
          kioskMobileRequestId: challenge.kioskMobileRequestId,
          kioskSmsAttempts: { $gte: 0 },
        },
        {
          $unset: {
            kioskMobileRequestId: 1,
            kioskSmsHash: 1,
            kioskSmsDeviceHash: 1,
            kioskSmsAttempts: 1,
          },
        },
      );
      if (!consumed.modifiedCount) throw error;
      return this.me(challenge._id.toString());
    }
    const user = await this.userModel.findOneAndUpdate(
      {
        ...filter,
        kioskSmsHash: hash,
        kioskMobileRequestId: { $exists: false },
      },
      {
        $unset: { kioskSmsHash: 1, kioskSmsDeviceHash: 1, kioskSmsAttempts: 1 },
      },
    );
    if (!user) {
      await this.userModel.updateOne(
        {
          ...filter,
          kioskSmsHash: { $exists: true },
          kioskMobileRequestId: { $exists: false },
        },
        { $inc: { kioskSmsAttempts: -1 } },
      );
      throw error;
    }
    return this.me(user._id.toString());
  }

  async me(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user) throw new UnauthorizedException();
    const offices = await this.getUserOffices(
      userId,
      user.parentTenantId?.toString(),
    );
    return { user: await this.toUserDto(user, offices) };
  }

  async requestProfileChange(userId: string, dto: UpdateProfileDto) {
    const user = await this.userModel.findById(userId);
    if (!user) throw new UnauthorizedException();
    if (user.parentTenantId) {
      throw new ForbiddenException(
        'Сотрудники компании не могут изменять профиль — обратитесь к владельцу аккаунта',
      );
    }
    if (user.role !== 'tenant') {
      throw new ForbiddenException(
        'Редактирование профиля доступно только арендаторам',
      );
    }

    let personName;
    try {
      personName = resolvePersonName({
        lastName: dto.lastName,
        firstName: dto.firstName,
        middleName: dto.middleName,
      });
    } catch {
      throw new BadRequestException('Укажите фамилию и имя');
    }

    const current =
      user.lastName || user.firstName
        ? {
            lastName: user.lastName || '',
            firstName: user.firstName || '',
            middleName: user.middleName || '',
          }
        : splitFullName(user.fullName);

    const requestedType = dto.profileType || defaultProfileType(user);
    const requested = {
      lastName: personName.lastName,
      firstName: personName.firstName,
      middleName: personName.middleName,
      birthDate:
        dto.birthDate !== undefined
          ? dto.birthDate?.trim() || ''
          : user.birthDate || '',
      phone: dto.phone?.trim() || '',
      company: dto.company?.trim() || '',
      companyShortName:
        dto.companyShortName !== undefined
          ? dto.companyShortName.trim()
          : user.companyShortName || '',
      profileType: requestedType,
      legalForm: normalizeLegalForm(
        requestedType,
        dto.legalForm ?? user.legalForm,
      ),
      employeeLimit: user.employeeLimit ?? null,
    };

    if (
      profileFieldsEqual(
        {
          ...current,
          birthDate: user.birthDate || '',
          phone: user.phone || '',
          company: user.company || '',
          companyShortName: user.companyShortName || '',
          profileType: defaultProfileType(user),
          legalForm: normalizeLegalForm(
            defaultProfileType(user),
            user.legalForm,
          ),
          employeeLimit: user.employeeLimit ?? null,
        },
        requested,
      )
    ) {
      throw new BadRequestException(
        'Нет изменений для отправки на подтверждение',
      );
    }

    user.profileChangeRequest = {
      lastName: requested.lastName,
      firstName: requested.firstName,
      middleName: requested.middleName,
      birthDate: requested.birthDate || null,
      fullName: personName.fullName,
      phone: requested.phone || undefined,
      company: requested.company || undefined,
      companyShortName: requested.companyShortName || undefined,
      profileType: requested.profileType,
      legalForm: requested.legalForm,
      employeeLimit: requested.employeeLimit,
      requestedAt: new Date(),
    };
    user.markModified('profileChangeRequest');
    await user.save();

    await this.auditService.log({
      action: 'profile.change_request',
      entityType: 'user',
      entityId: user._id,
      actor: { userId, email: user.email, role: user.role },
      details: {
        fullName: personName.fullName,
        phone: requested.phone || undefined,
        company: requested.company || undefined,
      },
    });

    const offices = await this.getUserOffices(userId);
    return { user: await this.toUserDto(user, offices) };
  }

  /** Логотип компании — сразу, без апрува админа (только owner). */
  async updateCompanyLogo(userId: string, companyLogo?: string) {
    const user = await this.userModel.findById(userId);
    if (!user) throw new UnauthorizedException();
    if (user.parentTenantId || user.role !== 'tenant') {
      throw new ForbiddenException(
        'Логотип компании может менять только владелец-арендатор',
      );
    }

    const value = companyLogo?.trim() || '';
    if (value.length > 200_000) {
      throw new BadRequestException('Файл логотипа слишком большой');
    }
    if (
      value &&
      !(
        value.startsWith('data:image/') ||
        value.startsWith('http://') ||
        value.startsWith('https://') ||
        value.startsWith('/')
      )
    ) {
      throw new BadRequestException(
        'Логотип: укажите URL или загрузите изображение',
      );
    }

    if (value) user.companyLogo = value;
    else user.set('companyLogo', undefined);
    await user.save();

    await this.auditService.log({
      action: 'tenant.company_logo_updated',
      entityType: 'user',
      entityId: user._id,
      actor: { userId, email: user.email, role: user.role },
      details: { hasLogo: !!value },
    });

    const offices = await this.getUserOffices(userId);
    return { user: await this.toUserDto(user, offices) };
  }

  async cancelProfileChange(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user) throw new UnauthorizedException();
    if (!user.profileChangeRequest?.requestedAt) {
      throw new BadRequestException('Нет заявки на изменение профиля');
    }
    user.profileChangeRequest = null;
    user.markModified('profileChangeRequest');
    await user.save();
    const offices = await this.getUserOffices(
      userId,
      user.parentTenantId?.toString(),
    );
    return { user: await this.toUserDto(user, offices) };
  }

  async listTenantEmployees(userId: string) {
    const owner = await this.userModel.findById(userId);
    if (!owner) throw new UnauthorizedException();
    if (owner.role !== 'tenant' || owner.parentTenantId) {
      throw new ForbiddenException(
        'Управление сотрудниками доступно только владельцу компании',
      );
    }

    const employees = await this.userModel
      .find({ parentTenantId: owner._id })
      .sort({ createdAt: -1 })
      .lean();

    const { roles } =
      await this.accessConfigService.getEmployeeAssignableRoles();
    const roleLabelMap = new Map(roles.map((item) => [item.key, item.label]));

    return {
      employees: employees.map((e) => this.mapEmployeeDto(e, roleLabelMap)),
    };
  }

  /**
   * Пригласить сотрудника: без пароля, письмо со ссылкой (72 ч).
   * isActive=false, invitePending=true до accept.
   */
  async addTenantEmployee(
    userId: string,
    dto: CreateTenantEmployeeDto,
    actor?: { userId?: string; email?: string; role?: string },
  ) {
    const owner = await this.userModel.findById(userId);
    if (!owner) throw new UnauthorizedException();
    if (owner.role !== 'tenant' || owner.parentTenantId) {
      throw new ForbiddenException(
        'Добавлять сотрудников может только владелец компании',
      );
    }

    const employeesCount = await this.userModel.countDocuments({
      parentTenantId: owner._id,
    });
    const employeeLimit = resolveEmployeeLimit(owner);
    if (employeesCount >= employeeLimit) {
      throw new BadRequestException(
        `В компании можно добавить не более ${employeeLimit} сотрудников`,
      );
    }

    const email = dto.email.toLowerCase().trim();
    const existing = await this.userModel.findOne({ email });
    if (existing) {
      throw new ConflictException('Пользователь с таким email уже существует');
    }

    let personName;
    try {
      personName = resolvePersonName({
        lastName: dto.lastName,
        firstName: dto.firstName,
        middleName: dto.middleName,
      });
    } catch {
      throw new BadRequestException('Укажите фамилию и имя');
    }

    const employeeRole = BUILTIN_EMPLOYEE_ROLE;
    await this.accessConfigService.assertEmployeeRole(employeeRole);
    const roleLabel =
      BUILTIN_EMPLOYEE_ROLE_LABELS[employeeRole] || 'Сотрудник компании';

    const { rawToken, tokenHash, expiresAt } = this.createInviteToken();
    // Случайный хэш — вход по паролю невозможен, пока не примут invite
    const placeholderPassword = await bcrypt.hash(
      crypto.randomBytes(32).toString('hex'),
      10,
    );

    const identitySeed = applyUserIdentityDefaults({
      fullName: personName.fullName,
      company: owner.company,
      profileType: owner.profileType,
      legalForm: owner.legalForm,
      isActive: false,
      isBlocked: false,
      invitePending: true,
      parentTenantId: owner._id,
      role: employeeRole,
    });
    const employee = await this.userModel.create({
      email,
      fullName: personName.fullName,
      lastName: personName.lastName,
      firstName: personName.firstName,
      middleName: personName.middleName,
      birthDate: dto.birthDate?.trim() || undefined,
      phone: dto.phone?.trim() || undefined,
      company: owner.company,
      role: employeeRole,
      parentTenantId: owner._id,
      password: placeholderPassword,
      isActive: false,
      invitePending: true,
      inviteTokenHash: tokenHash,
      inviteExpiresAt: expiresAt,
      inviteLastSentAt: new Date(),
      emailVerified: false,
      passSubject: identitySeed.passSubject,
      identityStatus: identitySeed.identityStatus,
      authVersion: 1,
      displayName: personName.fullName,
      profileType: identitySeed.profileType,
      legalForm: identitySeed.legalForm,
      privateDataComplete: false,
    } as any);

    await this.mailService.sendEmployeeInvite({
      to: email,
      inviteUrl: this.buildInviteUrl(rawToken),
      employeeName: personName.fullName,
      companyName: owner.company,
      inviterName: owner.fullName,
      expiresHours: INVITE_TTL_HOURS,
    });

    await this.auditService.log({
      action: 'tenant.employee_invited',
      entityType: 'user',
      entityId: employee._id,
      actor: actor || { userId, email: owner.email, role: owner.role },
      details: {
        employeeEmail: email,
        employeeName: personName.fullName,
        ownerCompany: owner.company,
        employeeRole,
        employeeRoleLabel: roleLabel,
      },
    });

    return {
      message: `Приглашение отправлено на ${email}`,
      employee: this.mapEmployeeDto(
        employee.toObject ? employee.toObject() : employee,
      ),
    };
  }

  /** Повторная отправка invite (rate limit 5 мин). */
  async resendTenantEmployeeInvite(userId: string, employeeId: string) {
    const owner = await this.userModel.findById(userId);
    if (!owner) throw new UnauthorizedException();
    if (owner.role !== 'tenant' || owner.parentTenantId) {
      throw new ForbiddenException(
        'Управлять сотрудниками может только владелец компании',
      );
    }

    const employee = await this.userModel
      .findById(employeeId)
      .select('+inviteTokenHash')
      .exec();
    if (
      !employee ||
      employee.parentTenantId?.toString() !== owner._id.toString()
    ) {
      throw new NotFoundException('Сотрудник не найден');
    }
    if (!employee.invitePending) {
      throw new BadRequestException(
        'Сотрудник уже активировал аккаунт — приглашение не требуется',
      );
    }

    if (employee.inviteLastSentAt) {
      const retryAfterSeconds = this.getRetryAfterSeconds(
        employee.inviteLastSentAt,
        EMAIL_CODE_RESEND_INTERVAL_MS,
      );
      if (retryAfterSeconds > 0) {
        throw new BadRequestException(
          `Повторная отправка возможна через ${this.formatRetryWait(retryAfterSeconds)}. Не чаще 1 раза в 5 минут.`,
        );
      }
    }

    const { rawToken, tokenHash, expiresAt } = this.createInviteToken();
    employee.inviteTokenHash = tokenHash;
    employee.inviteExpiresAt = expiresAt;
    employee.inviteLastSentAt = new Date();
    employee.isActive = false;
    await employee.save();

    await this.mailService.sendEmployeeInvite({
      to: employee.email!,
      inviteUrl: this.buildInviteUrl(rawToken),
      employeeName: employee.fullName || '',
      companyName: owner.company,
      inviterName: owner.fullName,
      expiresHours: INVITE_TTL_HOURS,
    });

    return {
      message: `Приглашение повторно отправлено на ${employee.email}`,
      employee: this.mapEmployeeDto(employee.toObject()),
      retryAfterSeconds: Math.floor(EMAIL_CODE_RESEND_INTERVAL_MS / 1000),
    };
  }

  /** Публично: проверить токен приглашения (для страницы /invite). */
  async getInviteInfo(token: string) {
    const employee = await this.findEmployeeByInviteToken(token);
    return {
      valid: true,
      email: employee.email,
      full_name: employee.fullName,
      company: employee.company,
      expires_at: employee.inviteExpiresAt,
    };
  }

  /** Публично: задать пароль по invite-токену и активировать. */
  async acceptInvite(dto: AcceptInviteDto) {
    if (dto.password !== dto.passwordConfirm) {
      throw new BadRequestException('Пароли не совпадают');
    }

    const employee = await this.findEmployeeByInviteToken(dto.token);
    const passwordHash = await bcrypt.hash(dto.password, 10);

    await this.userModel.updateOne(
      { _id: employee._id },
      {
        $set: {
          password: passwordHash,
          isActive: true,
          invitePending: false,
          emailVerified: true,
          identityStatus: 'active',
        },
        $unset: {
          inviteTokenHash: 1,
          inviteExpiresAt: 1,
          inviteLastSentAt: 1,
        },
      },
    );

    await this.auditService.log({
      action: 'tenant.employee_invite_accepted',
      entityType: 'user',
      entityId: employee._id,
      details: { email: employee.email },
    });

    return {
      message: 'Пароль задан. Войдите с email и новым паролем.',
      email: employee.email,
    };
  }

  /** Вкл/выкл. Нельзя «включить» invitePending — только resend + accept. */
  async setTenantEmployeeActive(
    userId: string,
    employeeId: string,
    isActive: boolean,
  ) {
    const owner = await this.userModel.findById(userId);
    if (!owner) throw new UnauthorizedException();
    if (owner.role !== 'tenant' || owner.parentTenantId) {
      throw new ForbiddenException(
        'Управлять сотрудниками может только владелец компании',
      );
    }

    const employee = await this.userModel.findById(employeeId);
    if (
      !employee ||
      employee.parentTenantId?.toString() !== owner._id.toString()
    ) {
      throw new NotFoundException('Сотрудник не найден');
    }

    if (isActive && employee.invitePending) {
      throw new BadRequestException(
        'Сотрудник ещё не принял приглашение. Отправьте ссылку повторно — после задания пароля аккаунт станет активным.',
      );
    }

    employee.isActive = !!isActive;
    if (!isActive) employee.authVersion = (employee.authVersion || 1) + 1;
    employee.identityStatus = deriveIdentityStatus(employee);
    await employee.save();

    await this.auditService.log({
      action: isActive ? 'tenant.employee_enabled' : 'tenant.employee_disabled',
      entityType: 'user',
      entityId: employee._id,
      actor: { userId, email: owner.email, role: owner.role },
      details: {
        employeeEmail: employee.email,
        employeeName: employee.fullName,
        isActive: !!isActive,
      },
    });

    return {
      message: isActive ? 'Сотрудник включён' : 'Сотрудник отключён',
      employee: this.mapEmployeeDto(employee.toObject()),
    };
  }

  private createInviteToken(): {
    rawToken: string;
    tokenHash: string;
    expiresAt: Date;
  } {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto
      .createHash('sha256')
      .update(rawToken)
      .digest('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
    return { rawToken, tokenHash, expiresAt };
  }

  private buildInviteUrl(rawToken: string): string {
    return `${this.mailService.getPublicAppOrigin()}/invite/${rawToken}`;
  }

  private async findEmployeeByInviteToken(
    rawToken: string,
  ): Promise<UserDocument> {
    const token = (rawToken || '').trim();
    if (!token || token.length < 32) {
      throw new BadRequestException('Некорректная ссылка приглашения');
    }
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const employee = await this.userModel
      .findOne({ inviteTokenHash: tokenHash, invitePending: true })
      .select('+inviteTokenHash')
      .exec();

    if (!employee) {
      throw new BadRequestException(
        'Ссылка приглашения недействительна или уже использована',
      );
    }
    if (
      !employee.inviteExpiresAt ||
      employee.inviteExpiresAt.getTime() < Date.now()
    ) {
      throw new BadRequestException(
        'Срок действия ссылки истёк (72 часа). Попросите руководителя отправить приглашение снова.',
      );
    }
    return employee;
  }

  private mapEmployeeDto(e: any, roleLabelMap?: Map<string, string>) {
    const role = e.role || BUILTIN_EMPLOYEE_ROLE;
    const roleLabel =
      roleLabelMap?.get(role) || BUILTIN_EMPLOYEE_ROLE_LABELS[role] || role;
    const invitePending = !!e.invitePending;
    return {
      id: e._id.toString(),
      email: e.email,
      full_name: e.fullName,
      last_name: e.lastName,
      first_name: e.firstName,
      middle_name: e.middleName,
      birth_date: e.birthDate,
      phone: e.phone,
      is_active: e.isActive !== false && !invitePending,
      invite_pending: invitePending,
      invite_expires_at: e.inviteExpiresAt || undefined,
      role,
      role_label: roleLabel,
      created_at: e.createdAt,
      pass_subject: e.passSubject || null,
      identity_status: deriveIdentityStatus(e),
    };
  }

  /**
   * Полное удаление сотрудника (не soft-delete).
   * Пропуска переназначаются owner — иначе createdBy указывал бы на удалённый _id
   * и пропадал из company list.
   */
  async removeTenantEmployee(userId: string, employeeId: string) {
    const owner = await this.userModel.findById(userId);
    if (!owner) throw new UnauthorizedException();
    if (owner.role !== 'tenant' || owner.parentTenantId) {
      throw new ForbiddenException(
        'Удалять сотрудников может только владелец компании',
      );
    }

    const employee = await this.userModel.findById(employeeId);
    if (
      !employee ||
      employee.parentTenantId?.toString() !== owner._id.toString()
    ) {
      throw new NotFoundException('Сотрудник не найден');
    }

    const snapshot = {
      employeeEmail: employee.email,
      employeeName: employee.fullName,
    };

    const reassignResult = await this.passModel.updateMany(
      { createdBy: employee._id },
      { $set: { createdBy: owner._id } },
    );

    await this.userModel.deleteOne({ _id: employee._id });

    await this.auditService.log({
      action: 'tenant.employee_deleted',
      entityType: 'user',
      entityId: employeeId,
      actor: { userId, email: owner.email, role: owner.role },
      details: {
        ...snapshot,
        reassignedPasses: reassignResult.modifiedCount || 0,
      },
    });

    return { message: 'Сотрудник удалён' };
  }

  async getUserOffices(userId: string, parentTenantId?: string) {
    const ownerId = resolveTenantOwnerId({ userId, parentTenantId }) || userId;
    const offices = await this.officeModel
      .find({ ...officeAssignedToQuery(ownerId), isActive: true })
      .lean();
    if (!offices.length) return [];

    const propertyIds = [...new Set(offices.map((o) => o.property.toString()))];
    const properties = await this.propertyModel
      .find({ _id: { $in: propertyIds } })
      .lean();
    const propertyMap = new Map(properties.map((p) => [p._id.toString(), p]));

    return Promise.all(
      offices.map(async (o) => {
        const property = propertyMap.get(o.property.toString());
        const ps = property?.settings || {};
        return {
          id: o._id.toString(),
          propertyId: o.property.toString(),
          businessCenterName: property?.name,
          number: o.number,
          title: o.title || undefined,
          floor: o.floor,
          company: o.company,
          availability: o.availability || undefined,
          officeFormat: o.serviceDetails?.visibleFields?.includes('category')
            ? o.officeFormat
            : undefined,
          ...(await this.officeServices.features(o)),
          busyUntil: o.busyUntil || undefined,
          roomStatus: o.roomStatus || undefined,
          paymentStatus: o.paymentStatus || undefined,
          paidUntil: o.paidUntil || undefined,
          workingHoursFrom: ps.working_hours_from || '08:00',
          workingHoursTo: ps.working_hours_to || '20:00',
          closedWeekdays: parseClosedWeekdays(ps.closed_weekdays),
        };
      }),
    );
  }

  async getServiceRequestIdentity(userId: string) {
    const user = await this.userModel.findById(userId).lean();
    if (!user) throw new UnauthorizedException();
    const owner = user.parentTenantId
      ? await this.userModel.findById(user.parentTenantId).lean()
      : user;
    if (!owner) throw new UnauthorizedException();
    const offices = await this.getUserOffices(
      userId,
      user.parentTenantId?.toString(),
    );
    return {
      company: owner.company || user.company || '',
      office: offices
        .map((office) =>
          [
            office.businessCenterName,
            office.title || (office.number ? `оф. ${office.number}` : ''),
          ]
            .filter(Boolean)
            .join(' · '),
        )
        .filter(Boolean)
        .join(', '),
    };
  }

  private resolveVerificationChannel(
    dto: RegisterDto,
    email?: string,
    phone?: string | null,
  ): 'email' | 'phone' {
    if (dto.verificationChannel === 'phone') {
      if (!phone)
        throw new BadRequestException(
          'Укажите корректный номер телефона в формате +79XXXXXXXXX',
        );
      return 'phone';
    }
    if (dto.verificationChannel === 'email') {
      if (!email) throw new BadRequestException('Укажите email');
      return 'email';
    }
    if (phone && !email) return 'phone';
    if (email) return 'email';
    throw new BadRequestException(
      'Укажите email или телефон для подтверждения регистрации',
    );
  }

  /** Варианты хранения телефона в БД (старые записи, разные форматы ввода). */
  private phoneLookupVariants(phone: string): string[] {
    const normalized = normalizeRuMobilePhone(phone);
    if (!normalized) return [phone.trim()].filter(Boolean);
    const digits = normalized.replace(/\D/g, '');
    return [
      ...new Set(
        [
          normalized,
          digits,
          `+${digits}`,
          digits.startsWith('7') ? `8${digits.slice(1)}` : '',
          digits.startsWith('7') ? digits.slice(1) : '',
        ].filter(Boolean),
      ),
    ];
  }

  private async findUserByPhone(phone: string) {
    const variants = this.phoneLookupVariants(phone);
    if (!variants.length) return null;
    return this.userModel.findOne({ phone: { $in: variants } });
  }

  private async findUserByEmail(email: string) {
    const normalized = email.toLowerCase().trim();
    if (!normalized) return null;
    return this.userModel.findOne({ email: normalized });
  }

  /** Mongo E11000 → понятный 409 вместо Internal Server Error. */
  private mapUserCreateConflict(err: unknown): never {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? (err as { code?: number }).code
        : undefined;
    if (code === 11000) {
      const key = String(
        (err as { keyPattern?: Record<string, unknown>; message?: string })
          .keyPattern
          ? Object.keys(
              (err as { keyPattern: Record<string, unknown> }).keyPattern,
            ).join(',')
          : (err as { message?: string }).message || '',
      ).toLowerCase();
      if (key.includes('phone')) {
        throw new ConflictException(
          'Пользователь с таким телефоном уже существует',
        );
      }
      if (key.includes('email')) {
        throw new ConflictException(
          'Пользователь с таким email уже существует',
        );
      }
      throw new ConflictException(
        'Пользователь с таким email или телефоном уже существует',
      );
    }
    throw err;
  }

  private getRetryAfterSeconds(lastSentAt: Date, intervalMs: number): number {
    const elapsed = Date.now() - new Date(lastSentAt).getTime();
    if (elapsed >= intervalMs) return 0;
    return Math.ceil((intervalMs - elapsed) / 1000);
  }

  private formatRetryWait(totalSeconds: number): string {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    if (mins <= 0) return `${secs} сек.`;
    if (secs === 0) return `${mins} мин.`;
    return `${mins} мин. ${secs} сек.`;
  }

  private generateToken(user: any) {
    return this.jwtService.sign({
      sub: user._id.toString(),
      email: user.email,
      role: user.role,
    });
  }

  private async toUserDto(user: any, offices: any[] = []) {
    const role = user.role || 'tenant';
    const permissions =
      await this.accessConfigService.getPermissionsForRole(role);
    const { enabledPassTypes, roleLabels } =
      await this.accessConfigService.getConfig();
    const propertyIds = (user.properties || []).map(
      (p: { toString: () => string }) => p.toString(),
    );

    const view = identityView(user);

    const siteSettings = await this.siteSettingsService.get();

    let companyLogo = user.companyLogo || undefined;
    let company = user.company;
    if (user.parentTenantId) {
      const owner = await this.userModel
        .findById(user.parentTenantId)
        .select('company companyLogo')
        .lean();
      if (owner) {
        companyLogo = companyLogo || owner.companyLogo || undefined;
        company = company || owner.company;
      }
    }

    return {
      id: user._id.toString(),
      username: user.username,
      email: user.email,
      email_verified: !!user.emailVerified,
      full_name: user.fullName,
      last_name: user.lastName,
      first_name: user.firstName,
      middle_name: user.middleName,
      birth_date: user.birthDate,
      phone: user.phone,
      company,
      company_logo: companyLogo,
      role,
      role_label: roleLabels?.[role] || role,
      office: user.office,
      floor: user.floor,
      offices,
      property_ids: propertyIds,
      permissions,
      enabledPassTypes,
      tenant_service_requests_enabled:
        siteSettings.tenantServiceRequestsEnabled,
      parent_tenant_id: user.parentTenantId?.toString(),
      is_tenant_owner: user.role === 'tenant' && !user.parentTenantId,
      is_active: user.isActive !== false,
      is_blocked: !!user.isBlocked,
      profile_change_request: mapProfileChangeRequest(
        user.profileChangeRequest,
      ),
      pass_subject: view.passSubject,
      identity_status: view.identityStatus,
      auth_version: view.authVersion,
      display_name: view.displayName,
      profile_type: view.profileType,
      legal_form: view.legalForm,
      company_short_name: view.companyShortName,
      employee_limit: view.employeeLimit,
      employee_limit_effective: view.employeeLimitEffective,
      private_data_complete: view.privateDataComplete,
      private_data_revision: view.privateDataRevision,
    };
  }

  getDevAccounts() {
    if (process.env.NODE_ENV === 'production') {
      return {
        accounts: [] as Array<{
          label: string;
          email: string;
          password: string;
          role: string;
        }>,
      };
    }

    return {
      accounts: DEV_TEST_ACCOUNTS.map(({ label, email, password, role }) => ({
        label,
        email,
        password,
        role,
      })),
    };
  }

  private async createTestUser(email: string, password: string) {
    const account = DEV_TEST_ACCOUNTS.find(
      (item) => item.email === email.toLowerCase(),
    );
    if (!account) {
      throw new UnauthorizedException('Неверный логин или пароль');
    }

    const hashed = await bcrypt.hash(password, 10);

    let user = await this.userModel.findOne({ email: account.email });
    if (!user) {
      user = await this.userModel.create({
        email: account.email,
        fullName: account.fullName,
        company: account.company,
        office: account.office,
        floor: account.floor,
        role: account.role,
        password: hashed,
        isActive: true,
        emailVerified: true,
      } as any);
    }

    const offices = await this.getUserOffices(
      user._id.toString(),
      user.parentTenantId?.toString(),
    );
    const token = this.generateToken(user);
    return { user: await this.toUserDto(user, offices), token };
  }
}
