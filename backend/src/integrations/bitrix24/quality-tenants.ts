import type { Model } from 'mongoose';
import { collectOfficeTenantIds } from '../../common/office-tenants';
import type { UserDocument } from '../../schemas';
import type { OperationsStore } from '../../operations/operations.store';
import { crmOfficeReference } from './bitrix24.rules';

export type TenantContact = {
  id: string;
  name: string;
  shortName?: string;
  email?: string;
  phone?: string;
  companyId?: number;
};
type OfficeEntry = {
  id: string;
  externalId?: string;
  number: string;
  building: string;
  company?: string;
  tenantIds: string[];
};
type MatchInput = {
  title: string;
  company?: string;
  companyId?: number | null;
  officeId?: string;
  manual?: string;
  subject?: string;
};
export type QualityMatch = {
  office: string;
  tenant?: TenantContact;
  reason:
    | 'owner'
    | 'linked'
    | 'office'
    | 'company'
    | 'ambiguous'
    | 'conflict'
    | 'unavailable'
    | 'none';
};

const words = (value: unknown) =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const companyName = (value: unknown) =>
  words(value)
    .replace(
      /^(?:ооо|зао|оао|пао|ао|ип|индивидуальный предприниматель)(?: |$)/u,
      '',
    )
    .trim();
const compact = (value: unknown) => words(value).replace(/ /g, '');
const label = (o: OfficeEntry) =>
  [o.building, o.number].filter(Boolean).join(' · ');
const unique = <T>(values: T[]) => [...new Set(values)];

export function qualityDirectory(
  offices: OfficeEntry[],
  tenants: TenantContact[],
  subjects = new Map<string, string>(),
) {
  const byId = new Map(tenants.map((t) => [t.id, t]));
  const entries = offices.map((o) => ({
    ...o,
    numberKey: compact(o.number),
    buildingKey: words(o.building),
    code: compact(crmOfficeReference(o.number, null, o.building).split('/')[0]),
    tenants: o.tenantIds
      .map((id) => byId.get(id))
      .filter((t): t is TenantContact => !!t),
  }));
  return (input: MatchInput): QualityMatch => {
    const title = String(input.title || '').replace(
      /[-–—]\s*\d+(?:[.,]\d+)?\s*м(?:²|2)?(?=$|[^\p{L}\p{N}])/giu,
      '',
    );
    const normalized = ' ' + words(title) + ' ';
    const company = companyName(input.company);
    const qualified = [
      ...title.matchAll(
        /(?:^|[^\p{L}\p{N}])([\p{L}]{1,5}(?:\s*[-–—]?\s*\d+)?)\s*[\\/]\s*(\d+[\p{L}]?(?:-\d+)?)/giu,
      ),
    ];
    const explicit = [
      ...title.matchAll(
        /(?:^|[^\p{L}\p{N}])(?:офис(?:а|е|у|ом)?|оф\.?|помещение|каб\.?)\s*№?\s*(\d+[\p{L}]?(?:-\d+)?)/giu,
      ),
    ];
    // Older deal titles often begin with a room number and a separator.
    const leading = title.match(
      /^\s*№?\s*(\d{2,4}[\p{L}]?)\s*(?:[-–—:·,]|$)/iu,
    );
    const buildings = entries.filter(
      (o) => o.buildingKey && normalized.includes(' ' + o.buildingKey + ' '),
    );
    const longest = Math.max(0, ...buildings.map((o) => o.buildingKey.length));
    const byTitle = entries.filter((o) => {
      if (!o.numberKey) return false;
      if (qualified.length)
        return qualified.some(([, code, n]) => {
          const key = compact(code);
          return (
            (key === o.code || (key === 'д1' && o.code === 'д')) &&
            compact(n) === o.numberKey
          );
        });
      if (
        longest &&
        (!buildings.includes(o) || o.buildingKey.length !== longest)
      )
        return false;
      if (explicit.length)
        return explicit.some(([, n]) => compact(n) === o.numberKey);
      if (leading) return compact(leading[1]) === o.numberKey;
      return normalized.includes(' ' + words(o.number) + ' ');
    });
    const linked = tenants.filter(
      (t) => input.companyId && t.companyId === input.companyId,
    );
    const names = (t: TenantContact) =>
      [t.name, t.shortName].map(companyName).filter(Boolean);
    const matchesName = (t: TenantContact) =>
      company
        ? names(t).includes(company)
        : names(t).some(
            (name) => name.length >= 3 && normalized.includes(' ' + name + ' '),
          );
    const byCompany = entries.filter((o) =>
      linked.length
        ? o.tenants.some((t) => linked.includes(t))
        : (company && companyName(o.company) === company) ||
          ((company || byTitle.length > 0) && o.tenants.some(matchesName)),
    );
    const fixed = input.manual
      ? entries.filter((o) => label(o) === input.manual)
      : input.officeId
        ? entries.filter(
            (o) => o.id === input.officeId || o.externalId === input.officeId,
          )
        : null;
    const overlap = byTitle.filter((o) => byCompany.includes(o));
    const candidates =
      fixed ??
      (overlap.length ? overlap : byCompany.length ? byCompany : byTitle);
    const office =
      input.manual || (candidates.length === 1 ? label(candidates[0]) : '');
    const ownerId = input.subject ? subjects.get(input.subject) : undefined;
    if (
      ownerId &&
      !fixed &&
      !candidates.length &&
      !qualified.length &&
      !explicit.length
    ) {
      const owner = byId.get(ownerId);
      if (
        owner &&
        (!input.companyId ||
          !owner.companyId ||
          owner.companyId === input.companyId)
      )
        return { office, tenant: owner, reason: 'owner' };
    }
    const conflict = (): QualityMatch => ({ office, reason: 'conflict' });
    // No directory entry at all: the linked CRM company is the only recipient.
    if (
      !fixed &&
      !byTitle.length &&
      !byCompany.length &&
      !linked.length &&
      !input.subject &&
      input.companyId
    )
      return { office, reason: 'none' };
    if (
      !fixed &&
      ((byTitle.length && byCompany.length && !overlap.length) ||
        ((qualified.length || explicit.length) && !byTitle.length))
    )
      return conflict();
    if (!candidates.length)
      return {
        office,
        reason:
          fixed || linked.length || input.subject ? 'unavailable' : 'none',
      };
    const ids = unique(candidates.flatMap((o) => o.tenantIds));
    let people = unique(candidates.flatMap((o) => o.tenants));
    if (!people.length)
      return {
        office,
        reason:
          ids.length || fixed || input.subject
            ? 'unavailable'
            : candidates.length > 1
              ? 'ambiguous'
              : 'none',
      };
    if (ownerId) people = people.filter((t) => t.id === ownerId);
    if (linked.length) people = people.filter((t) => linked.includes(t));
    else if (company && !ownerId)
      people = people.filter(
        (t) =>
          matchesName(t) ||
          candidates.some(
            (o) =>
              o.tenantIds.length === 1 &&
              o.tenantIds[0] === t.id &&
              companyName(o.company) === company,
          ),
      );
    else if (!ownerId && people.some(matchesName))
      people = people.filter(matchesName);
    if (!people.length) return conflict();
    const tenant = people[0];
    if (
      tenant.companyId &&
      input.companyId &&
      tenant.companyId !== input.companyId
    )
      return conflict();
    if (
      people.length > 1 ||
      (ids.length > 1 && !ownerId && !linked.length && !matchesName(tenant))
    )
      return { office, reason: 'ambiguous' };
    // A stray number (e.g. a ticket id) alone must not select a recipient.
    if (
      !fixed &&
      !qualified.length &&
      !explicit.length &&
      !leading &&
      !longest &&
      !byCompany.length &&
      !ownerId
    )
      return { office, reason: 'ambiguous' };
    return {
      office,
      tenant,
      reason: ownerId
        ? 'owner'
        : linked.length
          ? 'linked'
          : byCompany.length
            ? 'company'
            : 'office',
    };
  };
}

