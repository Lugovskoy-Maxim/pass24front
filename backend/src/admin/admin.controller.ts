import { AuthService } from '../auth/auth.service';
import { CreateTenantEmployeeDto } from '../auth/dto/create-tenant-employee.dto';
/**
 * Админ API: /api/admin/*
 * Guard: JWT + PermissionsGuard; класс требует admin.panel,
 * методы — @RequireAllPermissions('admin.users'|offices|settings|…).
 *
 * site-settings: SMS-поля может менять только role===admin (см. updateSiteSettings).
 */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  UseFilters,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuditQuery } from '../audit/audit.service';
import { AuthGuard } from '@nestjs/passport';
import { RequireAllPermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { AccessConfigService } from '../access/access-config.service';
import { AuditService } from '../audit/audit.service';
import { AdminService } from './admin.service';
import { CreateBusinessCenterDto } from './dto/create-business-center.dto';
import { CreateOfficeDto } from './dto/create-office.dto';
import { ImportOfficesDto } from './dto/import-offices.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateMstyleProfileDto } from './dto/update-mstyle-profile.dto';
import { UpdateAccessConfigDto } from './dto/update-access-config.dto';
import { UpdateBusinessCenterDto } from './dto/update-business-center.dto';

import { UpdateSiteSettingsDto } from './dto/update-site-settings.dto';
import { SiteSettingsService } from '../site-settings/site-settings.service';
import { SiteSourceService } from '../site-source/site-source.service';
import {
  ConfirmLinksDto,
  ConfirmSuggestedDto,
  PushOfficeDto,
  TicketMessageDto,
  UnlinkDto,
  UpdateSiteSourceDto,
} from '../site-source/site-source.dto';
import {
  MSTYLE_V2_CATALOG,
  mstyleCatalogMeta,
} from '../integrations/mstyle-v2/mstyle-v2.catalog';
import { MstyleV2Config } from '../integrations/mstyle-v2/mstyle-v2.config';
import { MstyleOauthService } from '../integrations/mstyle-v2/mstyle-v2.oauth.service';
import { MSTYLE_ADMIN_PROBE_CLIENT_ID } from '../integrations/mstyle-v2/mstyle-v2.constants';
import { UpdateMstyleIntegrationSettingsDto } from './dto/update-mstyle-integration-settings.dto';
import { UpdateMstyleManualTestingDto } from './dto/update-mstyle-manual-testing.dto';
import { MANUAL_TEST_PROFILES } from '../integrations/mstyle-v2/mstyle-v2.manual-test-profiles';
import { Bitrix24Service } from '../integrations/bitrix24/bitrix24.service';
import { OperationsExceptionFilter } from '../operations/operations.controller';
import { MstyleManualTestingService } from '../integrations/mstyle-v2/mstyle-v2.manual-testing.service';

@Controller('admin')
@UseGuards(AuthGuard('jwt'), PermissionsGuard)
@RequireAllPermissions('admin.panel')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly authService: AuthService,
    private readonly accessConfigService: AccessConfigService,
    private readonly auditService: AuditService,
    private readonly siteSettingsService: SiteSettingsService,
    private readonly siteSourceService: SiteSourceService,
    private readonly mstyleV2Config: MstyleV2Config,
    private readonly mstyleOauthService: MstyleOauthService,
    private readonly mstyleManualTestingService: MstyleManualTestingService,
    private readonly bitrix: Bitrix24Service,
  ) {}

  @Get('dashboard')
  dashboard(@Req() req: any) {
    return this.adminService.dashboard(
      req.user.permissions?.includes('admin.users'),
    );
  }

  @Post('seed-test-data')
  seedTestData() {
    return this.adminService.seedTestData();
  }

  @Get('access-config')
  @RequireAllPermissions('admin.permissions')
  getAccessConfig() {
    return this.accessConfigService.getConfig();
  }

  @Patch('access-config')
  @RequireAllPermissions('admin.permissions')
  async updateAccessConfig(
    @Body() dto: UpdateAccessConfigDto,
    @Req() req: any,
  ) {
    if (dto.rolePermissions) {
      const current = await this.accessConfigService.getConfig();
      const nextRoles = new Set(Object.keys(dto.rolePermissions));
      const removedRoles = current.roles.filter((role) => !nextRoles.has(role));
      await this.adminService.assertRolesDeletable(removedRoles);
    }
    const result = await this.accessConfigService.updateConfig(dto);
    await this.auditService.log({
      action: 'permissions.update',
      entityType: 'access_config',
      actor: req.user,
      details: {
        enabledPassTypes: dto.enabledPassTypes,
        roles: dto.rolePermissions
          ? Object.keys(dto.rolePermissions)
          : undefined,
      },
    });
    return result;
  }

  @Get('users')
  @RequireAllPermissions('admin.users')
  getUsers(@Query() q: Record<string, string>) {
    return this.adminService.getUsers({
      category: q.category as 'tenants' | 'staff' | undefined,
      role: q.role,
      search: q.search,
      isActive: q.isActive,
      propertyId: q.propertyId,
      officeId: q.officeId,
    });
  }

  @Post('users')
  @RequireAllPermissions('admin.users')
  createUser(@Body() dto: CreateUserDto, @Req() req: any) {
    return this.adminService.createUser(dto, req.user);
  }

  @Patch('users/:id')
  @RequireAllPermissions('admin.users')
  updateUser(
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
    @Req() req: any,
  ) {
    return this.adminService.updateUser(id, dto, req.user);
  }

  @Get('users/:id/mstyle-profile')
  @RequireAllPermissions('admin.users')
  getUserMstyleProfile(@Param('id') id: string) {
    return this.adminService.getUserMstyleProfile(id);
  }

  @Patch('users/:id/mstyle-profile')
  @RequireAllPermissions('admin.users')
  updateUserMstyleProfile(
    @Param('id') id: string,
    @Body() dto: UpdateMstyleProfileDto,
    @Req() req: any,
  ) {
    return this.adminService.updateUserMstyleProfile(id, dto, req.user);
  }

  @Delete('users/:id')
  @RequireAllPermissions('admin.users')
  deleteUser(@Param('id') id: string, @Req() req: any) {
    return this.adminService.deleteUser(id, req.user);
  }
  @Get('bitrix/companies')
  @RequireAllPermissions('admin.users')
  @UseFilters(OperationsExceptionFilter)
  crmCompanies(
    @Query('search') search?: string,
    @Query('start') start?: string,
  ) {
    const offset = Number(start || 0);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new BadRequestException('Некорректная страница.');
    return this.bitrix.companies(search, offset);
  }
  @Post('users/:id/tenant-employees')
  @RequireAllPermissions('admin.users')
  addTenantEmployee(
    @Param('id') id: string,
    @Body() dto: CreateTenantEmployeeDto,
    @Req() req: any,
  ) {
    return this.authService.addTenantEmployee(id, dto, {
      userId: req.user.userId,
      email: req.user.email,
      role: req.user.role,
    });
  }
  @Get('bitrix/companies/:id/requests')
  @RequireAllPermissions('admin.users')
  @UseFilters(OperationsExceptionFilter)
  async companyRequests(
    @Param('id') id: string,
    @Query('start') start?: string,
  ) {
    const companyId = Number(id);
    const offset = Number(start || 0);
    if (
      !Number.isSafeInteger(companyId) ||
      companyId < 1 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw new BadRequestException('Некорректный запрос.');
    const data = await this.bitrix.companyRequests(companyId, offset);
    const matches = await this.adminService.compareCompanyNames(
      data.company.name,
      data.items.map((item) => item.title),
    );
    return { ...data, matches };
  }
  @Get('users/:id/bitrix-company/suggestions')
  @RequireAllPermissions('admin.users')
  @UseFilters(OperationsExceptionFilter)
  async tenantCompanySuggestions(@Param('id') id: string) {
    await this.adminService.tenantProfileId(id);
    const companyNames = await this.adminService.tenantCompanyNames(id);
    const offices = await this.adminService.getTenantOffices(id);
    const { profile } = await this.adminService.getUserMstyleProfile(id);
    const data = profile.privateData as Record<string, unknown>;
    const names = [
      ...new Set(
        [
          ...companyNames,
          ...(companyNames.length
            ? []
            : offices.map((office) => office.company)),
          (data.company as { fullName?: string } | undefined)?.fullName,
          data.companyName,
          data.companyShortName,
        ].filter(
          (value): value is string =>
            typeof value === 'string' && !!value.trim(),
        ),
      ),
    ];
    return this.bitrix.companySuggestions(names);
  }
  @Get('users/:id/bitrix-company')
  @RequireAllPermissions('admin.users')
  @UseFilters(OperationsExceptionFilter)
  async tenantCrmCompany(@Param('id') id: string) {
    return this.bitrix.tenantCompany(
      await this.adminService.tenantProfileId(id),
    );
  }
  @Patch('users/:id/bitrix-company')
  @RequireAllPermissions('admin.users')
  @UseFilters(OperationsExceptionFilter)
  async linkTenantCrmCompany(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const result = await this.bitrix.linkTenantCompany(
      await this.adminService.tenantProfileId(id),
      body,
    );
    await this.auditService.log({
      action: 'user.bitrix_company_linked',
      entityType: 'user',
      entityId: id,
      actor: req.user,
      details: { companyId: result.company?.id || null },
    });
    return result;
  }

  @Get('registration-requests')
  @RequireAllPermissions('admin.users')
  getRegistrationRequests() {
    return this.adminService.getRegistrationRequests();
  }

  @Post('users/:id/registration/approve')
  @RequireAllPermissions('admin.users')
  approveRegistration(
    @Param('id') id: string,
    @Req() req: any,
    @Body('officeId') officeId?: string,
  ) {
    return this.adminService.approveRegistration(id, req.user, officeId);
  }

  @Post('users/:id/registration/reject')
  @RequireAllPermissions('admin.users')
  rejectRegistration(@Param('id') id: string, @Req() req: any) {
    return this.adminService.rejectRegistration(id, req.user);
  }

  @Get('profile-change-requests')
  @RequireAllPermissions('admin.users')
  getProfileChangeRequests() {
    return this.adminService.getProfileChangeRequests();
  }

  @Post('users/:id/profile-change/approve')
  @RequireAllPermissions('admin.users')
  approveProfileChange(@Param('id') id: string, @Req() req: any) {
    return this.adminService.approveProfileChange(id, req.user);
  }

  @Post('users/:id/profile-change/reject')
  @RequireAllPermissions('admin.users')
  rejectProfileChange(@Param('id') id: string, @Req() req: any) {
    return this.adminService.rejectProfileChange(id, req.user);
  }

  @Get('business-centers')
  @RequireAllPermissions('admin.offices')
  getBusinessCenters(@Req() req: any) {
    return this.adminService.getBusinessCenters(req.user);
  }

  @Patch('business-centers/:id')
  @RequireAllPermissions('admin.offices')
  updateBusinessCenter(
    @Param('id') id: string,
    @Body() dto: UpdateBusinessCenterDto,
    @Req() req: any,
  ) {
    return this.adminService.updateBusinessCenter(id, dto, req.user);
  }

  @Post('business-centers')
  @RequireAllPermissions('admin.offices')
  createBusinessCenter(@Body() dto: CreateBusinessCenterDto, @Req() req: any) {
    return this.adminService.createBusinessCenter(dto, req.user);
  }

  @Delete('business-centers/:id')
  @RequireAllPermissions('admin.offices')
  deleteBusinessCenter(@Param('id') id: string, @Req() req: any) {
    return this.adminService.deleteBusinessCenter(id, req.user);
  }

  @Get('offices')
  @RequireAllPermissions('admin.offices')
  getOffices() {
    return this.adminService.getOffices();
  }

  @Get('offices/export')
  @RequireAllPermissions('admin.offices')
  async exportOffices(@Res() res: Response) {
    const csv = await this.adminService.exportOfficesCsv();
    const filename = `offices-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(`\uFEFF${csv}`, 'utf-8'));
  }

  @Post('offices/import')
  @RequireAllPermissions('admin.offices')
  importOffices(@Body() dto: ImportOfficesDto, @Req() req: any) {
    return this.adminService.importOfficesCsv(dto.csv, req.user);
  }

  @Post('offices')
  @RequireAllPermissions('admin.offices')
  createOffice(@Body() dto: CreateOfficeDto, @Req() req: any) {
    return this.adminService.createOffice(dto, req.user);
  }

  @Patch('offices/:id')
  @RequireAllPermissions('admin.offices')
  updateOffice(
    @Param('id') id: string,
    @Body() dto: Partial<CreateOfficeDto & { isActive: boolean }>,
    @Req() req: any,
  ) {
    return this.adminService.updateOffice(id, dto, req.user);
  }

  @Delete('offices/:id')
  @RequireAllPermissions('admin.offices')
  deleteOffice(@Param('id') id: string, @Req() req: any) {
    return this.adminService.deleteOffice(id, req.user);
  }

  @Get('audit/export')
  async exportAudit(
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ) {
    const csv = await this.adminService.exportAuditCsv(
      this.parseAuditQuery(query),
    );
    const filename = `audit-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(`\uFEFF${csv}`, 'utf-8'));
  }

  @Get('audit')
  getAudit(@Query() query: Record<string, string>) {
    return this.adminService.getAudit(this.parseAuditQuery(query));
  }

  private parseAuditQuery(query: Record<string, string>): AuditQuery {
    return {
      offset: query.offset !== undefined ? Number(query.offset) : undefined,
      limit: query.limit !== undefined ? Number(query.limit) : undefined,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      action: query.action,
      entityType: query.entityType,
      userId: query.userId,
      search: query.search,
    };
  }

  @Get('site-source')
  @RequireAllPermissions('admin.settings')
  getSiteSource() {
    return this.siteSourceService.getPublicConfig();
  }

  @Patch('site-source')
  @RequireAllPermissions('admin.settings')
  async updateSiteSource(@Body() dto: UpdateSiteSourceDto, @Req() req: any) {
    const settings = await this.siteSourceService.saveConfig(dto);
    await this.auditService.log({
      action: 'site_source.update',
      entityType: 'app_settings',
      actor: req.user,
      details: { host: settings.host, database: settings.database },
    });
    return { settings };
  }

  @Post('site-source/test')
  @RequireAllPermissions('admin.settings')
  testSiteSource() {
    return this.siteSourceService.testConnection();
  }

  @Post('site-source/offices/import')
  @RequireAllPermissions('admin.settings')
  importSiteOffices(@Req() req: any) {
    return this.siteSourceService.importOffices().then(async (result) => {
      await this.auditService.log({
        action: 'site_source.offices_import',
        entityType: 'office',
        actor: req.user,
        details: result,
      });
      return result;
    });
  }

  @Get('site-source/links')
  @RequireAllPermissions('admin.settings')
  listSiteLinks() {
    return this.siteSourceService.listLinks();
  }

  @Post('site-source/links/confirm')
  @RequireAllPermissions('admin.settings')
  confirmSiteLinks(@Body() dto: ConfirmLinksDto, @Req() req: any) {
    return this.siteSourceService.confirmLinks(dto).then(async (result) => {
      await this.auditService.log({
        action: 'site_source.links_confirm',
        entityType: 'app_settings',
        actor: req.user,
        details: result,
      });
      return result;
    });
  }

  @Post('site-source/links/confirm-suggested')
  @RequireAllPermissions('admin.settings')
  confirmSuggestedLinks(@Body() dto: ConfirmSuggestedDto, @Req() req: any) {
    return this.siteSourceService.confirmSuggested(dto).then(async (result) => {
      await this.auditService.log({
        action: 'site_source.links_suggested',
        entityType: 'app_settings',
        actor: req.user,
        details: result,
      });
      return result;
    });
  }

  @Post('site-source/links/unlink')
  @RequireAllPermissions('admin.settings')
  unlinkSite(@Body() dto: UnlinkDto) {
    return this.siteSourceService.unlink(dto);
  }

  @Post('site-source/offices/sync-linked')
  @RequireAllPermissions('admin.settings')
  syncLinkedOffices(@Req() req: any) {
    return this.siteSourceService.syncLinked().then(async (result) => {
      await this.auditService.log({
        action: 'site_source.sync_linked',
        entityType: 'office',
        actor: req.user,
        details: result,
      });
      return result;
    });
  }

  @Post('site-source/offices/:id/push')
  @RequireAllPermissions('admin.settings')
  pushOffice(
    @Param('id') id: string,
    @Body() dto: PushOfficeDto,
    @Req() req: any,
  ) {
    return this.siteSourceService.pushOffice(id, dto).then(async (result) => {
      await this.auditService.log({
        action: 'site_source.office_push',
        entityType: 'office',
        entityId: id,
        actor: req.user,
        details: result,
      });
      return result;
    });
  }

  @Get('site-source/check')
  @RequireAllPermissions('admin.settings')
  checkSiteSource() {
    return this.siteSourceService.checkSource();
  }

  @Get('site-source/tickets')
  @RequireAllPermissions('admin.settings')
  listSiteTickets() {
    return this.siteSourceService.listTickets();
  }

  @Get('site-source/tickets/:id')
  @RequireAllPermissions('admin.settings')
  getSiteTicket(@Param('id') id: string) {
    return this.siteSourceService.getTicket(id);
  }

  @Post('site-source/tickets/:id/messages')
  @RequireAllPermissions('admin.settings')
  addSiteTicketMessage(@Param('id') id: string, @Body() dto: TicketMessageDto) {
    return this.siteSourceService.addTicketMessage(id, dto.body);
  }

  @Get('integration/catalog')
  @RequireAllPermissions('admin.settings')
  async integrationCatalog() {
    const environmentDefault =
      this.mstyleV2Config.mockResponsesDefaultEnabled();
    const mockMode =
      await this.siteSettingsService.getMstyleMockResponsesEnabled(
        environmentDefault,
      );
    const manualTesting =
      await this.siteSettingsService.getMstyleManualTestingSettings();
    return {
      meta: {
        ...mstyleCatalogMeta(),
        mockResponsesEnabled: mockMode.enabled,
        mockResponsesOverridden: mockMode.overridden,
        mockResponsesEnvironmentDefault: environmentDefault,
        manualTesting,
      },
      endpoints: MSTYLE_V2_CATALOG,
      manualTestProfiles: MANUAL_TEST_PROFILES,
    };
  }

  @Patch('integration/mock-mode')
  @RequireAllPermissions('admin.settings')
  async updateIntegrationMockMode(
    @Body() dto: UpdateMstyleIntegrationSettingsDto,
    @Req() req: any,
  ) {
    const mockResponsesEnabled =
      await this.siteSettingsService.setMstyleMockResponsesEnabled(
        dto.mockResponsesEnabled,
      );
    await this.auditService.log({
      action: 'integration.mock_mode.update',
      entityType: 'app_settings',
      actor: req.user,
      details: { mockResponsesEnabled },
    });
    return { mockResponsesEnabled };
  }

  @Patch('integration/manual-testing')
  @RequireAllPermissions('admin.settings')
  async updateIntegrationManualTesting(
    @Body() dto: UpdateMstyleManualTestingDto,
    @Req() req: any,
  ) {
    if (req.user?.role !== 'admin') {
      throw new ForbiddenException('Доступно только администратору');
    }
    const settings =
      await this.siteSettingsService.setMstyleManualTestingSettings(dto);
    await this.auditService.log({
      action: 'integration.manual_testing.update',
      entityType: 'app_settings',
      actor: req.user,
      details: settings,
    });
    return { settings };
  }

  @Post('integration/manual-testing/prepare')
  @RequireAllPermissions('admin.settings')
  async prepareIntegrationManualTesting(@Req() req: any) {
    if (req.user?.role !== 'admin') {
      throw new ForbiddenException('Доступно только администратору');
    }
    await this.siteSourceService.assertLegacyOperationsWritable();
    const settings =
      await this.siteSettingsService.getMstyleManualTestingSettings();
    if (!settings.enabled) {
      throw new BadRequestException('Сначала включите тестовый режим');
    }
    const result = await this.mstyleManualTestingService.prepare();
    const mstyle = await this.siteSourceService.prepareManualTestingData(
      result.localPrincipals,
      false,
    );
    await this.auditService.log({
      action: 'integration.manual_testing.prepare',
      entityType: 'mstyle_test_profiles',
      actor: req.user,
      details: {
        profiles: result.prepared.length,
        principals: mstyle.principals,
      },
    });
    return { ...result, mstyle };
  }

  @Post('integration/manual-testing/reset')
  @RequireAllPermissions('admin.settings')
  async resetIntegrationManualTesting(@Req() req: any) {
    if (req.user?.role !== 'admin') {
      throw new ForbiddenException('Доступно только администратору');
    }
    await this.siteSourceService.assertLegacyOperationsWritable();
    const settings =
      await this.siteSettingsService.getMstyleManualTestingSettings();
    if (!settings.enabled) {
      throw new BadRequestException('Сначала включите тестовый режим');
    }
    const result = await this.mstyleManualTestingService.prepare();
    const mstyle = await this.siteSourceService.prepareManualTestingData(
      result.localPrincipals,
      true,
    );
    await this.auditService.log({
      action: 'integration.manual_testing.reset',
      entityType: 'mstyle_test_profiles',
      actor: req.user,
      details: {
        profiles: result.prepared.length,
        principals: mstyle.principals,
        removedBookings: mstyle.removedBookings,
        removedRequests: mstyle.removedRequests,
      },
    });
    return { ...result, mstyle };
  }

  @Post('integration/probe-token')
  @Header('Cache-Control', 'no-store')
  @RequireAllPermissions('admin.settings')
  async issueIntegrationProbeToken(@Req() req: any) {
    if (req.user?.role !== 'admin') {
      throw new ForbiddenException(
        'Запуск полного прогона API доступен только администратору',
      );
    }
    const token = await this.mstyleOauthService.issueAdminProbeToken();
    await this.auditService.log({
      action: 'integration.api_probe.start',
      entityType: 'app_settings',
      actor: req.user,
      details: {
        clientId: MSTYLE_ADMIN_PROBE_CLIENT_ID,
        expiresIn: token.expires_in,
      },
    });
    return token;
  }

  @Get('site-settings')
  @RequireAllPermissions('admin.settings')
  async getSiteSettings() {
    const settings = await this.siteSettingsService.get();
    return { settings };
  }

  @Patch('site-settings')
  @RequireAllPermissions('admin.settings')
  async updateSiteSettings(
    @Body() dto: UpdateSiteSettingsDto,
    @Req() req: any,
  ) {
    const payload: Parameters<SiteSettingsService['update']>[0] = {
      ...dto,
      faqItems: dto.faqItems?.map((item) => ({
        id: item.id,
        question: item.question,
        answer: item.answer,
      })),
      helpGuideSections: dto.helpGuideSections?.map((item) => ({
        id: item.id,
        title: item.title,
        steps: item.steps,
        paragraphs: item.paragraphs,
      })),
    };
    if (req.user?.role !== 'admin') {
      delete payload.smsRegistrationEnabled;
      delete payload.smsRegistrationDisabledMessage;
      delete payload.smsRegistrationCodeText;
      delete payload.blockedEmailDomains;
      delete payload.registrationNotifyEmails;
      delete payload.registrationNotifyUserIds;
    }
    const settings = await this.siteSettingsService.update(payload);
    await this.auditService.log({
      action: 'site_settings.update',
      entityType: 'app_settings',
      actor: req.user,
      details: { siteName: settings.siteName, appVersion: settings.appVersion },
    });
    return { settings };
  }

  @Get('reports/daily')
  getDailyReport(@Query('date') date?: string) {
    return {
      date: date || new Date().toISOString().slice(0, 10),
      summary: [],
      visitors: [],
    };
  }
}
