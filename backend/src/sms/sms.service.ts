/**
 * SMS Aero: мобильная авторизация (Mobile ID) для регистрации по телефону.
 *
 * API: gate.smsaero.ru/v2/mobile-id/{send,status,verify}
 * (официальный клиент smsaero_python: send_mobile_id / verify_mobile_id).
 *
 * Env: SMS_ENABLED=true, SMSAERO_EMAIL, SMSAERO_API_KEY, SMSAERO_SIGN (имя Mobile Auth, напр. mts_mstyle).
 * Опционально: SMSAERO_CALLBACK_URL или PUBLIC_APP_URL (+ /api/sms/mobile-id/callback).
 *
 * Для обычных SMS используется отдельная подпись SMSAERO_TEXT_SIGN.
 */
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ruPhoneToSmsNumber } from '../common/phone';
import { findManualTestIdentity } from '../integrations/mstyle-v2/mstyle-v2.manual-test-profiles';

export interface SmsAeroResponse {
  success?: boolean;
  message?: string | Record<string, unknown>;
  data?: unknown;
}

export interface MobileIdSendResult {
  requestId: number;
  authType?: string;
  status?: number;
}

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);
  private readonly apiBase = 'https://gate.smsaero.ru/v2/';

  constructor(private readonly configService: ConfigService) {}

  isConfigured(): boolean {
    return (
      this.configService.get<string>('SMS_ENABLED')?.trim().toLowerCase() ===
        'true' &&
      !!this.configService.get<string>('SMSAERO_EMAIL')?.trim() &&
      !!this.configService.get<string>('SMSAERO_API_KEY')?.trim()
    );
  }

  /**
   * Запуск Mobile ID: SIM-PUSH + fallback SMS OTP с одобренным шаблоном имени.
   * Код генерирует SMS Aero — локально его не храним.
   */
  async startMobileAuth(phone: string): Promise<MobileIdSendResult> {
    if (findManualTestIdentity('phone', phone)) {
      throw new BadRequestException(
        'Тестовый номер нельзя отправлять в SMS Aero',
      );
    }
    if (!this.isConfigured()) {
      throw new BadRequestException(
        'SMS-сервис не настроен. Укажите SMSAERO_EMAIL, SMSAERO_API_KEY и SMS_ENABLED=true.',
      );
    }

    const sign = this.resolveSign();
    const number = ruPhoneToSmsNumber(phone);
    const callbackUrl = this.resolveCallbackUrl();

    this.logger.log(
      `Mobile ID send: sign="${sign}", number=${number}, callback=${callbackUrl}`,
    );

    // number — digits as integer, как в официальном smsaero_python
    const response = await this.requestForm('mobile-id/send', {
      number: Number(number),
      sign,
      callbackUrl,
    });

    if (!response.success) {
      const payload = JSON.stringify(response);
      this.logger.error(
        `Mobile ID send failed for ${phone} (sign="${sign}"): ${payload}`,
      );
      throw new InternalServerErrorException(
        this.mapMobileIdError(response, sign),
      );
    }

    const data = (
      response.data && typeof response.data === 'object' ? response.data : {}
    ) as Record<string, unknown>;

    const requestId = Number(data.id);
    if (!Number.isFinite(requestId) || requestId <= 0) {
      this.logger.error(
        `Mobile ID send: no id in response: ${JSON.stringify(response)}`,
      );
      throw new InternalServerErrorException(
        'SMS Aero не вернул id запроса мобильной авторизации',
      );
    }

    const authType = data.authType != null ? String(data.authType) : undefined;
    const status = data.status != null ? Number(data.status) : undefined;
    this.logger.log(
      `Mobile ID started for ${phone}: id=${requestId}, authType=${authType ?? '?'}, status=${status ?? '?'}`,
    );

    return { requestId, authType, status };
  }

  /**
   * Проверка: Mobile ID завершён (status=1) или OTP через mobile-id/verify.
   */
  async verifyMobileAuth(requestId: number, code: string): Promise<boolean> {
    if (!this.isConfigured()) {
      throw new BadRequestException('SMS-сервис не настроен');
    }

    // SIM-PUSH: пользователь подтвердил на телефоне — код не нужен
    const already = await this.isMobileAuthVerified(requestId).catch(
      (error: unknown) => this.handleMobileAuthStatusError(error),
    );
    if (already) {
      this.logger.log(`Mobile ID already verified (SIM-PUSH): id=${requestId}`);
      return true;
    }

    const sign = this.resolveSign();
    const trimmed = (code || '').trim();
    if (!trimmed) {
      return false;
    }

    const response = await this.requestForm('mobile-id/verify', {
      id: requestId,
      code: trimmed,
      sign,
    });

    if (response.success === true) {
      const data = (
        response.data && typeof response.data === 'object' ? response.data : {}
      ) as Record<string, unknown>;
      const status = data.status != null ? Number(data.status) : undefined;
      this.logger.log(
        `Mobile ID verify ok: id=${requestId}, status=${status ?? '?'}, authType=${data.authType ?? '?'}`,
      );
      if (status === 1) return true;
      // An accepted verify request may still await the final provider status.
      if (status === 0 || status === 3 || status === 8) {
        return this.waitForMobileAuthVerified(requestId);
      }
      return false;
    }

    const payload = JSON.stringify(response);
    const message =
      typeof response.message === 'string'
        ? response.message.toLowerCase()
        : JSON.stringify(response.message ?? '').toLowerCase();
    if (message.includes('session not found')) {
      this.logger.error(
        `SMS Aero Mobile ID session unavailable id=${requestId}: ${payload}`,
      );
      throw new InternalServerErrorException(
        'Сессия мобильной авторизации SMS Aero недоступна. Запросите новый код.',
      );
    }
    this.logger.warn(`Mobile ID verify failed id=${requestId}: ${payload}`);
    return false;
  }

  protected handleMobileAuthStatusError(error: unknown): boolean {
    void error;
    return false;
  }

  /** Mobile ID: 1 = authenticated; 3 = OTP required, never authenticated. */
  async isMobileAuthVerified(requestId: number): Promise<boolean> {
    const response = await this.requestForm('mobile-id/status', {
      id: requestId,
    });
    if (
      response.success !== true ||
      !response.data ||
      typeof response.data !== 'object'
    ) {
      this.logger.warn(
        `Mobile ID status failed: id=${requestId}, response=${JSON.stringify(response)}`,
      );
      return false;
    }
    const data = response.data as Record<string, unknown>;
    const status = Number(data.status);
    this.logger.log(
      `Mobile ID status: id=${requestId}, status=${status}, authType=${String(data.authType ?? '?')}`,
    );
    return status === 1;
  }

  /** SMS Aero may publish the final callback shortly after accepting OTP. */
  private async waitForMobileAuthVerified(requestId: number): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await this.isMobileAuthVerified(requestId)) return true;
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    return false;
  }

  /** Callback от SMS Aero (статусы доставки) — достаточно 200 OK. */
  handleMobileIdCallback(body: unknown): { ok: true } {
    this.logger.log(`Mobile ID callback: ${JSON.stringify(body)}`);
    return { ok: true };
  }

  private resolveCallbackUrl(): string {
    const explicit = (
      this.configService.get<string>('SMSAERO_CALLBACK_URL') || ''
    ).trim();
    if (explicit) return explicit;

    const appUrl = (
      this.configService.get<string>('PUBLIC_APP_URL') ||
      'https://pass.mstyle.ru'
    )
      .trim()
      .replace(/\/$/, '');
    return `${appUrl}/api/sms/mobile-id/callback`;
  }

  /** Подпись/имя Mobile Auth из env: trim, снять кавычки, BOM. */
  private resolveSign(): string {
    let sign = this.configService.get<string>('SMSAERO_SIGN') || 'SMS Aero';
    sign = sign.replace(/^\uFEFF/, '').trim();
    if (
      (sign.startsWith('"') && sign.endsWith('"')) ||
      (sign.startsWith("'") && sign.endsWith("'"))
    ) {
      sign = sign.slice(1, -1).trim();
    }
    return sign;
  }

  private mapMobileIdError(response: SmsAeroResponse, sign: string): string {
    const data =
      response.data && typeof response.data === 'object'
        ? (response.data as Record<string, unknown>)
        : {};
    const messageStr =
      typeof response.message === 'string'
        ? response.message
        : JSON.stringify(response.message ?? '');
    const lower = `${messageStr} ${JSON.stringify(data)}`.toLowerCase();

    if (lower.includes('not enough money') || lower.includes('no credits')) {
      return 'На балансе SMS Aero недостаточно средств для мобильной авторизации';
    }
    if (
      lower.includes('sign') ||
      lower.includes('incorrect') ||
      lower.includes('name') ||
      lower.includes('sender')
    ) {
      return (
        `SMS Aero Mobile ID: имя «${sign}» недоступно или не одобрено для мобильной авторизации. ` +
        'Проверьте SMSAERO_SIGN (имя из раздела «Мобильная авторизация», напр. mts_mstyle) ' +
        'и что API-ключ от того же кабинета.'
      );
    }
    if (
      lower.includes('validation') ||
      lower.includes('moderation') ||
      lower.includes('template')
    ) {
      return (
        'SMS Aero отклонил запрос Mobile ID (validation). ' +
        'Проверьте одобренные шаблоны SIM-PUSH/SMS для имени в кабинете.'
      );
    }
    if (messageStr && messageStr !== 'null') {
      return `Не удалось запустить мобильную авторизацию: ${messageStr}`;
    }
    return 'Не удалось запустить мобильную авторизацию (SMS Aero)';
  }

  textEnabled() {
    return (
      !!this.configService.get<string>('SMSAERO_TEXT_SIGN')?.trim() &&
      !!this.configService.get<string>('SMSAERO_EMAIL')?.trim() &&
      !!this.configService.get<string>('SMSAERO_API_KEY')?.trim()
    );
  }

  // Only service ratings may use a provider-approved sender automatically.
  // Never switch login from Mobile ID to text based on this lookup.
  private ratingSign?: { value: string; expires: number };
  private async ratingSender() {
    const configured = this.configService
      .get<string>('SMSAERO_TEXT_SIGN')
      ?.trim();
    if (this.textEnabled() && configured && !/^sms aero$/i.test(configured))
      return configured;
    if (
      !this.configService.get<string>('SMSAERO_EMAIL')?.trim() ||
      !this.configService.get<string>('SMSAERO_API_KEY')?.trim()
    )
      return '';
    if (this.ratingSign && this.ratingSign.expires > Date.now())
      return this.ratingSign.value;
    let value = '';
    try {
      const response = await this.requestForm('sign/list', {});
      if (
        response.success &&
        response.data &&
        typeof response.data === 'object'
      ) {
        const names = Object.values(
          response.data as Record<
            string,
            { name?: string; status?: number; extendStatus?: string }
          >,
        )
          .filter(
            (row) =>
              Number(row?.status) === 1 &&
              (!row.extendStatus || row.extendStatus === 'active'),
          )
          .map((row) => row.name?.trim())
          .filter((name): name is string => !!name);
        value =
          names.find((name) =>
            /^m[ .-]?style(?:[ .-]?(?:office|ru))?$/i.test(name),
          ) ?? '';
      }
    } catch {
      this.logger.warn(
        'Не удалось проверить доступные имена отправителя для оценок',
      );
    }
    this.ratingSign = {
      value,
      expires: Date.now() + (value ? 3600000 : 60000),
    };
    return value;
  }

  async ratingTextEnabled() {
    return !!(await this.ratingSender());
  }

  async sendRatingText(phone: string, text: string) {
    const sign = await this.ratingSender();
    if (!sign) throw new BadRequestException('Нет подписи для отправки оценки');
    return this.sendWithSign(phone, text, sign);
  }

  async sendText(phone: string, text: string) {
    if (!this.textEnabled())
      throw new BadRequestException('Обычные СМС не настроены');
    return this.sendWithSign(
      phone,
      text,
      this.configService.get<string>('SMSAERO_TEXT_SIGN')!.trim(),
    );
  }

  private async sendWithSign(phone: string, text: string, sign: string) {
    if (!/^\+?[\d ()-]+$/.test(phone))
      throw new BadRequestException('Укажите корректный телефон');
    const number = phone.replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7');
    if (!/^7\d{10}$/.test(number))
      throw new BadRequestException('Укажите телефон в формате +7');
    const response = await this.requestForm('sms/send', {
      number,
      text,
      sign,
      ...(/https?:\/\/\S+/i.test(text) ? { shortLink: 1 } : {}),
    });
    if (response.success !== true)
      throw new BadRequestException('SMS Aero не принял сообщение');
  }

  /** POST в формате формы для методов SMS Aero. */
  protected async requestForm(
    path: string,
    body: Record<string, string | number>,
  ): Promise<SmsAeroResponse> {
    const email = (
      this.configService.get<string>('SMSAERO_EMAIL') || ''
    ).trim();
    const apiKey = (
      this.configService.get<string>('SMSAERO_API_KEY') || ''
    ).trim();
    if (!email || !apiKey) {
      throw new BadRequestException(
        'SMSAERO_EMAIL / SMSAERO_API_KEY не заданы',
      );
    }
    const auth = Buffer.from(`${email}:${apiKey}`).toString('base64');
    const url = `${this.apiBase}${path}`;
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(body)) {
      form.set(key, String(value));
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(15_000),
      });
      const data = (await res.json()) as SmsAeroResponse;
      if (!res.ok && (path === 'sms/send' || path === 'sign/list'))
        return { ...data, success: false };
      if (!res.ok && path !== 'sms/send') {
        this.logger.error(
          `SMS Aero HTTP ${res.status} ${path}: ${JSON.stringify(data)}`,
        );
      }
      return data;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      this.logger.error(`SMS Aero request failed (${path}): ${message}`);
      throw new InternalServerErrorException('Ошибка связи с SMS-сервисом');
    }
  }
}
