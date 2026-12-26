// Read-only deployment diagnostics. Never print environment values or raw errors.
require('reflect-metadata');
const { ConfigService } = require('@nestjs/config');
const { SmsService } = require('../dist/sms/sms.service');
const { MongoClient } = require('mongodb');
const {
  Bitrix24Client,
  Bitrix24Error,
} = require('../dist/integrations/bitrix24/bitrix24.client');
const {
  BITRIX_CUSTOMER_VERSION,
} = require('../dist/integrations/bitrix24/bitrix24.customers');
const {
  crmReplyText,
} = require('../dist/integrations/bitrix24/bitrix24.rules');
const { validateAttachment } = require('../dist/operations/operations.support');

(async () => {
  const result = {
    sms: {
      textSignConfigured: Boolean(process.env.SMSAERO_TEXT_SIGN?.trim()),
      credentialsConfigured: Boolean(
        process.env.SMSAERO_EMAIL?.trim() &&
        process.env.SMSAERO_API_KEY?.trim(),
      ),
      mobileAuthSignConfigured: Boolean(process.env.SMSAERO_SIGN?.trim()),
    },
  };
  const bitrix = new Bitrix24Client(new ConfigService());
  result.sms.ratingTextEnabled = await new SmsService(
    new ConfigService(),
  ).ratingTextEnabled();
  result.rating = {
    publicUrlConfigured: /^https:\/\//.test(process.env.PUBLIC_APP_URL || ''),
    smtpConfigured: Boolean(
      process.env.SMTP_HOST && process.env.SMTP_HOST !== 'mailpit',
    ),
  };
  result.bitrix = {
    enabled: bitrix.enabled(),
    configured: bitrix.configured(),
    ready: false,
  };
  if (bitrix.enabled()) {
    try {
      const funnel = await bitrix.funnel(true);
      const capabilities = await bitrix.capabilities().catch(() => null);
      result.bitrix = {
        ...result.bitrix,
        ready: true,
        capabilities,
        funnelId: funnel.id,
        funnelName: funnel.name,
        stages: funnel.stages.map((stage) => ({
          name: stage.name,
          semantic: stage.semantic,
        })),
        pollIntervalSec: 60,
      };
    } catch (error) {
      result.bitrix.errorCode =
        error instanceof Bitrix24Error ? error.code : 'check_failed';
    }
  }
  let mongo;
  try {
    mongo = new MongoClient(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
    });
    await mongo.connect();
    const settings = await mongo
      .db()
      .collection('app_settings')
      .findOne(
        { key: 'global' },
        {
          projection: {
            _id: 0,
            tenantServiceRequestsEnabled: 1,
            'siteMysql.enabled': 1,
            'siteMysql.autoSyncEnabled': 1,
            'siteMysql.autoSyncSchedule': 1,
            'siteMysql.autoSyncTime': 1,
            'siteMysql.autoApply': 1,
            'siteMysql.lastCheckedAt': 1,
            'siteMysql.autoSyncLastDate': 1,
            'siteMysql.pendingChanges': 1,
            'siteMysql.lastSyncAt': 1,
            'siteMysql.lastSyncResult': 1,
            'siteMysql.lastSyncError': 1,
          },
        },
      );
    result.tenantServiceRequestsEnabled =
      settings?.tenantServiceRequestsEnabled === true;
    result.mysql = settings?.siteMysql || { enabled: false };
    result.crmQueuePending = await mongo
      .db()
      .collection('mstyle_ops_outbox')
      .countDocuments({ type: 'bitrix.message', state: { $ne: 'done' } });
    const db = mongo.db();
    const assignment = await db
      .collection('mstyle_ops_bitrix_state')
      .findOne({ _id: 'assignment-settings' });
    result.crmDefaultAssigneeConfigured = !!assignment?.user_id;
    result.crmCustomerLinks = {
      managedTickets: await db
        .collection('mstyle_ops_tickets')
        .countDocuments({ 'bitrix.managed': true }),
      enrichedTickets: await db
        .collection('mstyle_ops_tickets')
        .countDocuments({ 'bitrix.customer_version': BITRIX_CUSTOMER_VERSION }),
      tenantCompanyLinks: await db
        .collection('mstyle_ops_bitrix_state')
        .countDocuments({ _id: /^tenant-company:/, company_id: { $gt: 0 } }),
    };
    result.crmCustomerChecks = [];
    result.crmAttachments = {
      pendingMessages: await db
        .collection('mstyle_ops_messages')
        .countDocuments({
          'bitrix.direction': 'in',
          deleted: { $ne: true },
          'bitrix.files_pending': true,
        }),
      checks: [],
    };
    if (bitrix.enabled()) {
      const tickets = await db
        .collection('mstyle_ops_tickets')
        .find(
          { 'bitrix.deal_id': { $exists: true } },
          { projection: { id: 1, bitrix: 1, office_id: 1, office_ids: 1 } },
        )
        .sort({ id: -1 })
        .limit(5)
        .toArray();
      for (const ticket of tickets) {
        try {
          const { result: deal } = await bitrix.call('crm.deal.get', {
            id: ticket.bitrix.deal_id,
          });
          const { result: contacts } = await bitrix.call(
            'crm.deal.contact.items.get',
            { id: ticket.bitrix.deal_id },
          );
          result.crmCustomerChecks.push({
            officeInTitle: /^(?:[\p{L}\d-]+\/|Офис\s).+, .+$/u.test(
              deal.TITLE || '',
            ),
            companyLinked: Number(deal.COMPANY_ID) > 0,
            contactCount: Array.isArray(contacts) ? contacts.length : 0,
            enriched:
              ticket.bitrix.customer_version === BITRIX_CUSTOMER_VERSION,
            customerErrorCode: ticket.bitrix.customer_error_code || '',
            assignmentErrorCode: ticket.bitrix.assignment_error_code || '',
          });
          if (result.crmAttachments.checks.length < 2) {
            try {
              const comments = await bitrix.comments(ticket.bitrix.deal_id);
              const reply = comments.find(
                (comment) =>
                  crmReplyText(comment.COMMENT) !== null &&
                  Object.keys(comment.FILES || {}).length > 0,
              );
              const file = reply && Object.values(reply.FILES)[0];
              if (file) {
                const bytes = await bitrix.downloadFile(Number(file.id));
                validateAttachment(String(file.name), bytes);
                result.crmAttachments.checks.push({
                  downloadable: true,
                  size: bytes.length,
                });
              }
            } catch (error) {
              result.crmAttachments.checks.push({
                downloadable: false,
                errorCode:
                  error instanceof Bitrix24Error
                    ? error.code
                    : 'file_check_failed',
              });
            }
          }
        } catch (error) {
          result.crmCustomerChecks.push({
            errorCode:
              error instanceof Bitrix24Error ? error.code : 'check_failed',
          });
        }
      }
    }
  } catch {
    result.databaseErrorCode = 'check_failed';
  } finally {
    await mongo?.close();
  }
  console.log('INTEGRATIONS_CHECK ' + JSON.stringify(result));
})().catch(() => {
  console.log(
    'INTEGRATIONS_CHECK ' + JSON.stringify({ errorCode: 'check_failed' }),
  );
});