export async function loadQualityDirectory(
  store: OperationsStore,
  users?: Model<UserDocument>,
) {
  const db = store.connection.db!;
  const [offices, properties] = await Promise.all([
    db
      .collection('offices')
      .find(
        { isActive: { $ne: false } },
        {
          projection: {
            number: 1,
            externalId: 1,
            company: 1,
            property: 1,
            tenantId: 1,
            tenantIds: 1,
          },
        },
      )
      .toArray(),
    db
      .collection('properties')
      .find({}, { projection: { name: 1 } })
      .toArray(),
  ]);
  const buildings = new Map(
    properties.map((p) => [
      String(p._id),
      String(p.name ?? '').replace(/^БЦ\s+/i, ''),
    ]),
  );
  const entries = offices.map((o) => ({
    id: String(o._id),
    externalId: o.externalId,
    number: String(o.number ?? ''),
    company: o.company,
    building: buildings.get(String(o.property)) || '',
    tenantIds: collectOfficeTenantIds({
      tenantId: o.tenantId,
      tenantIds: o.tenantIds,
    }),
  }));
  const ids = unique(entries.flatMap((o) => o.tenantIds));
  if (!users || !ids.length) return qualityDirectory(entries, []);
  const owners = await users
    .find({
      _id: { $in: ids },
      role: 'tenant',
      isActive: { $ne: false },
      isBlocked: { $ne: true },
      invitePending: { $ne: true },
      parentTenantId: null,
    })
    .select('company companyShortName fullName email phone')
    .lean();
  const identities = await store
    .canonical('identities')
    .find(
      {
        userId: { $in: owners.map((u) => String(u._id)) },
        identityStatus: 'active',
      },
      { projection: { userId: 1, subject: 1 } },
    )
    .toArray();
  const subjects = new Map<string, string>(
    identities.map((i) => [i.subject, i.userId]),
  );
  const memberships = await store
    .canonical('memberships')
    .find(
      {
        subject: { $in: [...subjects.keys()] },
        role: 'owner',
        status: 'active',
      },
      { projection: { subject: 1, profileId: 1 } },
    )
    .toArray();
  const links = await store
    .collection('bitrix_state')
    .find({
      _id: { $in: memberships.map((m) => 'tenant-company:' + m.profileId) },
      company_id: { $gt: 0 },
    })
    .toArray();
  const linked = new Map(links.map((l) => [l._id, l.company_id]));
  const companies = new Map(
    memberships
      .map((m) => [
        subjects.get(m.subject),
        linked.get('tenant-company:' + m.profileId),
      ])
      .filter((entry): entry is [string, number] => !!entry[0] && !!entry[1]),
  );
  return qualityDirectory(
    entries,
    owners.map((u) => ({
      id: String(u._id),
      name: u.company || u.companyShortName || u.fullName || '',
      shortName: u.companyShortName,
      email: u.email,
      phone: u.phone,
      companyId: companies.get(String(u._id)),
    })),
    subjects,
  );
}
