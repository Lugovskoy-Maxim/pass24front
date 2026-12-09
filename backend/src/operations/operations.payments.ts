import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ClientSession } from 'mongodb';
import { randomUUID, timingSafeEqual } from 'crypto';
import { OperationsStore } from './operations.store';
import { OperationsBookings } from './operations.bookings';
import { OperationsCatalog } from './operations.catalog';
import { MstyleV2Config } from '../integrations/mstyle-v2/mstyle-v2.config';
import {
  decryptJson,
  encryptJson,
} from '../integrations/mstyle-v2/mstyle-v2.crypto';
import {
  BOOKING_STATUSES,
  checkVersion,
  fail,
  isExpiredKioskCash,
  isExpiredInvoiceRequest,
  isStaleIndividualKioskInvoice,
  OperationsActor,
  paymentPolicy,
  parseMoscow,
  requirePermission,
  sqlNow,
  textValue,
} from './operations.rules';
import { MailService } from '../mail/mail.service';

const SYSTEM: OperationsActor = { ref: 'system:operations', kind: 'system' };
@Injectable()
export class OperationsPayments implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  constructor(
    readonly store: OperationsStore,
    readonly bookings: OperationsBookings,
    private readonly catalog: OperationsCatalog,
    private readonly config: MstyleV2Config,
    private readonly mail: MailService,
  ) {}
  onModuleInit() {
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, 10000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  async finishCreate(
    actor: OperationsActor,
    result: any,
    deferGateway = false,
  ) {
    const id = result.booking.id;
    if (result.booking.status === 'hold' && !deferGateway)
      await this.createPayment(id);
    if (
      actor.kind !== 'resident' &&
      result.booking.payment_method === 'invoice' &&
      !result.booking.invoice_id &&
      result.booking.total_amount_minor > 0 &&
      result.booking.status !== 'guest_request'
    )
      await this.invoice(SYSTEM, id, {}, 'invoice-create:' + id);
    const fresh = await this.bookings.detail(actor, id);
    return {
      ...fresh,
      payment: {
        ...result.payment,
        pending: fresh.booking.status === 'hold' && !fresh.booking.payment_url,
        confirmation_url: fresh.booking.payment_url || null,
        gateway: fresh.booking.payment_url
          ? {
              provider: 'yookassa',
              confirmation_url: fresh.booking.payment_url,
              payment_token: result.payment?.payment_token,
              booking_id: id,
            }
          : undefined,
      },
    };
  }
  async finishChange(actor: OperationsActor, result: any) {
    if (
      result.booking.payment_method === 'invoice' &&
      result.booking.payment_status !== 'paid'
    ) {
      await this.invoice(
        SYSTEM,
        result.booking.id,
        {},
        'invoice-change:' + result.booking.id + ':' + result.booking.revision,
      );
    }
    return this.bookings.detail(actor, result.booking.id);
  }
  private async readPayment(id: number, token: string) {
    let row = await this.store.collection('bookings').findOne({ id });
    const expected = Buffer.from(row?.payment_token || '');
    const actual = Buffer.from(String(token || ''));
    if (
      !expected.length ||
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    )
      fail('payment_token_invalid', 'Некорректный токен платежа.', 403);
    if (
      row.provider_payment_id &&
      row.payment_status !== 'paid' &&
      (await this.store.ownership())?.mode === 'pass'
    ) {
      await this.checkPayment(row.provider_payment_id);
      row = await this.store.collection('bookings').findOne({ id });
    }
    return row;
  }
  async kioskStatus(id: number, token: string) {
    const row = await this.readPayment(id, token);
    const payable =
      row.status === 'hold' && parseMoscow(row.expires_at || '') > Date.now();
    const confirmationUrl = payable ? row.payment_url || null : null;
    const job =
      payable && !confirmationUrl
        ? await this.store
            .collection('outbox')
            .findOne(
              { key: 'payment-create:' + id, state: { $ne: 'done' } },
              { projection: { last_error_code: 1 } },
            )
        : null;
    return {
      state:
        row.status === 'awaiting_resolution'
          ? 'conflict'
          : row.payment_status === 'paid'
            ? row.requires_attention || row.status === 'cancelled'
              ? 'conflict'
              : 'paid'
            : row.status === 'hold'
              ? 'pending'
              : 'canceled',
      statusLabel: BOOKING_STATUSES[row.status] || row.status,
      confirmationUrl,
      preparation:
        row.status === 'hold' && !payable
          ? 'expired'
          : job?.last_error_code === 'contact_required'
            ? 'contact_required'
            : job?.last_error_code
              ? 'retrying'
              : null,
    };
  }
  async publicStatus(id: number, token: string) {
    const row = await this.readPayment(id, token);
    const state =
      row.payment_status === 'paid'
        ? 'paid'
        : row.status === 'cancelled'
          ? 'canceled'
          : 'pending';
    // The bearer permits payment status only; no contact, snapshot or ledger data.
    const booking = Object.fromEntries(
      [
        'id',
        'number',
        'room',
        'date',
        'start_minute',
        'end_minute',
        'duration_min',
        'segments',
        'status',
        'payment_status',
        'payment_method',
        'total_amount_minor',
        'base_amount_minor',
        'services_amount_minor',
        'discount_minor',
        'currency',
        'expires_at',
      ].map((k) => [k, row[k]]),
    );
    return {
      state,
      booking,
      payment: {
        provider: 'yookassa',
        provider_payment_id: row.provider_payment_id || '',
        status:
          state === 'paid'
            ? 'succeeded'
            : state === 'canceled'
              ? 'canceled'
              : 'pending',
        state,
      },
    };
  }
  async paymentConfig() {
    const row = await this.store
      .collection('settings')
      .findOne({ key: 'payment' });
    if (!row?.encrypted)
      fail('payment_unavailable', 'Платёжный сервис не настроен.', 503);
    return decryptJson<any>(this.config.piiSecret(), row.encrypted);
  }
  private async requireGateway() {
    const cfg = await this.paymentConfig();
    if (!cfg.enabled || !cfg.shop_id || !cfg.secret_key)
      fail('payment_unavailable', 'Онлайн-оплата временно недоступна.', 503);
    return cfg;
  }
  async validateKioskPayment(contact?: { email?: string; phone?: string }) {
    const config = await this.requireGateway();
    if (config.capture === false)
      fail(
        'payment_unavailable',
        'Для оплаты в киоске требуется автоматическое списание в ЮKassa.',
        503,
      );
    if (config.receipt_enabled && contact)
      this.requireReceiptContact(contact, 422);
  }
  private receipt(
    cfg: any,
    contact: { email?: string; phone?: string },
    description: string,
    amount: { value: string; currency: string },
  ) {
    this.requireReceiptContact(contact);
    return {
      customer: contact.email
        ? { email: contact.email }
        : { phone: contact.phone },
      ...(cfg.receipt_tax_system_code && {
        tax_system_code: Number(cfg.receipt_tax_system_code),
      }),
      items: [
        {
          description,
          quantity: '1.00',
          amount,
          vat_code: Number(cfg.receipt_vat_code || 1),
          payment_subject: cfg.receipt_payment_subject || 'service',
          payment_mode: cfg.receipt_payment_mode || 'full_payment',
        },
      ],
    };
  }
  async buyMeetingPass(
    actor: OperationsActor,
    resourceId: string,
    offer: { hours: number; priceMinor: number },
    contact: { email?: string; phone?: string },
    key: string,
    validateOffer: () => Promise<void>,
  ) {
    const input = { resourceId, ...offer };
    const prior = await this.store.receipt(
      actor,
      key,
      'meeting-pass.buy',
      input,
    );
    if (prior) return prior.result;
    await validateOffer();
    await this.validateKioskPayment(contact);
    const cfg = await this.paymentConfig();
    const passId = randomUUID();
    const description = `Абонемент на переговорную, ${offer.hours} ч`;
    const amount = {
      value: (offer.priceMinor / 100).toFixed(2),
      currency: 'RUB',
    };
    const payload = {
      amount,
      capture: true,
      description,
      confirmation: {
        type: 'redirect',
        return_url: cfg.return_url || 'https://mstyle.ru/account/bookings/',
      },
      metadata: { meeting_pass_id: passId },
      payment_method_data: { type: 'sbp' },
      ...(cfg.receipt_enabled && {
        receipt: this.receipt(cfg, contact, description, amount),
      }),
    };
    return this.store.command(
      actor,
      key,
      'meeting-pass.buy',
      input,
      async (session) => {
        await this.store.collection('meeting_passes').insertOne(
          {
            _id: passId,
            resource_profile_id: resourceId,
            minutes: offer.hours * 60,
            amount_minor: offer.priceMinor,
            status: 'pending',
            created_at: new Date(),
            encrypted_payload: encryptJson(this.config.piiSecret(), payload),
          },
          { session },
        );
        await this.store.enqueue(
          'meeting-pass-create:' + passId,
          'meeting-pass.create',
          { pass_id: passId },
          session,
        );
        return { passId, amount: offer.priceMinor };
      },
    );
  }
  async meetingPassStatus(passId: string) {
    const pass = await this.store
      .collection('meeting_passes')
      .findOne({ _id: passId });
    if (!pass) fail('payment_not_found', 'Платёж не найден.', 404);
    return {
      state: pass.status,
      statusLabel:
        pass.status === 'paid'
          ? 'Часы начислены'
          : pass.status === 'canceled'
            ? 'Платёж отменён'
            : 'Ожидает оплаты',
      confirmationUrl:
        pass.status === 'pending' ? pass.payment_url || null : null,
      preparation: null,
    };
  }
  private async createMeetingPassPayment(passId: string) {
    const passes = this.store.collection('meeting_passes');
    const pass = await passes.findOne({ _id: passId });
    if (!pass || pass.status !== 'pending' || pass.provider_payment_id) return;
    if (Date.now() - +pass.created_at >= 23 * 3600000) {
      await passes.updateOne(
        {
          _id: passId,
          status: 'pending',
          provider_payment_id: { $exists: false },
        },
        { $set: { status: 'canceled' } },
      );
      return;
    }
    const payment = await this.gateway(
      'payments',
      'POST',
      decryptJson(this.config.piiSecret(), pass.encrypted_payload),
      'pass-hours-' + passId,
    );
    this.assertMeetingPassPayment(pass, payment);
    await passes.updateOne(
      { _id: passId, status: 'pending' },
      {
        $set: {
          provider_payment_id: payment.id,
          payment_url: payment.confirmation?.confirmation_url || null,
          next_check_at: new Date(),
        },
        $unset: { encrypted_payload: '' },
      },
    );
    await this.completeMeetingPass(payment.id, payment);
  }
  private assertMeetingPassPayment(pass: any, payment: any) {
    if (
      payment.metadata?.meeting_pass_id !== pass._id ||
      (pass.provider_payment_id && pass.provider_payment_id !== payment.id) ||
      payment.amount?.currency !== 'RUB' ||
      Math.round(Number(payment.amount?.value) * 100) !== pass.amount_minor
    )
      fail('payment_mismatch', 'Данные платежа не совпадают.');
  }
  private async completeMeetingPass(paymentId: string, payment: any) {
    if (!['succeeded', 'canceled'].includes(payment.status)) return;
    await this.store.command(
      SYSTEM,
      `meeting-pass-result:${paymentId}:${payment.status}`,
      'meeting-pass.result',
      { paymentId },
      async (session) => {
        const passes = this.store.collection('meeting_passes');
        const pass = await passes.findOne(
          { _id: payment.metadata.meeting_pass_id },
          { session },
        );
        if (!pass || pass.status === 'paid') return;
        this.assertMeetingPassPayment(pass, payment);
        const paid = payment.status === 'succeeded';
        const captured = new Date(payment.captured_at || Date.now());
        const moscowOffset = 3 * 3600000;
        const expiry = new Date(+captured + moscowOffset);
        const day = expiry.getUTCDate();
        expiry.setUTCDate(1);
        expiry.setUTCMonth(expiry.getUTCMonth() + 2, 0);
        expiry.setUTCDate(Math.min(day, expiry.getUTCDate()));
        await passes.updateOne(
          { _id: pass._id },
          {
            $set: {
              provider_payment_id: paymentId,
              status: paid ? 'paid' : 'canceled',
              ...(paid && {
                balance_min: pass.minutes,
                paid_at: captured,
                valid_until: new Date(+expiry - moscowOffset),
              }),
            },
            $unset: {
              payment_url: '',
              encrypted_payload: '',
              next_check_at: '',
            },
          },
          { session },
        );
        return { ok: true };
      },
    );
  }
  async kioskSetupStatus() {
    try {
      const config = await this.paymentConfig();
      if (!config.enabled || !config.shop_id || !config.secret_key)
        return 'incomplete';
      if (config.capture === false) return 'capture_required';
      return 'configured';
    } catch {
      return 'unavailable';
    }
  }
  private requireReceiptContact(
    contact: { email?: string; phone?: string },
    status = 409,
  ) {
    if (!contact.email && !contact.phone)
      fail(
        'contact_required',
        'Для чека нужен подтверждённый телефон или почта в профиле Pass.',
        status,
      );
  }
  private async gateway(
    path: string,
    method: 'GET' | 'POST',
    body?: any,
    key?: string,
  ) {
    const cfg = await this.requireGateway();
    const response = await fetch('https://api.yookassa.ru/v3/' + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      headers: {
        Authorization:
          'Basic ' +
          Buffer.from(cfg.shop_id + ':' + cfg.secret_key).toString('base64'),
        'Content-Type': 'application/json',
        ...(key ? { 'Idempotence-Key': key } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok)
      fail('payment_unavailable', 'Не удалось выполнить операцию оплаты.', 503);
    return response.json() as Promise<any>;
  }
  async outstanding(booking: any, session?: ClientSession) {
    const payments = await this.store
      .collection('payments')
      .find({ booking_id: booking.id, status: 'paid' }, { session })
      .toArray();
    return Math.max(
      0,
      booking.total_amount_minor -
        payments.reduce((n, p) => n + Number(p.amount_minor || 0), 0),
    );
  }
  async createPayment(id: number) {
    const row = await this.store.collection('bookings').findOne({ id });
    if (!row || row.status !== 'hold' || row.payment_status === 'paid') return;
    const cfg = await this.paymentConfig();
    const contact = await this.invoiceContact(row);
    const remaining = await this.outstanding(row);
    if (!remaining) return;
    const amount = { value: (remaining / 100).toFixed(2), currency: 'RUB' };
    const returnUrl = new URL(
      String(cfg.return_url || 'https://mstyle.ru/account/bookings/'),
    );
    returnUrl.searchParams.set('tf_yookassa_return', '1');
    returnUrl.searchParams.set('booking_id', String(id));
    returnUrl.searchParams.set('payment_token', row.payment_token);
    const payload: any = {
      amount,
      capture: cfg.capture !== false,
      confirmation: { type: 'redirect', return_url: returnUrl.toString() },
      description: `Бронирование ${row.number}`,
      metadata: {
        booking_id: String(id),
        pass_operation: row.pass_operation_ref,
      },
      payment_method_data: {
        type: row.payment_method === 'qr_code' ? 'sbp' : 'bank_card',
      },
    };
    if (cfg.receipt_enabled)
      payload.receipt = this.receipt(cfg, contact, payload.description, amount);
    await this.store.command(
      SYSTEM,
      'payment-intent:' + id,
      'payment.intent',
      { id },
      async (session) => {
        const fresh = await this.store
          .collection('bookings')
          .findOne({ id }, { session });
        if (!fresh || fresh.status !== 'hold')
          fail('invalid_state', 'Бронь больше не ожидает онлайн-оплаты.');
        await this.store.collection('payment_intents').updateOne(
          { booking_id: id },
          {
            $setOnInsert: {
              booking_id: id,
              amount_minor: remaining,
              operation_ref: row.pass_operation_ref,
              first_requested_at: new Date(),
              encrypted_payload: encryptJson(this.config.piiSecret(), payload),
              provider_key: 'pass-booking-' + id,
            },
          },
          { upsert: true, session },
        );
        return { ok: true };
      },
    );
    const intent = await this.store
      .collection('payment_intents')
      .findOne({ booking_id: id });
    if (intent?.provider_payment_id) {
      await this.checkPayment(intent.provider_payment_id);
      return;
    }
    // YooKassa retains its idempotency key for 24 hours. Never create a second
    // payment after an ambiguous timeout has outlived that window.
    if (
      !intent ||
      Date.now() - new Date(intent.first_requested_at).getTime() >= 23 * 3600000
    ) {
      await this.store.command(
        SYSTEM,
        'payment-uncertain:' + id,
        'payment.uncertain',
        { id },
        async (session) => {
          await this.store.collection('bookings').updateOne(
            { id },
            {
              $set: {
                requires_attention: true,
                attention_reason:
                  'Не удалось определить результат создания платежа. Нужна сверка с ЮKassa.',
              },
              $inc: { revision: 1 },
            },
            { session },
          );
          return { ok: true };
        },
      );
      fail(
        'payment_reconciliation_required',
        'Результат платежа требует проверки администратора.',
      );
    }
    const payment = await this.gateway(
      'payments',
      'POST',
      decryptJson(this.config.piiSecret(), intent.encrypted_payload),
      intent.provider_key,
    );
    await this.attachProviderPayment(id, payment, intent.amount_minor);
    if (payment.status === 'succeeded' || payment.status === 'canceled')
      await this.checkPayment(payment.id);
  }
  private async attachProviderPayment(
    id: number,
    payment: any,
    remaining: number,
  ) {
    if (
      !/^[A-Za-z0-9_-]{8,80}$/.test(payment.id || '') ||
      payment.amount?.currency !== 'RUB' ||
      Math.round(Number(payment.amount?.value) * 100) !== remaining
    )
      fail('payment_mismatch', 'Данные платежа не совпадают.');
    await this.store.command(
      SYSTEM,
      'payment-created:' + payment.id,
      'payment.created',
      { id, paymentId: payment.id },
      async (session) => {
        await this.store.collection('payments').updateOne(
          { provider: 'yookassa', provider_payment_id: payment.id },
          {
            $setOnInsert: {
              id: await this.store.nextId('payments', session),
              booking_id: id,
              provider: 'yookassa',
              provider_payment_id: payment.id,
              status: 'pending',
              amount_minor: remaining,
              currency: 'RUB',
              created_at: sqlNow(),
            },
          },
          { upsert: true, session },
        );
        await this.store
          .collection('payment_intents')
          .updateOne(
            { booking_id: id },
            { $set: { provider_payment_id: payment.id } },
            { session },
          );
        await this.store.collection('bookings').updateOne(
          { id },
          {
            $set: {
              payment_url: payment.confirmation?.confirmation_url || null,
              provider_payment_id: payment.id,
            },
          },
          { session },
        );
        return { ok: true };
      },
    );
  }
  async webhook(payload: any) {
    const id = String(payload?.object?.id || '');
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(id))
      fail('validation_error', 'Некорректный идентификатор платежа.', 400);
    if (!['payment.succeeded', 'payment.canceled'].includes(payload.event))
      return { ok: true, ignored: true };
    // An untrusted webhook is only a hint. Queue it even while cutover is paused;
    // the worker fetches the authenticated provider object before changing money.
    await this.store.transaction(async (session) => {
      await this.store.enqueue(
        'webhook:' + id + ':' + payload.event,
        'payment.check',
        { payment_id: id },
        session,
      );
    });
    return { ok: true };
  }
  async checkPayment(paymentId: string) {
    const payment = await this.gateway(
      'payments/' + encodeURIComponent(paymentId),
      'GET',
    );
    if (payment.id !== paymentId)
      fail('payment_mismatch', 'Данные платежа не совпадают.');
    if (payment.metadata?.meeting_pass_id)
      return this.completeMeetingPass(paymentId, payment);
    if (!['succeeded', 'canceled'].includes(payment.status)) return;
    let local = await this.store
      .collection('payments')
      .findOne({ provider: 'yookassa', provider_payment_id: paymentId });
    if (!local) {
      const bookingId = Number(payment.metadata?.booking_id);
      const intent = Number.isSafeInteger(bookingId)
        ? await this.store
            .collection('payment_intents')
            .findOne({ booking_id: bookingId })
        : null;
      if (!intent || payment.metadata?.pass_operation !== intent.operation_ref)
        return;
      if (
        intent.provider_payment_id &&
        intent.provider_payment_id !== paymentId
      )
        fail('payment_mismatch', 'Получен другой платёж для этой операции.');
      await this.attachProviderPayment(bookingId, payment, intent.amount_minor);
      local = await this.store
        .collection('payments')
        .findOne({ provider: 'yookassa', provider_payment_id: paymentId });
      if (!local) return;
    }
    const amount = Math.round(Number(payment.amount?.value) * 100);
    if (
      payment.id !== paymentId ||
      payment.amount?.currency !== 'RUB' ||
      amount !== local.amount_minor
    )
      fail('payment_mismatch', 'Данные платежа не совпадают.');
    await this.store.command(
      SYSTEM,
      'payment-result:' + paymentId + ':' + payment.status,
      'payment.result',
      { paymentId, status: payment.status },
      async (session) => {
        const row = await this.store
          .collection('bookings')
          .findOne({ id: local.booking_id }, { session });
        if (!row) fail('booking_not_found', 'Бронирование не найдено.', 404);
        if (payment.status === 'canceled') {
          await this.store
            .collection('payments')
            .updateOne(
              { id: local.id, status: { $ne: 'paid' } },
              { $set: { status: 'cancelled', updated_at: sqlNow() } },
              { session },
            );
          if (row.status === 'hold')
            await this.bookings.cancelInTransaction(
              SYSTEM,
              row,
              'Онлайн-оплата отменена',
              session,
            );
          return { ok: true };
        }
        await this.store.collection('payments').updateOne(
          { id: local.id },
          {
            $set: { status: 'paid', paid_at: sqlNow(), updated_at: sqlNow() },
          },
          { session },
        );
        await this.bookings.lockDays(row.room_id, row.segments, session);
        const capturedAt = Date.parse(payment.captured_at || '');
        const paymentTime = Number.isFinite(capturedAt)
          ? capturedAt
          : Date.now();
        const conflict =
          row.status === 'cancelled' ||
          (row.status === 'hold' &&
            !!row.expires_at &&
            parseMoscow(row.expires_at) <= paymentTime) ||
          row.segments.some(
            (segment: { date: string; start_minute: number }) =>
              parseMoscow(segment.date + ' 00:00:00') +
                segment.start_minute * 60000 <=
              paymentTime,
          ) ||
          (
            await this.bookings.conflicts(
              row.room_id,
              row.segments,
              row.id,
              session,
            )
          ).length > 0;
        const remaining = await this.outstanding(row, session);
        let hoursProblem = false;
        const netHours = await this.bookings.hours.refundable(row, session);
        if (!conflict && !remaining && row.writeoff_min > netHours) {
          const required = row.writeoff_min - netHours;
          const account = await this.bookings.hours.ensure(
            row.resource_profile_id,
            session,
          );
          const passBalance =
            row.room?.type === 'meeting'
              ? await this.bookings.hours.passBalance(
                  row.resource_profile_id,
                  row.segments?.at(-1)?.date,
                  session,
                )
              : 0;
          if (
            (row.pass_only ? 0 : this.bookings.hours.available(account)) +
              passBalance <
            required
          )
            hoursProblem = true;
          else {
            await this.bookings.hours.change(
              row.resource_profile_id,
              -required,
              SYSTEM,
              'Списание после онлайн-оплаты',
              row.id,
              session,
            );
            row.hours_debited_min = row.writeoff_min;
          }
        }
        await this.store.collection('bookings').updateOne(
          { id: row.id },
          {
            $set: {
              payment_status: remaining ? 'unpaid' : 'paid',
              paid_at: remaining ? row.paid_at : sqlNow(),
              expires_at: null,
              hours_debited_min: row.hours_debited_min || 0,
              status: ['cancelled', 'completed'].includes(row.status)
                ? row.status
                : conflict
                  ? 'awaiting_resolution'
                  : remaining
                    ? 'awaiting_payment'
                    : row.status === 'confirmed'
                      ? 'confirmed'
                      : 'awaiting_confirmation',
              requires_attention: conflict || hoursProblem,
              attention_reason: conflict
                ? 'Оплата получена после отмены, истечения резерва, начала брони или занятия времени другой бронью.'
                : hoursProblem
                  ? 'Оплата получена; недостаточно часов для отложенного списания.'
                  : '',
              updated_at: sqlNow(),
            },
            $inc: { revision: 1 },
          },
          { session },
        );
        if (!remaining && row.invoice_id)
          await this.store
            .collection('invoices')
            .updateOne(
              { id: row.invoice_id },
              { $set: { status: 'paid', paid_at: sqlNow() } },
              { session },
            );
        await this.store.event(
          'booking',
          row.id,
          'payment.received',
          SYSTEM,
          {
            payment_id: local.id,
            amount_minor: amount,
            requires_attention: conflict || hoursProblem,
          },
          session,
        );
        return { ok: true };
      },
    );
  }
  async invoice(actor: OperationsActor, id: number, input: any, key: string) {
    if (actor.kind !== 'system') {
      requirePermission(actor, 'bookings.finance');
      await this.bookings.identities.assertBooking(
        actor,
        await this.store.collection('bookings').findOne({ id }),
      );
    }
    let invoiceParty:
      | ReturnType<OperationsBookings['identities']['party']>
      | undefined;
    return this.store.command(
      actor,
      key,
      'invoice.create:' + id,
      input,
      async (session) => {
        const booking = await this.store
          .collection('bookings')
          .findOne({ id }, { session });
        if (!booking || booking.status === 'cancelled')
          fail('invalid_state', 'Нельзя выставить счёт для этой брони.');
        if (actor.kind !== 'system') {
          await this.bookings.identities.assertBooking(actor, booking, session);
          if (input.revision != null) checkVersion(booking, input.revision);
        }
        if (booking.profile_id && !booking.declared_booking_payer) {
          const profile = await this.store
            .canonical('profiles')
            .findOne({ profileId: booking.profile_id }, { session });
          if (!profile?.privateDataComplete)
            fail(
              'profile_data_required',
              'Для счёта необходимо заполнить данные резидента.',
            );
        }
        const settings = await this.store
          .collection('settings')
          .findOne({ key: 'invoices' }, { session });
        const issuers = settings?.issuers || [];
        const preferred = booking.profile_id
          ? await this.store
              .collection('profile_policies')
              .findOne({ profile_id: booking.profile_id }, { session })
          : null;
        const issuer =
          issuers.find(
            (x: any) =>
              x.id ===
              Number(
                input.issuer_id ||
                  booking.invoice_issuer_id ||
                  preferred?.preferred_invoice_issuer_id ||
                  settings?.default_issuer_id,
              ),
          ) || issuers[0];
        if (!issuer)
          fail('invoice_issuer_required', 'Не настроен получатель платежа.');
        let invoiceId = booking.invoice_id;
        const prior = invoiceId
          ? await this.store
              .collection('invoices')
              .findOne({ id: invoiceId }, { session })
          : null;
        if (
          !booking?.profile_id &&
          booking?.requisites_complete === false &&
          !input.invoice_party &&
          !prior?.snapshot_id
        )
          fail(
            'profile_data_required',
            'Для счёта нужно заполнить реквизиты заказчика.',
          );
        const outstanding = await this.outstanding(booking, session);
        if (prior && prior.amount_minor !== outstanding && outstanding > 0) {
          if (prior.status === 'issued')
            await this.store
              .collection('invoices')
              .updateOne(
                { id: prior.id, status: 'issued' },
                { $set: { status: 'superseded', updated_at: sqlNow() } },
                { session },
              );
          invoiceId = null;
        }
        invoiceId ||= await this.store.nextId('invoices', session);
        let row = await this.store
          .collection('invoices')
          .findOne({ id: invoiceId }, { session });
        if (!row) {
          const frozen = booking.declared_booking_payer
            ? null
            : booking.profile_id
              ? await (invoiceParty ||= this.bookings.identities.party(
                  {
                    ...actor,
                    kind: 'admin',
                    permissions: ['admin.panel', 'bookings.manage'],
                  },
                  { profile_id: booking.profile_id, payment_method: 'invoice' },
                ))
              : input.invoice_party
                ? await this.bookings.identities.guestInvoiceSnapshot(
                    actor,
                    booking,
                    input.invoice_party,
                    session,
                  )
                : null;
          const due = input.due_at
            ? textValue(input.due_at, 30)
            : paymentPolicy(
                'invoice',
                sqlNow(),
                booking.date,
                booking.start_minute,
                settings?.rules,
              ).due_at;
          row = {
            id: invoiceId,
            booking_id: id,
            booking_render: {
              id: booking.id,
              number: booking.number,
              room: booking.room,
              date: booking.date,
              start_minute: booking.start_minute,
              end_minute: booking.end_minute,
              segments: booking.segments,
            },
            snapshot_id:
              frozen?.pass_snapshot_id ||
              prior?.snapshot_id ||
              booking.pass_snapshot_id,
            profile_type:
              frozen?.profile_type ||
              prior?.profile_type ||
              booking.profile_type,
            legal_form:
              frozen?.legal_form || prior?.legal_form || booking.legal_form,
            invoice_no: String(invoiceId).padStart(5, '0'),
            issuer,
            status: 'issued',
            revision: 1,
            amount_minor: await this.outstanding(booking, session),
            currency: 'RUB',
            due_at: due,
            issued_at: sqlNow(),
            created_at: sqlNow(),
            updated_at: sqlNow(),
          };
          await this.store.collection('invoices').insertOne(row, { session });
          await this.store.collection('bookings').updateOne(
            { id },
            {
              $set: {
                invoice_id: invoiceId,
                invoice_issuer_id: issuer.id,
                ...(booking.payment_policy?.kind === 'invoice' && {
                  'payment_policy.due_at': due,
                  'payment_policy.overdue_state': 'active',
                }),
              },
              $inc: { revision: 1 },
            },
            { session },
          );
        }
        await this.store.event(
          'booking',
          id,
          'invoice.issued',
          actor,
          { invoice_id: invoiceId },
          session,
        );
        const publicRow = { ...row };
        delete publicRow._id;
        return { invoice: publicRow };
      },
    );
  }
  async invoicePdf(actor: OperationsActor, id: number, invoiceId?: number) {
    const row = await this.store.collection('bookings').findOne({ id });
    await this.bookings.identities.assertBooking(actor, row);
    const invoice = await this.store
      .collection('invoices')
      .findOne({ id: invoiceId || row.invoice_id, booking_id: id });
    if (!invoice) fail('invoice_not_found', 'Счёт ещё не выставлен.', 404);
    const snapshot = await this.store
      .canonical('snapshots')
      .findOne({ snapshotId: invoice.snapshot_id || row.pass_snapshot_id });
    if (!snapshot) fail('snapshot_invalid', 'Не найдены реквизиты счёта.');
    const party = decryptJson<any>(
      this.config.piiSecret(),
      snapshot.payloadEnc,
    );
    const bytes = await this.catalog.siteRequest('render-invoice', {
      booking: invoice.booking_render || (await this.bookings.present(row)),
      invoice,
      party: {
        ...party,
        ...(party.billingName && {
          contacts: { ...party.contacts, displayName: party.billingName },
        }),
        profileType: invoice.profile_type || row.profile_type,
        legalForm: invoice.legal_form || row.legal_form,
      },
    });
    return { bytes, name: `Счёт-${invoice.invoice_no}.pdf` };
  }
  private async invoiceContact(booking: any, invoiceId = booking.invoice_id) {
    const invoice = await this.store
      .collection('invoices')
      .findOne({ id: invoiceId, booking_id: booking.id });
    if (invoice?.snapshot_id) {
      const snapshot = await this.store
        .canonical('snapshots')
        .findOne({ snapshotId: invoice.snapshot_id });
      if (snapshot) return this.bookings.identities.contact(snapshot);
    }
    return this.bookings.identities.requester(booking);
  }
  async sendInvoice(
    actor: OperationsActor,
    id: number,
    input: any,
    key: string,
  ) {
    requirePermission(actor, 'bookings.finance');
    await this.bookings.identities.assertBooking(
      actor,
      await this.store.collection('bookings').findOne({ id }),
    );
    return this.store.command(
      actor,
      key,
      'invoice.send:' + id,
      input,
      async (session) => {
        const row = await this.store
          .collection('bookings')
          .findOne({ id }, { session });
        if (!row?.invoice_id)
          fail('invoice_not_found', 'Сначала выставьте счёт.', 404);
        if (row.status === 'cancelled')
          fail(
            'invalid_state',
            'Счёт отменённого бронирования не отправляется.',
          );
        await this.bookings.identities.assertBooking(actor, row, session);
        if (input.revision != null) checkVersion(row, input.revision);
        const contact = await this.invoiceContact(row);
        if (!contact.email)
          fail(
            'email_required',
            'У заказчика не указан email для отправки счёта.',
          );
        await this.store.enqueue(
          'invoice-send:' + id + ':' + key,
          'invoice.send',
          {
            booking_id: id,
            invoice_id: row.invoice_id,
            recipient: contact.email,
          },
          session,
        );
        return { queued: true };
      },
    );
  }
  async sendPaymentLink(
    actor: OperationsActor,
    id: number,
    input: any,
    key: string,
  ) {
    requirePermission(actor, 'bookings.finance');
    const detail = await this.bookings.detail(actor, id);
    if (
      detail.booking.status !== 'hold' ||
      parseMoscow(detail.booking.expires_at) <= Date.now()
    )
      fail('invalid_state', 'Бронь больше не ожидает онлайн-оплаты.');
    if (!detail.booking.requester.email)
      fail('email_required', 'В профиле заказчика нет электронной почты.');
    if (!this.mail.isConfigured())
      fail('mail_unavailable', 'Отправка почты не настроена.', 503);
    return this.store.command(
      actor,
      key,
      `payment-link.send:${id}`,
      input,
      async (session) => {
        const row = await this.store
          .collection('bookings')
          .findOne({ id }, { session });
        await this.bookings.identities.assertBooking(actor, row, session);
        checkVersion(row, input.revision);
        await this.store.enqueue(
          `payment-link-send:${id}:${key}`,
          'payment-link.send',
          { booking_id: id },
          session,
        );
        return { queued: true };
      },
    );
  }
  private async deliverPaymentLink(id: number) {
    const row = await this.store.collection('bookings').findOne({ id });
    if (
      !row ||
      row.status !== 'hold' ||
      parseMoscow(row.expires_at) <= Date.now()
    )
      return;
    if (!row.payment_url?.startsWith('https://'))
      fail('payment_unavailable', 'ЮKassa ещё не подготовила ссылку.', 503);
    const contact = await this.bookings.identities.requester(row);
    await this.mail.sendServiceRequestEmail(
      contact.email,
      `Оплата бронирования ${row.number}`,
      `Здравствуйте!\n\nОплатите бронирование «${row.room.title}» на ${row.date} по ссылке:\n${row.payment_url}`,
    );
  }
  private async expireUnreservedRequests(now: Date) {
    const [date, time] = sqlNow(now).split(' ');
    const [hours, minutes] = time.split(':').map(Number);
    const bookings = this.store.collection('bookings');
    const expired = await bookings
      .find(
        {
          status: 'awaiting_payment',
          payment_status: { $ne: 'paid' },
          paid_at: null,
          $and: [
            {
              $or: [
                {
                  source: 'kiosk',
                  payment_method: { $in: ['cash', 'invoice'] },
                },
                {
                  source: 'site',
                  payment_method: 'invoice',
                  owner_subject: { $type: 'string' },
                },
              ],
            },
          ],
          $or: [
            { date: { $lt: date } },
            { date, start_minute: { $lte: hours * 60 + minutes } },
            {
              source: 'kiosk',
              payment_method: 'invoice',
              profile_type: 'individual',
              created_at: { $lt: `${date} 00:00:00` },
            },
          ],
        },
        { projection: { id: 1, revision: 1 } },
      )
      .sort({ date: 1, start_minute: 1 })
      .limit(20)
      .toArray();
    for (const { id, revision } of expired) {
      await this.store.command(
        SYSTEM,
        `kiosk-cash-expire:${id}:${revision}`,
        'booking.expire',
        { id },
        async (session) => {
          const row = await bookings.findOne({ id, revision }, { session });
          if (
            row &&
            (isExpiredKioskCash(row, +now) ||
              isExpiredInvoiceRequest(row, +now))
          )
            await this.bookings.cancelInTransaction(
              SYSTEM,
              row,
              row.payment_method === 'cash'
                ? 'Время бронирования наступило, оплата наличными не подтверждена.'
                : isStaleIndividualKioskInvoice(row, now)
                  ? 'Неоплаченная заявка прошлых дней. Оплата по счёту в киоске недоступна для физлиц.'
                  : 'Время бронирования наступило, оплата по счёту не подтверждена.',
              session,
            );
          return { ok: true };
        },
      );
    }
  }
  private async completeKioskBookings(now: Date) {
    const updatedAt = sqlNow(now);
    const [date, time] = updatedAt.split(' ');
    const [hours, minutes] = time.split(':').map(Number);
    const filter = {
      source: 'kiosk',
      status: 'awaiting_confirmation',
      payment_status: 'paid',
      requires_attention: { $ne: true },
      date: { $lte: date },
      'segments.0': { $exists: true },
      segments: {
        $not: {
          $elemMatch: {
            $or: [
              { date: { $gt: date } },
              { date, end_minute: { $gt: hours * 60 + minutes } },
            ],
          },
        },
      },
    };
    const bookings = this.store.collection('bookings');
    const ended = await bookings
      .find(filter, { projection: { id: 1, revision: 1 } })
      .sort({ date: 1 })
      .limit(20)
      .toArray();
    for (const { id, revision } of ended) {
      await this.store.command(
        SYSTEM,
        `kiosk-complete:${id}:${revision}`,
        'booking.complete',
        { id },
        async (session) => {
          const result = await bookings.updateOne(
            { id, revision, ...filter },
            {
              $set: {
                status: 'completed',
                expires_at: null,
                updated_at: updatedAt,
              },
              $inc: { revision: 1 },
            },
            { session },
          );
          if (result.modifiedCount)
            await this.store.event(
              'booking',
              id,
              'booking.completed',
              SYSTEM,
              { previous_status: 'awaiting_confirmation' },
              session,
            );
          return { ok: true };
        },
      );
    }
  }
  async tick() {
    if (this.running || (await this.store.ownership())?.mode !== 'pass') return;
    this.running = true;
    try {
      const lease = randomUUID();
      const now = new Date();
      await this.completeKioskBookings(now);
      await this.expireUnreservedRequests(now);
      const job = await this.store.collection('outbox').findOneAndUpdate(
        {
          type: {
            $in: [
              'payment.create',
              'payment.check',
              'meeting-pass.create',
              'payment-link.send',
              'invoice.create',
              'invoice.send',
            ],
          },
          $or: [
            { state: 'pending', retry_at: { $lte: now } },
            { state: 'running', lease_until: { $lt: now } },
          ],
        },
        {
          $set: {
            state: 'running',
            lease,
            lease_until: new Date(Date.now() + 120000),
          },
        },
        { sort: { retry_at: 1 }, returnDocument: 'after' },
      );
      if (job) {
        try {
          if (job.type === 'payment.create')
            await this.createPayment(job.payload.booking_id);
          else if (job.type === 'payment.check')
            await this.checkPayment(job.payload.payment_id);
          else if (job.type === 'meeting-pass.create')
            await this.createMeetingPassPayment(job.payload.pass_id);
          else if (job.type === 'payment-link.send')
            await this.deliverPaymentLink(job.payload.booking_id);
          else if (job.type === 'invoice.create') {
            const booking = await this.store.collection('bookings').findOne(
              { id: job.payload.booking_id },
              {
                projection: {
                  status: 1,
                  payment_method: 1,
                  payment_status: 1,
                },
              },
            );
            if (
              booking?.payment_method === 'invoice' &&
              booking.status !== 'cancelled' &&
              booking.payment_status !== 'paid'
            )
              await this.invoice(SYSTEM, job.payload.booking_id, {}, job.key);
          } else if (job.type === 'invoice.send') {
            const row = await this.store
              .collection('bookings')
              .findOne({ id: job.payload.booking_id });
            if (
              row &&
              row.status !== 'cancelled' &&
              row.invoice_id === job.payload.invoice_id
            ) {
              const contact = await this.invoiceContact(row);
              const pdf = await this.invoicePdf(
                SYSTEM,
                row.id,
                job.payload.invoice_id,
              );
              await this.mail.sendBookingInvoice({
                to: job.payload.recipient || contact.email,
                number: row.number,
                filename: pdf.name,
                content: pdf.bytes,
                messageId: job.key,
              });
            }
          } else fail('unknown_job', 'Неизвестная фоновая операция.', 400);
          await this.store.collection('outbox').updateOne(
            { _id: job._id, lease },
            {
              $set: { state: 'done', completed_at: sqlNow() },
              $unset: { lease: '', lease_until: '' },
            },
          );
        } catch (e) {
          const attempt = (job.attempts || 0) + 1;
          const code =
            (e as any)?.getResponse?.()?.error?.code || 'upstream_unavailable';
          await this.store.collection('outbox').updateOne(
            { _id: job._id, lease },
            {
              $set: {
                state: 'pending',
                attempts: attempt,
                last_error_code: code,
                retry_at: new Date(
                  Date.now() +
                    Math.min(3600000, 10000 * 2 ** Math.min(attempt, 8)),
                ),
              },
              $unset: { lease: '', lease_until: '' },
            },
          );
        }
      }
      const pass = await this.store
        .collection('meeting_passes')
        .findOneAndUpdate(
          {
            status: 'pending',
            next_check_at: { $lte: now },
          },
          { $set: { next_check_at: new Date(+now + 60000) } },
          { sort: { next_check_at: 1 } },
        );
      if (pass)
        await this.checkPayment(pass.provider_payment_id).catch(
          () => undefined,
        );
      const expired = await this.store
        .collection('bookings')
        .find({ status: 'hold', expires_at: { $lte: sqlNow() } })
        .limit(20)
        .toArray();
      for (const row of expired) {
        if (row.provider_payment_id) {
          try {
            await this.checkPayment(row.provider_payment_id);
          } catch {
            continue;
          }
        }
        await this.store.command(
          SYSTEM,
          'expire:' + row.id,
          'booking.expire',
          { id: row.id },
          async (session) => {
            const fresh = await this.store
              .collection('bookings')
              .findOne({ id: row.id }, { session });
            if (
              fresh?.status === 'hold' &&
              parseMoscow(fresh.expires_at) <= Date.now()
            )
              await this.bookings.cancelInTransaction(
                SYSTEM,
                fresh,
                'Истёк срок онлайн-оплаты',
                session,
              );
            return { ok: true };
          },
        );
      }
      const overdue = await this.store
        .collection('bookings')
        .find({
          status: { $nin: ['cancelled', 'blocked'] },
          payment_status: { $ne: 'paid' },
          'payment_policy.kind': { $in: ['invoice', 'postpay'] },
        })
        .limit(200)
        .toArray();
      for (const row of overdue) {
        const policy = row.payment_policy;
        const state =
          policy.kind === 'invoice'
            ? parseMoscow(policy.due_at || '') <= Date.now()
              ? 'overdue'
              : 'active'
            : parseMoscow(policy.postpay_due_at || '') <= Date.now()
              ? 'overdue'
              : parseMoscow(policy.postpay_warn_at || '') <= Date.now()
                ? 'warning'
                : 'active';
        if (state === policy.overdue_state) continue;
        await this.store.command(
          SYSTEM,
          'policy:' + row.id + ':' + row.revision + ':' + state,
          'payment.policy',
          {},
          async (session) => {
            const fresh = await this.store
              .collection('bookings')
              .findOne({ id: row.id }, { session });
            if (
              !fresh ||
              fresh.status === 'cancelled' ||
              fresh.payment_status === 'paid'
            )
              return { skipped: true };
            await this.store.collection('bookings').updateOne(
              { id: row.id },
              {
                $set: {
                  'payment_policy.overdue_state': state,
                  ...(policy.kind === 'postpay'
                    ? {
                        payment_status:
                          state === 'overdue'
                            ? 'overdue'
                            : state === 'warning'
                              ? 'postpay_warning'
                              : 'postpay',
                      }
                    : {}),
                },
                $inc: { revision: 1 },
              },
              { session },
            );
            if (
              state === 'overdue' &&
              policy.kind === 'postpay' &&
              row.profile_id
            )
              await this.store.collection('profile_policies').updateOne(
                { profile_id: row.profile_id },
                {
                  $set: { prepay_required: true, reason: 'postpay_overdue' },
                },
                { upsert: true, session },
              );
            await this.store.event(
              'booking',
              row.id,
              'payment.' + state,
              SYSTEM,
              {},
              session,
            );
            return { ok: true };
          },
        );
      }
      const dueAccounts = await this.store
        .collection('hours_accounts')
        .find({})
        .toArray();
      for (const account of dueAccounts) {
        const profile = await this.store
          .canonical('profiles')
          .findOne({ profileId: account.resource_profile_id });
        if (
          !profile ||
          profile.status !== 'active' ||
          (profile.resourceOwnerProfileId &&
            profile.resourceOwnerProfileId !== profile.profileId)
        )
          continue;
        const policy = profile.memberPolicy || {};
        if (
          account.next_renewal_date > sqlNow().slice(0, 10) &&
          account.monthly_quota_min ===
            (policy.residentHoursMonthlyQuotaMin || 0) &&
          account.reset_day === (policy.residentHoursMonthlyResetDay || 1)
        )
          continue;
        await this.store.command(
          SYSTEM,
          'renew:' +
            account.resource_profile_id +
            ':' +
            account.revision +
            ':' +
            sqlNow().slice(0, 10),
          'hours.renew',
          {},
          async (session) => {
            await this.bookings.hours.ensure(
              account.resource_profile_id,
              session,
            );
            return { ok: true };
          },
        );
      }
    } finally {
      this.running = false;
    }
  }
}
