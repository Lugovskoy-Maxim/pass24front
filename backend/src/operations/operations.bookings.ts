import { Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { OfficeServicesService } from '../office-services/office-services.service';
import { SiteSettingsService } from '../site-settings/site-settings.service';
import { MailService } from '../mail/mail.service';
import { Bitrix24Service } from '../integrations/bitrix24/bitrix24.service';
import { AUTH_CONNECTION } from '../database/auth-database.constants';
import { User, UserDocument } from '../schemas';
import { ClientSession } from 'mongodb';
import { randomUUID } from 'crypto';
import { OperationsStore } from './operations.store';
import { OperationsIdentity } from './operations.identity';
import { OperationsHours } from './operations.hours';
import { OperationsCatalog } from './operations.catalog';
import { MstyleV2Config } from '../integrations/mstyle-v2/mstyle-v2.config';
import { Ids } from '../integrations/mstyle-v2/mstyle-v2.ids';
import {
  bookingCancellationDeadline,
  blocksAvailability,
  isUnreservedBookingRequest,
  bookingNeedsAction,
  BOOKING_STATUSES,
  checkVersion,
  dateValue,
  fail,
  integer,
  isActiveMeetingRoom,
  isWeekend,
  OperationsActor,
  paymentPolicy,
  parseMoscow,
  requirePermission,
  Segment,
  sqlNow,
  textValue,
} from './operations.rules';

const CUSTOMER_CANCELLABLE = new Set([
  'hold',
  'guest_request',
  'awaiting_confirmation',
  'awaiting_payment',
  'confirmed',
  'paid',
]);

const METHODS = [
  'cash',
  'invoice',
  'postpay',
  'card_online',
  'qr_code',
  'balance',
];
@Injectable()
export class OperationsBookings {
  constructor(
    readonly store: OperationsStore,
    readonly identities: OperationsIdentity,
    readonly hours: OperationsHours,
    readonly catalog: OperationsCatalog,
    private readonly config: MstyleV2Config,
    @Optional() private readonly officeServices?: OfficeServicesService,
    @Optional() private readonly siteSettings?: SiteSettingsService,
    @Optional() private readonly mail?: MailService,
    @Optional() private readonly bitrix?: Bitrix24Service,
    @Optional()
    @InjectModel(User.name, AUTH_CONNECTION)
    private readonly userModel?: Model<UserDocument>,
  ) {}

  private async notifyNewBooking(booking: any) {
    if (!this.siteSettings || !this.mail) return;
    let emails = new Set<string>();
    const selectedStaffEmails = new Set<string>();
    try {
      const settings = await this.siteSettings.get();
      emails = new Set<string>(
        (settings.registrationNotifyEmails || [])
          .map((email: string) => email.trim().toLowerCase())
          .filter(Boolean),
      );
      const staffIds = (settings.registrationNotifyUserIds || []).filter(
        (id: string) => /^[a-fA-F0-9]{24}$/.test(id),
      );
      if (staffIds.length && this.userModel) {
        const staff = await this.userModel
          .find({
            _id: { $in: staffIds },
            role: { $in: ['admin', 'security', 'bc_admin'] },
            isActive: { $ne: false },
            email: { $exists: true, $nin: [null, ''] },
          })
          .select('email')
          .lean();
        for (const user of staff) {
          if (!user.email) continue;
          const email = String(user.email).trim().toLowerCase();
          emails.add(email);
          selectedStaffEmails.add(email);
        }
      }
      if (!emails.size) return;
    } catch {
      return;
    }
    const number = booking.number || String(booking.id || '');
    const room = booking.room?.title || 'помещение';
    const time = (minute: number) =>
      `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    const schedule = (booking.segments || [])
      .map(
        (segment: any) =>
          `${segment.date} ${time(segment.start_minute)}–${time(segment.end_minute)}`,
      )
      .join(', ');
    const details = [
      `Новая заявка на бронирование ${number}`,
      '',
      `Помещение: ${room}`,
      `Дата и время: ${schedule || booking.date || '—'}`,
      `Статус: ${booking.status || '—'}`,
    ].join('\n');
    try {
      await this.mail.sendServiceRequestEmail(
        [...emails].join(', '),
        `Новая заявка на бронирование ${number}`,
        details,
      );
    } catch {
      // Notification delivery must not change the result of a committed booking.
    }
    try {
      await this.bitrix?.notifyBookingRecipients(
        [...selectedStaffEmails],
        number,
        room,
        `${this.mail.getPublicAppOrigin()}/admin/booking-requests?id=${booking.id}`,
      );
    } catch {
      // Notification delivery must not change the result of a committed booking.
    }
  }

  private async attendees(
    raw: unknown,
    parentId: string,
    session: ClientSession,
  ) {
    if (raw == null) return [];
    if (!Array.isArray(raw) || raw.length > 50)
      fail('validation_error', 'Некорректный список участников.', 400);
    const items: any[] = [];
    for (const item of raw) {
      const guest = await this.store
        .canonical('guest_parties')
        .findOne({ guestPartyId: item.guest_party_id }, { session });
      const snapshot = await this.identities.snapshot(
        item.snapshot?.snapshotId || item.snapshot_id,
        'guest_party',
        item.guest_party_id,
      );
      const parent = String(guest?.declaration?.parentSnapshotId || '').replace(
        /^(rps|gps)_/,
        'snp_',
      );
      if (parent !== parentId.replace(/^(rps|gps)_/, 'snp_'))
        fail('attendee_invalid', 'Участник не относится к заявке.', 403);
      const contact = this.identities.contact(snapshot);
      items.push({
        ...contact,
        guest_party_id: guest!.guestPartyId,
        snapshot_id: snapshot.snapshotId,
      });
    }
    return items;
  }
  async paidAmount(id: number, session?: ClientSession) {
    return (
      await this.store
        .collection('payments')
        .find({ booking_id: id, status: 'paid' }, { session })
        .toArray()
    ).reduce((n, p) => n + Number(p.amount_minor || 0), 0);
  }
  private canResumeKioskPayment(row: any, subject: string, roomId: number) {
    return (
      row.owner_subject === subject &&
      row.room_id === roomId &&
      row.source === 'kiosk' &&
      row.status === 'hold' &&
      row.payment_status !== 'paid' &&
      ['qr_code', 'card_online'].includes(row.payment_method) &&
      typeof row.payment_token === 'string' &&
      row.payment_token.length > 0 &&
      parseMoscow(row.expires_at || '') > Date.now()
    );
  }
  async resumeKioskPayment(actor: OperationsActor, roomId: number, id: number) {
    if (actor.kind !== 'resident' || !actor.subject)
      fail('forbidden', 'Оплата недоступна.', 403);
    const row = await this.store.collection('bookings').findOne({
      id,
      room_id: roomId,
      owner_subject: actor.subject,
      source: 'kiosk',
    });
    if (!row) fail('booking_not_found', 'Бронирование не найдено.', 404);
    if (!this.canResumeKioskPayment(row, actor.subject, roomId))
      fail(
        'payment_unavailable',
        'Оплату этой брони уже нельзя продолжить. Обновите историю.',
        409,
      );
    return {
      bookingId: row.id,
      bookingNumber: row.number,
      token: row.payment_token,
      amount: row.total_amount_minor,
    };
  }
  async residentHistory(
    actor: OperationsActor,
    page: number,
    kioskRoomId?: number,
  ) {
    const profiles = await this.identities.profileIds(actor);
    const query = {
      status: { $ne: 'blocked' },
      $or: [
        { owner_subject: actor.subject },
        { profile_id: { $in: profiles } },
      ],
    };
    const bookings = this.store.collection('bookings');
    const [rows, total] = await Promise.all([
      bookings
        .find(query, {
          projection: {
            id: 1,
            number: 1,
            room: 1,
            revision: 1,
            office_id: 1,
            office_number: 1,
            segments: 1,
            status: 1,
            payment_status: 1,
            payment_method: 1,
            total_amount_minor: 1,
            hours_debited_min: 1,
            ...(kioskRoomId !== undefined && {
              owner_subject: 1,
              room_id: 1,
              source: 1,
              expires_at: 1,
              payment_token: 1,
            }),
          },
        })
        .sort({ date: -1, start_minute: -1, id: -1 })
        .skip((page - 1) * 20)
        .limit(20)
        .toArray(),
      bookings.countDocuments(query),
    ]);
    const payments = rows.length
      ? await this.store
          .collection('payments')
          .find(
            { booking_id: { $in: rows.map((row) => row.id) }, status: 'paid' },
            {
              projection: { booking_id: 1, payment_method: 1, amount_minor: 1 },
            },
          )
          .toArray()
      : [];
    const byBooking = new Map<
      number,
      { method: string | null; amountMinor: number }[]
    >();
    for (const payment of payments) {
      const items = byBooking.get(payment.booking_id) || [];
      items.push({
        method: payment.payment_method,
        amountMinor: payment.amount_minor,
      });
      byBooking.set(payment.booking_id, items);
    }
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        number: row.number,
        roomTitle: row.room?.title,
        ...(kioskRoomId === undefined && {
          revision: row.revision,
          cancelBeforeMs:
            row.room?.type === 'meeting' && CUSTOMER_CANCELLABLE.has(row.status)
              ? bookingCancellationDeadline(row)
              : null,
        }),
        officeId: row.office_id,
        officeNumber: row.office_number,
        segments: (row.segments || []).map(
          ({ date, start_minute, end_minute }: Segment) => ({
            date,
            start_minute,
            end_minute,
          }),
        ),
        status: BOOKING_STATUSES[row.status] || row.status,
        paymentStatus: row.payment_status,
        paymentMethod: row.payment_method,
        amountMinor: row.total_amount_minor,
        hoursDebitedMinutes: row.hours_debited_min || 0,
        payments: byBooking.get(row.id) || [],
        ...(kioskRoomId !== undefined && {
          canResumePayment:
            !!actor.subject &&
            this.canResumeKioskPayment(row, actor.subject, kioskRoomId),
        }),
      })),
    };
  }
  async list(actor: OperationsActor, query: any = {}) {
    const filter: any = {};
    if (actor.kind === 'admin') {
      requirePermission(actor, 'bookings.manage');
      Object.assign(filter, await this.identities.bookingFilter(actor));
    } else if (actor.kind === 'resident')
      filter.$or = [
        { owner_subject: actor.subject },
        { profile_id: { $in: await this.identities.profileIds(actor) } },
      ];
    else if (actor.kind === 'guest') {
      filter.pass_party_type = 'guest_party';
      filter.pass_party_id = actor.guestPartyId;
    } else fail('forbidden', 'Нет доступа.', 403);
    if (query.room_id) filter.room_id = integer(query.room_id, 'room_id', 1);
    if (query.date) filter['segments.date'] = dateValue(query.date);
    if (query.status) filter.status = textValue(query.status, 32);
    if (query.payment_status)
      filter.payment_status = textValue(query.payment_status, 32);
    if (query.payment_method)
      filter.payment_method = textValue(query.payment_method, 32);
    if (query.party_type)
      filter.pass_party_type = textValue(query.party_type, 32);
    if (query.bc)
      filter['room.business_center.id'] = integer(query.bc, 'bc', 1);
    if (query.room_type) filter['room.type'] = textValue(query.room_type, 32);
    if (actor.kind === 'admin' && query.tab === 'kiosk')
      filter.source = 'kiosk';
    let rows = await this.store
      .collection('bookings')
      .find(filter)
      .sort({ created_at: -1, id: -1 })
      .toArray();
    if (query.tab === 'pending' || query.needs_action === '1')
      rows = rows.filter(bookingNeedsAction);
    if (query.tab === 'conflicts')
      rows = rows.filter((row) => row.requires_attention);
    if (query.tab === 'history')
      rows = rows.filter((row) =>
        ['confirmed', 'paid', 'completed', 'cancelled'].includes(row.status),
      );
    const search = textValue(query.search, 200).toLocaleLowerCase('ru');
    const page = integer(query.page || 1, 'page', 1);
    const perPage = integer(query.per_page || 20, 'per_page', 1, 100);
    const offset = (page - 1) * perPage;
    const presented: any[] = [];
    for (const row of search ? rows : rows.slice(offset, offset + perPage)) {
      const item = await this.present(row);
      if (
        !search ||
        [
          row.number,
          item.requester.name,
          item.requester.phone,
          item.requester.email,
          row.room?.title,
        ]
          .join(' ')
          .toLocaleLowerCase('ru')
          .includes(search)
      )
        presented.push(item);
    }
    return {
      items: search ? presented.slice(offset, offset + perPage) : presented,
      total: search ? presented.length : rows.length,
      page,
      per_page: perPage,
      statuses: BOOKING_STATUSES,
    };
  }
  async present(
    row: any,
    session?: ClientSession,
    requester?: ReturnType<OperationsIdentity['contact']>,
  ) {
    const publicRow = { ...row };
    delete publicRow._id;
    delete publicRow.payment_token;
    const cancellationDeadline = bookingCancellationDeadline(row);
    return {
      ...publicRow,
      cancellation_deadline:
        cancellationDeadline === null
          ? null
          : new Date(cancellationDeadline).toISOString(),
      needs_action: bookingNeedsAction(row),
      status_label: BOOKING_STATUSES[row.status] || row.status,
      requester: requester ?? (await this.identities.requester(row, session)),
      guest: row.pass_party_type === 'guest_party',
    };
  }
  async detail(actor: OperationsActor, id: number, session?: ClientSession) {
    const row = await this.store
      .collection('bookings')
      .findOne({ id }, { session });
    await this.identities.assertBooking(actor, row, session);
    const payments = await this.store
      .collection('payments')
      .find({ booking_id: id }, { session, projection: { _id: 0 } })
      .sort({ id: 1 })
      .toArray();
    const invoice = row.invoice_id
      ? await this.store
          .collection('invoices')
          .findOne({ id: row.invoice_id }, { session, projection: { _id: 0 } })
      : null;
    const history = await this.store
      .collection('events')
      .find(
        { entity: 'booking', entity_id: id },
        { session, projection: { _id: 0 } },
      )
      .sort({ id: 1 })
      .toArray();
    const account = row.resource_profile_id
      ? await this.store
          .collection('hours_accounts')
          .findOne(
            { resource_profile_id: row.resource_profile_id },
            { session, projection: { _id: 0 } },
          )
      : null;
    return {
      booking: await this.present(row, session),
      payments,
      invoice,
      history,
      hours_account: account,
      refundable_hours_min: await this.hours.refundable(row, session!),
    };
  }
  async lockDays(roomId: number, segments: Segment[], session: ClientSession) {
    for (const date of [...new Set(segments.map((s) => s.date))].sort()) {
      await this.store
        .collection('room_days')
        .updateOne(
          { room_id: roomId, date },
          { $inc: { revision: 1 } },
          { upsert: true, session },
        );
    }
  }
  async conflicts(
    roomId: number,
    segments: Segment[],
    exceptId = 0,
    session?: ClientSession,
  ) {
    const rows = await this.store
      .collection('bookings')
      .find(
        {
          room_id: roomId,
          id: { $ne: exceptId },
          'segments.date': { $in: segments.map((s) => s.date) },
        },
        { session },
      )
      .toArray();
    return rows.filter(
      (row) =>
        blocksAvailability(row) &&
        row.segments.some((busy: Segment) =>
          segments.some(
            (s) =>
              s.date === busy.date &&
              s.start_minute < busy.end_minute &&
              s.end_minute > busy.start_minute,
          ),
        ),
    );
  }
  async assertAvailable(
    roomId: number,
    segments: Segment[],
    exceptId: number,
    session: ClientSession,
  ) {
    await this.lockDays(roomId, segments, session);
    if ((await this.conflicts(roomId, segments, exceptId, session)).length)
      fail(
        'slot_conflict',
        'Выбранное время уже занято. Обновите доступные интервалы.',
      );
  }
  async availability(
    roomId: number,
    date: string,
    includeBookingIds = false,
    selfService = false,
  ) {
    dateValue(date);
    const catalog = await this.catalog.get();
    const room = catalog.rooms.find((r: any) => r.id === roomId);
    if (!room) fail('room_not_found', 'Помещение не найдено.', 404);
    const rows = await this.store
      .collection('bookings')
      .find({ room_id: roomId, 'segments.date': date })
      .toArray();
    const ranges = rows
      .filter((row) => blocksAvailability(row))
      .flatMap((row) =>
        row.segments
          .filter((s: Segment) => s.date === date)
          .map((s: Segment) => ({
            ...s,
            ...(includeBookingIds && { booking_id: row.id }),
            slot_state:
              row.status === 'blocked'
                ? 'blocked'
                : row.status === 'hold'
                  ? 'hold'
                  : row.payment_status === 'paid'
                    ? 'paid'
                    : 'reserved',
            hold_until: row.expires_at || null,
          })),
      );
    const slots: any[] = [];
    const cfg = room.config;
    const step = cfg.slot_step_min || 30;
    const workStart = selfService
      ? Math.ceil(cfg.work_start_minute / step) * step
      : cfg.work_start_minute;
    const workEnd = selfService
      ? Math.floor(cfg.work_end_minute / step) * step
      : cfg.work_end_minute;
    const defaultState = selfService && isWeekend(date) ? 'blocked' : 'free';
    for (let start = workStart; start < workEnd; start += step) {
      const end = Math.min(start + step, workEnd);
      const range = ranges.find(
        (r) => start < r.end_minute && end > r.start_minute,
      );
      slots.push({
        start_minute: start,
        end_minute: end,
        state: range?.slot_state || defaultState,
        hold_until: range?.hold_until || null,
        ...(includeBookingIds && range && { booking_id: range.booking_id }),
      });
    }
    return {
      room_id: roomId,
      date,
      room,
      slots,
      busy_ranges: ranges,
      catalog_version: catalog.version,
    };
  }
  async adminCatalog(actor: OperationsActor) {
    requirePermission(actor, 'bookings.manage');
    const catalog = await this.catalog.get();
    const scope = await this.identities.bookingScope(actor);
    return scope
      ? {
          ...catalog,
          rooms: catalog.rooms.filter(
            (room: any) =>
              scope.roomIds.includes(room.id) ||
              scope.businessCenterIds.includes(room.business_center?.id),
          ),
        }
      : catalog;
  }
  async pricedCatalog(actor: OperationsActor, input: any) {
    const source =
      actor.kind === 'admin'
        ? await this.adminCatalog(actor)
        : await this.catalog.get();
    const catalog =
      actor.kind === 'resident'
        ? { ...source, rooms: source.rooms.filter(isActiveMeetingRoom) }
        : source;
    if (!this.officeServices) return catalog;
    if (!input.profile_id)
      return this.officeServices.hourlyMeetingCatalog(catalog, false);
    const { profile, resource } = await this.identities.profile(
      actor,
      input.profile_id,
    );
    const officeCatalog = await this.officeServices.bookingCatalog(
      catalog,
      {
        ...profile,
        officeIds: [
          ...new Set([
            ...(profile.officeIds || []),
            ...(resource.officeIds || []),
          ]),
        ],
      },
      input.office_id,
    );
    return officeCatalog.office_id
      ? this.officeServices.hourlyMeetingCatalog(officeCatalog, true)
      : officeCatalog;
  }
  async publicCatalog() {
    const catalog = await this.catalog.get();
    return this.officeServices
      ? this.officeServices.hourlyMeetingCatalog(catalog, false)
      : catalog;
  }
  private assertBookingDays(
    actor: OperationsActor,
    quote: ReturnType<OperationsCatalog['quote']>,
  ) {
    if (
      actor.kind !== 'admin' &&
      quote.segments.some((segment) => isWeekend(segment.date))
    )
      fail(
        'weekend_booking',
        'Для бронирования на выходные обратитесь к администратору.',
        422,
      );
  }
  async quote(actor: OperationsActor, input: any) {
    const quote = this.catalog.quote(
      await this.pricedCatalog(actor, input),
      input,
    );
    this.assertBookingDays(actor, quote);
    if (input.profile_id) {
      const { resource } = await this.identities.profile(
        actor,
        input.profile_id,
      );
      const account = await this.store
        .collection('hours_accounts')
        .findOne({ resource_profile_id: resource.profileId });
      const passBalance =
        quote.room.type === 'meeting'
          ? await this.hours.passBalance(
              resource.profileId,
              quote.segments.at(-1)!.date,
            )
          : 0;
      if (quote.pass_only && quote.writeoff_min > passBalance)
        fail('hours_not_available', 'Недостаточно часов по абонементу.', 400);
      return {
        ...quote,
        available_balance_min:
          (account && !quote.pass_only ? this.hours.available(account) : 0) +
          passBalance,
      };
    }
    return quote;
  }
  private initialPayment(method: string, amount: number, guest: boolean) {
    if (guest)
      return {
        status: 'guest_request',
        payment_status: 'unpaid',
        payment_method: ['cash', 'invoice'].includes(method)
          ? method
          : 'invoice',
        expires_at: null,
      };
    if (amount === 0)
      return {
        status: 'awaiting_confirmation',
        payment_status: 'paid',
        payment_method: method,
        expires_at: null,
      };
    if (['card_online', 'qr_code'].includes(method))
      return {
        status: 'hold',
        payment_status: 'unpaid',
        payment_method: method,
        expires_at: sqlNow(new Date(Date.now() + 15 * 60000)),
      };
    return {
      status: 'awaiting_payment',
      payment_status: method === 'postpay' ? 'postpay' : 'unpaid',
      payment_method: method,
      expires_at: null,
    };
  }
  async create(
    actor: OperationsActor,
    input: any,
    key: string,
    validateHold?: (contact: {
      email?: string;
      phone?: string;
    }) => Promise<void>,
    source?: 'kiosk',
  ) {
    if (actor.kind === 'admin') requirePermission(actor, 'bookings.manage');
    const receipt = await this.store.receipt(
      actor,
      key,
      'booking.create',
      input,
    );
    if (receipt) {
      await this.identities.assertBooking(
        actor,
        await this.store.collection('bookings').findOne({
          id: receipt.result.booking.id,
        }),
      );
      return receipt.result;
    }
    if (
      ['postpay', 'cash', 'invoice'].includes(input.payment_method) &&
      input.profile_id
    ) {
      const policy = await this.store
        .collection('profile_policies')
        .findOne({ profile_id: input.profile_id });
      if (policy?.prepay_required)
        fail('prepay_required', 'Для этого профиля требуется предоплата.');
    }
    if (!METHODS.includes(input.payment_method))
      fail('validation_error', 'Выберите способ оплаты.', 400);
    const catalog = await this.pricedCatalog(actor, input);
    const quote = {
      ...this.catalog.quote(catalog, input),
      office_id: catalog.office_id || input.office_id || null,
      office_number: catalog.office_number || null,
    };
    this.assertBookingDays(actor, quote);
    if (
      quote.segments.some(
        (s) =>
          parseMoscow(
            s.date +
              ' ' +
              String(Math.floor(s.start_minute / 60)).padStart(2, '0') +
              ':' +
              String(s.start_minute % 60).padStart(2, '0') +
              ':00',
          ) <= Date.now(),
      )
    )
      fail(
        'slot_in_past',
        'Нельзя оформить бронирование на прошедшее время.',
        400,
      );
    if (
      input.pricing_fingerprint &&
      input.pricing_fingerprint !== quote.pricing_fingerprint
    )
      fail('price_changed', 'Стоимость изменилась. Обновите расчёт.');
    let partyPromise: ReturnType<OperationsIdentity['party']> | undefined;
    const result = await this.store.command(
      actor,
      key,
      'booking.create',
      input,
      async (session) => {
        const { requester, ...party } =
          actor.kind === 'admin' && input.guest && !input.guest_party_id
            ? await this.identities.declaredGuest(actor, input.guest, session)
            : await (partyPromise ||= this.identities.party(actor, input));
        if (quote.writeoff_min && !party.resource_profile_id)
          fail(
            'insufficient_balance',
            'Резидентские часы доступны только резидентам.',
            400,
          );
        if (quote.writeoff_min)
          await this.identities.assertCanSpendHours(
            actor,
            party.profile_id!,
            session,
          );
        const payment = this.initialPayment(
          input.payment_method,
          quote.total_amount_minor,
          party.pass_party_type === 'guest_party' &&
            !(
              actor.kind === 'admin' &&
              quote.total_amount_minor > 0 &&
              ['qr_code', 'card_online'].includes(input.payment_method)
            ),
        );
        if (
          actor.kind === 'admin' &&
          payment.status === 'hold' &&
          quote.segments.some((segment) => isWeekend(segment.date))
        ) {
          const start =
            Date.parse(`${quote.date}T00:00:00+03:00`) +
            quote.start_minute * 60000;
          payment.expires_at = sqlNow(
            new Date(Math.min(start, Date.now() + 24 * 3600000)),
          );
        }
        if (payment.status === 'hold' && validateHold)
          await validateHold(requester);
        if (
          actor.kind === 'resident' &&
          payment.payment_method === 'invoice' &&
          quote.total_amount_minor > 0
        ) {
          const settings = await this.store
            .collection('settings')
            .findOne({ key: 'invoices' }, { session });
          if (!settings?.issuers?.length)
            fail('invoice_issuer_required', 'Не настроен получатель платежа.');
        }
        const id = await this.store.nextId('bookings', session);
        if (payment.status !== 'guest_request')
          await this.assertAvailable(quote.room_id, quote.segments, 0, session);
        const operationRef = {
          sourceSystem: 'mstyle',
          environment: this.config.environment(),
          operationType: 'booking',
          operationId: 'pass-' + id,
        };
        await this.store.canonical('snapshot_bindings').insertOne(
          {
            bindingId: Ids.binding(),
            snapshotId: party.pass_snapshot_id,
            operationRef,
            bindingRevision: 1,
            status: 'bound',
            boundAt: new Date().toISOString(),
          },
          { session },
        );
        const now = sqlNow();
        const row = {
          id,
          number: 'B-' + String(id).padStart(5, '0'),
          ...quote,
          ...party,
          ...payment,
          client_profile_id: input.client_profile_id || null,
          pass_principal_id: input.pass_principal_id || null,
          pass_operation_ref: operationRef.operationId,
          operation_ref: operationRef,
          source: source ?? (actor.kind === 'admin' ? 'admin' : 'site'),
          comment_client: textValue(input.comment_client, 5000),
          comment_admin: '',
          attendees: await this.attendees(
            input.attendees,
            party.pass_snapshot_id,
            session,
          ),
          payment_policy: paymentPolicy(
            payment.payment_method,
            now,
            quote.date,
            quote.start_minute,
            catalog.invoice_settings,
          ),
          invoice_id: null,
          revision: 1,
          created_at: now,
          updated_at: now,
          paid_at: payment.payment_status === 'paid' ? now : null,
          hours_debited_min: 0,
          payment_token: randomUUID(),
          requires_attention: false,
          meta_json: '{}',
        };
        const guests = [
          ...row.attendees.map((a) => ({
            id: a.guest_party_id,
            snapshotId: a.snapshot_id,
            participant: true,
          })),
          ...(party.pass_party_type === 'guest_party'
            ? [
                {
                  id: party.pass_party_id,
                  snapshotId: party.pass_snapshot_id,
                  participant: false,
                },
              ]
            : []),
        ];
        for (const guest of guests) {
          const current = await this.store
            .canonical('guest_parties')
            .findOne({ guestPartyId: guest.id }, { session });
          if (current?.operationLink)
            fail('guest_already_booked', 'Гость уже привязан к другой заявке.');
          const operationLink = {
            schemaVersion: '2.0',
            id: Ids.operationLink(),
            operationRef,
            snapshotId: guest.snapshotId,
            ...(guest.participant
              ? {
                  participantRole: 'participant',
                  parentSnapshotId: party.pass_snapshot_id,
                }
              : {}),
            revision: 1,
            createdAt: new Date().toISOString(),
            eventIds: [],
          };
          await this.store.canonical('guest_parties').updateOne(
            { guestPartyId: guest.id },
            {
              $set: { status: 'booked', operationLink },
              $inc: { revision: 1 },
            },
            { session },
          );
        }
        const deferredHours =
          payment.status === 'hold' || isUnreservedBookingRequest(row);
        if (quote.writeoff_min && !deferredHours) {
          await this.hours.change(
            party.resource_profile_id!,
            -quote.writeoff_min,
            actor,
            'Списание при оформлении бронирования',
            id,
            session,
            undefined,
            quote.room.type === 'meeting'
              ? quote.segments.at(-1)!.date
              : undefined,
            quote.pass_only,
          );
          row.hours_debited_min = quote.writeoff_min;
        } else if (quote.writeoff_min) {
          const account = await this.hours.ensure(
            party.resource_profile_id!,
            session,
          );
          const passBalance =
            quote.room.type === 'meeting'
              ? await this.hours.passBalance(
                  party.resource_profile_id!,
                  quote.segments.at(-1)!.date,
                  session,
                )
              : 0;
          if (
            (quote.pass_only ? 0 : this.hours.available(account)) +
              passBalance <
            quote.writeoff_min
          )
            fail('insufficient_balance', 'Недостаточно резидентских часов.');
        }
        await this.store.collection('bookings').insertOne(row, { session });
        if (payment.status === 'hold')
          await this.store.enqueue(
            'payment-create:' + id,
            'payment.create',
            { booking_id: id },
            session,
          );
        if (
          payment.payment_method === 'invoice' &&
          payment.status !== 'guest_request' &&
          quote.total_amount_minor > 0
        )
          await this.store.enqueue(
            'invoice-create:' + id,
            'invoice.create',
            { booking_id: id },
            session,
          );
        await this.store.event(
          'booking',
          id,
          'booking.created',
          actor,
          {
            status: row.status,
            amount_minor: row.total_amount_minor,
            hours_min: row.hours_debited_min,
            ...(input.booking_rules_accepted === true && {
              booking_rules_accepted: true,
            }),
          },
          session,
        );
        return {
          // A newly issued resident snapshot can be newer than this transaction's read view.
          booking: await this.present(row, session, requester),
          payment: {
            flow:
              row.status === 'hold'
                ? 'payment_gateway'
                : row.payment_status === 'paid'
                  ? 'success'
                  : 'manual_confirmation',
            pending: row.status === 'hold',
            booking_id: id,
            payment_token: row.payment_token,
          },
        };
      },
    );
    void this.notifyNewBooking(result.booking).catch(() => undefined);
    return result;
  }
  async action(
    actor: OperationsActor,
    id: number,
    action: string,
    input: any,
    key: string,
  ) {
    requirePermission(
      actor,
      action === 'mark-paid' ? 'bookings.finance' : 'bookings.manage',
    );
    await this.identities.assertBooking(
      actor,
      await this.store.collection('bookings').findOne({ id }),
    );
    return this.store.command(
      actor,
      key,
      'booking.' + action + ':' + id,
      input,
      async (session) => {
        const row = await this.store
          .collection('bookings')
          .findOne({ id }, { session });
        await this.identities.assertBooking(actor, row, session);
        checkVersion(row, input.revision);
        const lateInvoice =
          action === 'mark-paid' &&
          row.payment_method === 'invoice' &&
          !!row.invoice_id &&
          row.status === 'cancelled';
        if (
          row.status === 'cancelled' &&
          !lateInvoice &&
          !['cancel', 'resolve-attention', 'comment'].includes(action)
        )
          fail('invalid_state', 'Бронирование отменено.');
        if (
          row.status === 'completed' &&
          !['resolve-attention', 'comment'].includes(action)
        )
          fail('invalid_state', 'Бронирование завершено.');
        if (action === 'cancel') {
          return this.cancelInTransaction(
            actor,
            row,
            textValue(input.reason, 1000, true),
            session,
            input.refund_hours === true,
          );
        }
        if (action === 'confirm') {
          if (row.payment_method !== 'postpay' && row.payment_status !== 'paid')
            fail('payment_required', 'Сначала отметьте оплату.');
          if (row.writeoff_min > (await this.hours.refundable(row, session)))
            fail(
              'hours_required',
              'Сначала спишите недостающие резидентские часы.',
            );
          if (row.status === 'blocked')
            fail('invalid_state', 'Блокировку нельзя подтвердить.');
          await this.assertAvailable(row.room_id, row.segments, id, session);
          await this.store.collection('bookings').updateOne(
            { id },
            {
              $set: {
                status: 'confirmed',
                expires_at: null,
                requires_attention: false,
                updated_at: sqlNow(),
              },
              $inc: { revision: 1 },
            },
            { session },
          );
        } else if (action === 'mark-paid') {
          if (!['cash', 'invoice', 'postpay'].includes(row.payment_method))
            fail(
              'invalid_state',
              'Онлайн-оплату подтверждает платёжный провайдер.',
            );
          if (row.payment_status !== 'paid') {
            const deferred = isUnreservedBookingRequest(row);
            await this.lockDays(row.room_id, row.segments, session);
            const occupied =
              (await this.conflicts(row.room_id, row.segments, id, session))
                .length > 0;
            const elapsed =
              (deferred || row.payment_method === 'invoice') &&
              row.segments.some(
                (slot: Segment) =>
                  parseMoscow(slot.date + ' 00:00:00') +
                    slot.start_minute * 60_000 <=
                  Date.now(),
              );
            if (deferred && row.payment_method === 'cash') {
              if (elapsed)
                fail(
                  'slot_in_past',
                  'Выбранное время уже началось. Измените заявку перед приёмом оплаты.',
                  409,
                );
              if (occupied)
                fail('slot_conflict', 'Выбранное время уже занято.');
            }
            const conflict = lateInvoice || occupied || elapsed;
            let hoursProblem = false;
            if (deferred && !conflict) {
              const remainingHours =
                row.writeoff_min > 0
                  ? row.writeoff_min -
                    (await this.hours.refundable(row, session))
                  : 0;
              if (remainingHours > 0) {
                const account = await this.hours.ensure(
                  row.resource_profile_id,
                  session,
                );
                const passBalance =
                  row.room?.type === 'meeting'
                    ? await this.hours.passBalance(
                        row.resource_profile_id,
                        row.segments.at(-1)?.date,
                        session,
                      )
                    : 0;
                hoursProblem =
                  (row.pass_only ? 0 : this.hours.available(account)) +
                    passBalance <
                  remainingHours;
                if (!hoursProblem) {
                  await this.hours.change(
                    row.resource_profile_id,
                    -remainingHours,
                    actor,
                    'Списание при подтверждении оплаты заявки из киоска',
                    id,
                    session,
                    undefined,
                    row.room?.type === 'meeting'
                      ? row.segments.at(-1)?.date
                      : undefined,
                    row.pass_only,
                  );
                  row.hours_debited_min =
                    (row.hours_debited_min || 0) + remainingHours;
                } else if (row.payment_method === 'cash') {
                  fail(
                    'insufficient_balance',
                    'Недостаточно часов для бронирования.',
                  );
                }
              }
            }
            await this.store.collection('payments').insertOne(
              {
                id: await this.store.nextId('payments', session),
                booking_id: id,
                provider: 'admin_manual',
                payment_method: row.payment_method,
                amount_minor: Math.max(
                  0,
                  row.total_amount_minor - (await this.paidAmount(id, session)),
                ),
                currency: 'RUB',
                status: 'paid',
                paid_at: sqlNow(),
                note: textValue(input.note, 1000),
                actor_ref: actor.ref,
              },
              { session },
            );
            await this.store.collection('bookings').updateOne(
              { id },
              {
                $set: {
                  payment_status: 'paid',
                  ...(deferred && {
                    hours_debited_min: row.hours_debited_min,
                  }),
                  paid_at: sqlNow(),
                  expires_at: null,
                  status: lateInvoice
                    ? 'cancelled'
                    : conflict || hoursProblem
                      ? 'awaiting_resolution'
                      : row.status === 'confirmed'
                        ? 'confirmed'
                        : 'awaiting_confirmation',
                  requires_attention: conflict || hoursProblem,
                  attention_reason: conflict
                    ? 'Оплата получена после отмены, начала или занятия времени другой бронью.'
                    : hoursProblem
                      ? 'Оплата получена, но резидентских часов недостаточно.'
                      : '',
                  updated_at: sqlNow(),
                },
                $inc: { revision: 1 },
              },
              { session },
            );
            if (row.invoice_id)
              await this.store
                .collection('invoices')
                .updateOne(
                  { id: row.invoice_id },
                  { $set: { status: 'paid', paid_at: sqlNow() } },
                  { session },
                );
          }
        } else if (action === 'resolve-attention') {
          requirePermission(actor, 'bookings.finance');
          const reason = textValue(input.reason, 1000, true);
          if (row.status === 'awaiting_resolution')
            fail(
              'conflict_unresolved',
              'Сначала измените время или отмените заявку.',
            );
          if (
            row.status !== 'cancelled' &&
            row.writeoff_min > (await this.hours.refundable(row, session))
          )
            fail('hours_required', 'Сначала исправьте списание часов.');
          await this.store.collection('bookings').updateOne(
            { id },
            {
              $set: {
                requires_attention: false,
                attention_resolution: reason,
                updated_at: sqlNow(),
              },
              $inc: { revision: 1 },
            },
            { session },
          );
        } else if (action === 'comment') {
          await this.store.collection('bookings').updateOne(
            { id },
            {
              $set: {
                comment_admin: textValue(input.comment_admin, 5000),
                updated_at: sqlNow(),
              },
              $inc: { revision: 1 },
            },
            { session },
          );
        } else fail('not_found', 'Действие не найдено.', 404);
        await this.store.event(
          'booking',
          id,
          'booking.' + action,
          actor,
          { previous_status: row.status },
          session,
        );
        return this.detail(actor, id, session);
      },
    );
  }
  private assertCancellationAllowed(row: any) {
    const deadline = bookingCancellationDeadline(row);
    if (deadline !== null && Date.now() >= deadline)
      fail(
        'cancellation_deadline_passed',
        'Отменить бронирование можно только более чем за 2 часа до начала.',
      );
  }
  async cancelInTransaction(
    actor: OperationsActor,
    row: any,
    reason: string,
    session: ClientSession,
    refundHours?: boolean,
  ) {
    if (row.status === 'cancelled') return this.detail(actor, row.id, session);
    await this.lockDays(row.room_id, row.segments, session);
    const deadline = bookingCancellationDeadline(row);
    const shouldRefund =
      refundHours === undefined ||
      (refundHours && deadline !== null && Date.now() <= deadline);
    const refunded = shouldRefund
      ? await this.hours.refund(
          row,
          actor,
          'Отмена бронирования: ' + reason,
          session,
        )
      : 0;
    await this.store.collection('bookings').updateOne(
      { id: row.id },
      {
        $set: {
          status: 'cancelled',
          expires_at: null,
          cancellation_reason: reason,
          hours_debited_min: shouldRefund ? 0 : (row.hours_debited_min ?? 0),
          updated_at: sqlNow(),
          requires_attention: (await this.paidAmount(row.id, session)) > 0,
        },
        $inc: { revision: 1 },
      },
      { session },
    );
    if (row.invoice_id)
      await this.store
        .collection('invoices')
        .updateOne(
          { id: row.invoice_id, status: 'issued' },
          { $set: { status: 'cancelled', updated_at: sqlNow() } },
          { session },
        );
    await this.store.event(
      'booking',
      row.id,
      'booking.cancelled',
      actor,
      {
        reason,
        hours_refunded_min: refunded,
        monetary_refund_performed: false,
      },
      session,
    );
    return this.detail(actor, row.id, session);
  }
  async customerCancel(
    actor: OperationsActor,
    id: number,
    input: any,
    key: string,
    meetingOnly = false,
  ) {
    await this.identities.assertBooking(
      actor,
      await this.store.collection('bookings').findOne({ id }),
    );
    return this.store.command(
      actor,
      key,
      'booking.cancel:' + id,
      input,
      async (session) => {
        const row = await this.store
          .collection('bookings')
          .findOne({ id }, { session });
        await this.identities.assertBooking(actor, row, session);
        if (input.revision != null) checkVersion(row, input.revision);
        if (
          (!CUSTOMER_CANCELLABLE.has(row.status) &&
            row.status !== 'cancelled') ||
          (meetingOnly &&
            (row.room?.type !== 'meeting' ||
              bookingCancellationDeadline(row) === null))
        )
          fail('invalid_state', 'Эту бронь нельзя отменить.');
        this.assertCancellationAllowed(row);
        return this.cancelInTransaction(
          actor,
          row,
          textValue(
            input.reason || input.comment || 'Отмена из личного кабинета',
            1000,
          ),
          session,
        );
      },
    );
  }
  async change(
    actor: OperationsActor,
    id: number,
    kind: 'edit' | 'transfer' | 'extend',
    input: any,
    key: string,
  ) {
    if (actor.kind === 'admin') requirePermission(actor, 'bookings.manage');
    const original = await this.store.collection('bookings').findOne({ id });
    await this.identities.assertBooking(actor, original);
    const receipt = await this.store.receipt(
      actor,
      key,
      'booking.' + kind + ':' + id,
      input,
    );
    if (receipt) return receipt.result;
    const data = {
      ...original,
      ...input,
      profile_id: original.profile_id,
      services: input.services ?? original.services,
    };
    if (kind === 'extend') {
      const segments = original.segments.map((s: any) => ({ ...s }));
      segments[segments.length - 1].end_minute = integer(
        input.end_minute,
        'end_minute',
        segments[segments.length - 1].end_minute + 1,
        1440,
      );
      data.segments = segments;
    }
    if (kind === 'transfer' || kind === 'extend') {
      const duration = data.segments.reduce(
        (sum: number, seg: Segment) => sum + seg.end_minute - seg.start_minute,
        0,
      );
      const extra = Math.max(0, duration - original.duration_min);
      const additional =
        input.payment_method === 'balance'
          ? extra
          : integer(input.writeoff_min || 0, 'writeoff_min', 0, extra);
      data.writeoff_min =
        Math.max(
          0,
          original.hours_debited_min -
            Math.max(0, original.duration_min - duration),
        ) + additional;
      // The cabinet sends hours for the ADDED time, never for the whole booking.
      // Avoid the catalog's full-balance shortcut when only an extension is paid in hours.
      if (data.payment_method === 'balance') data.payment_method = 'cash';
    }
    const catalog = await this.pricedCatalog(actor, data);
    const quote = this.catalog.quote(
      catalog,
      kind === 'extend' ? { ...data, services: [] } : data,
      original.hours_debited_min || 0,
    );
    this.assertBookingDays(actor, quote);
    if (kind === 'extend' || kind === 'transfer') {
      // Charge only the positive adjustment, retaining all previously applied prices.
      // A shorter reservation refunds hours; monetary refunds remain a separate decision.
      const extra = Math.max(0, quote.duration_min - original.duration_min);
      const additionalHours = Math.max(
        0,
        quote.writeoff_min - original.hours_debited_min,
      );
      const cfg = quote.room.config;
      const price = (minutes: number) =>
        minutes <= 0
          ? 0
          : cfg.price_unit === 'hour'
            ? Math.round((cfg.price_amount_minor * minutes) / 60)
            : cfg.price_amount_minor;
      const oldQuote =
        kind === 'transfer'
          ? this.catalog.quote(catalog, {
              ...original,
              payment_method: 'cash',
              writeoff_min: 0,
            })
          : null;
      const baseDelta =
        kind === 'extend'
          ? price(extra)
          : Math.max(0, quote.base_amount_minor - oldQuote!.base_amount_minor);
      const paidDelta =
        kind === 'extend'
          ? price(extra - additionalHours)
          : Math.max(0, baseDelta - price(additionalHours));
      const serviceDelta = oldQuote
        ? Math.max(
            0,
            quote.services_amount_minor - oldQuote.services_amount_minor,
          )
        : 0;
      quote.base_amount_minor = original.base_amount_minor + baseDelta;
      quote.services_amount_minor =
        original.services_amount_minor + serviceDelta;
      quote.discount_minor =
        (original.discount_minor || 0) + baseDelta - paidDelta;
      quote.total_amount_minor =
        original.total_amount_minor + paidDelta + serviceDelta;
      if (kind === 'extend') quote.services = original.services;
    }
    if (
      kind !== 'extend' &&
      quote.segments.some(
        (s) =>
          parseMoscow(s.date + ' 00:00:00') + s.start_minute * 60000 <=
          Date.now(),
      )
    )
      fail('slot_in_past', 'Нельзя переносить бронь на прошедшее время.', 400);
    if (
      kind === 'extend' &&
      original.segments.every(
        (s: Segment) =>
          parseMoscow(s.date + ' 00:00:00') + s.end_minute * 60000 <=
          Date.now(),
      )
    )
      fail('invalid_state', 'Завершённую бронь нельзя продлить.');
    if (
      input.pricing_fingerprint &&
      input.pricing_fingerprint !== quote.pricing_fingerprint
    )
      fail('price_changed', 'Стоимость изменилась. Обновите расчёт.');
    return this.store.command(
      actor,
      key,
      'booking.' + kind + ':' + id,
      input,
      async (session) => {
        const row = await this.store
          .collection('bookings')
          .findOne({ id }, { session });
        await this.identities.assertBooking(actor, row, session);
        checkVersion(row, input.revision ?? original.revision);
        if (
          ![
            'confirmed',
            'paid',
            'awaiting_payment',
            'awaiting_confirmation',
            'awaiting_resolution',
          ].includes(row.status)
        )
          fail('invalid_state', 'Бронирование сейчас нельзя изменить.');
        await this.lockDays(row.room_id, row.segments, session);
        await this.assertAvailable(quote.room_id, quote.segments, id, session);
        const received = await this.paidAmount(id, session);
        const due = quote.total_amount_minor > received;
        const method = input.payment_method || row.payment_method;
        const deferHours =
          due &&
          received === 0 &&
          isUnreservedBookingRequest({
            ...row,
            status: 'awaiting_payment',
            payment_status: 'unpaid',
            payment_method: method,
          });
        const nextHoursDebit = deferHours ? 0 : quote.writeoff_min;
        const hoursDelta =
          nextHoursDebit - (await this.hours.refundable(row, session));
        if (hoursDelta && !row.resource_profile_id)
          fail('insufficient_balance', 'У гостя нет резидентских часов.');
        if (hoursDelta > 0)
          await this.identities.assertCanSpendHours(
            actor,
            row.profile_id,
            session,
          );
        if (hoursDelta > 0)
          await this.hours.change(
            row.resource_profile_id,
            -hoursDelta,
            actor,
            'Доплата часами при изменении бронирования',
            id,
            session,
            undefined,
            quote.room.type === 'meeting'
              ? quote.segments.at(-1)!.date
              : undefined,
            quote.pass_only,
          );
        if (hoursDelta < 0) {
          const refund = Math.min(
            -hoursDelta,
            await this.hours.refundable(row, session),
          );
          if (refund)
            await this.hours.change(
              row.resource_profile_id,
              refund,
              actor,
              'Возврат часов при изменении бронирования',
              id,
              session,
            );
        }
        if (
          ['postpay', 'cash', 'invoice'].includes(method) &&
          (
            await this.store
              .collection('profile_policies')
              .findOne({ profile_id: row.profile_id }, { session })
          )?.prepay_required
        )
          fail('prepay_required', 'Для этого профиля требуется предоплата.');
        if (
          due &&
          method === 'invoice' &&
          !row.declared_booking_payer &&
          !(
            await this.store
              .canonical('profiles')
              .findOne({ profileId: row.profile_id }, { session })
          )?.privateDataComplete
        )
          fail(
            'profile_data_required',
            'Для счёта заполните данные резидента.',
          );
        if (due && method === 'balance')
          fail(
            'insufficient_balance',
            'Часы покрывают только время. Для денежного остатка выберите наличные или счёт.',
          );
        if (!METHODS.includes(method))
          fail('validation_error', 'Выберите способ оплаты.', 400);
        // Changes in the cabinet remain manual requests, matching the previous flow.
        if (due && ['card_online', 'qr_code'].includes(method))
          fail(
            'payment_method_required',
            'Для доплаты при изменении выберите наличные или счёт.',
            400,
          );
        await this.store.collection('bookings').updateOne(
          { id },
          {
            $set: {
              ...quote,
              hours_debited_min: nextHoursDebit,
              status: !due
                ? row.status === 'awaiting_resolution'
                  ? 'awaiting_confirmation'
                  : row.status
                : 'awaiting_payment',
              payment_status: due
                ? method === 'postpay'
                  ? 'postpay'
                  : 'unpaid'
                : 'paid',
              payment_method: method,
              requires_attention: received > quote.total_amount_minor,
              payment_policy: paymentPolicy(
                method,
                sqlNow(),
                quote.date,
                quote.start_minute,
                (
                  await this.store
                    .collection('settings')
                    .findOne({ key: 'invoices' }, { session })
                )?.rules,
              ),
              comment_client: textValue(
                input.comment_client ?? row.comment_client,
                5000,
              ),
              updated_at: sqlNow(),
            },
            $inc: { revision: 1 },
          },
          { session },
        );
        if (due && method === 'invoice')
          await this.store.enqueue(
            'invoice-change:' + id + ':' + (row.revision + 1),
            'invoice.create',
            { booking_id: id },
            session,
          );
        await this.store.event(
          'booking',
          id,
          'booking.' + kind,
          actor,
          {
            before: {
              room_id: row.room_id,
              segments: row.segments,
              amount_minor: row.total_amount_minor,
            },
            after: {
              room_id: quote.room_id,
              segments: quote.segments,
              amount_minor: quote.total_amount_minor,
            },
          },
          session,
        );
        return this.detail(actor, id, session);
      },
    );
  }
  async repeat(actor: OperationsActor, id: number, input: any, key: string) {
    const original = await this.store.collection('bookings').findOne({ id });
    await this.identities.assertBooking(actor, original);
    // A repeat is a new operation with a fresh snapshot and current resource owner.
    return this.create(
      actor,
      {
        room_id: original.room_id,
        services: original.services,
        profile_id: original.profile_id,
        office_id: original.office_id,
        payment_method: original.payment_method,
        comment_client: original.comment_client,
        ...input,
        snapshot_id: undefined,
      },
      key,
    );
  }
  async block(actor: OperationsActor, input: any, key: string) {
    requirePermission(actor, 'bookings.manage');
    const quote = this.catalog.quote(await this.adminCatalog(actor), {
      ...input,
      payment_method: 'cash',
      services: [],
      writeoff_min: 0,
    });
    return this.store.command(
      actor,
      key,
      'booking.block',
      input,
      async (session) => {
        await this.assertAvailable(quote.room_id, quote.segments, 0, session);
        const id = await this.store.nextId('bookings', session);
        await this.store.collection('bookings').insertOne(
          {
            id,
            number: 'BLOCK-' + id,
            ...quote,
            status: 'blocked',
            payment_status: 'unpaid',
            payment_method: '',
            comment_admin: textValue(input.reason, 1000, true),
            revision: 1,
            created_at: sqlNow(),
            updated_at: sqlNow(),
            legacy_requester: { name: 'Блокировка', phone: '', email: '' },
          },
          { session },
        );
        await this.store.event(
          'booking',
          id,
          'booking.blocked',
          actor,
          {},
          session,
        );
        return this.detail(actor, id, session);
      },
    );
  }
}
