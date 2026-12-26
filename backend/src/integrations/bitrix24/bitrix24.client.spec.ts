import { ConfigService } from '@nestjs/config';
import { Bitrix24Client, Bitrix24Error } from './bitrix24.client';

describe('Bitrix24 webhook REST contracts', () => {
  const client = (values: Record<string, string> = {}) =>
    new Bitrix24Client(
      new ConfigService({
        BITRIX_API_KEY: 'https://portal.bitrix24.ru/rest/42/test-secret/',
        ...values,
      }),
    );
  afterEach(() => jest.restoreAllMocks());

  it('prefers the company address for a linked deal', async () => {
    const api = client({ BITRIX_QUALITY_EMAIL_FIELD: 'UF_CRM_123' });
    const call = jest
      .spyOn(api, 'call')
      .mockResolvedValueOnce({
        result: {
          COMPANY_ID: '9',
          CONTACT_ID: '42',
          UF_CRM_123: 'form@example.org',
        },
      })
      .mockResolvedValueOnce({
        result: { EMAIL: [{ VALUE: 'company@example.org' }] },
      });
    await expect(api.dealEmail(77)).resolves.toBe('company@example.org');
    expect(call).toHaveBeenNthCalledWith(2, 'crm.company.get', { id: 9 });
  });

  it('prefers the deal form email without querying the associated contact', async () => {
    const api = client({ BITRIX_QUALITY_EMAIL_FIELD: 'UF_CRM_123' });
    const call = jest.spyOn(api, 'call').mockResolvedValue({
      result: {
        CONTACT_ID: '42',
        UF_CRM_123: ['invalid', ' applicant@example.com '],
      },
    });

    await expect(api.dealEmail(77)).resolves.toBe('applicant@example.com');
    expect(call).toHaveBeenCalledWith('crm.deal.get', { id: 77 });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('reads valid email from the linked contact and handles missing addresses', async () => {
    const api = client({ BITRIX_QUALITY_EMAIL_FIELD: 'UF_CRM_123' });
    const call = jest
      .spyOn(api, 'call')
      .mockResolvedValueOnce({ result: { CONTACT_ID: '42', UF_CRM_123: '' } })
      .mockResolvedValueOnce({
        result: {
          EMAIL: [{ VALUE: 'invalid' }, { VALUE: ' contact@example.com ' }],
        },
      })
      .mockResolvedValueOnce({ result: { CONTACT_ID: '0' } });

    await expect(api.dealEmail(77)).resolves.toBe('contact@example.com');
    expect(call).toHaveBeenNthCalledWith(2, 'crm.contact.get', { id: 42 });
    await expect(api.dealEmail(78)).resolves.toBeNull();
    expect(call).toHaveBeenCalledTimes(3);
  });

  it('discovers the service funnel through paginated categories and semantic stages', async () => {
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = new URL(String(input)),
          params = JSON.parse(init!.body as string);
        let result: any, next: number | undefined;
        if (url.pathname.endsWith('/crm.category.list.json')) {
          expect(params.entityTypeId).toBe(2);
          result = {
            categories:
              params.start === 0
                ? [{ id: 1, name: 'Продажи' }]
                : [{ id: 7, name: ' СЕРВИС ' }],
          };
          next = params.start === 0 ? 50 : undefined;
        } else {
          expect(url.pathname).toContain('/crm.status.list.json');
          expect(params.filter.ENTITY_ID).toBe('DEAL_STAGE_7');
          result = [
            {
              STATUS_ID: 'C7:WON',
              NAME: 'Готово',
              SORT: 20,
              SEMANTICS: '',
              EXTRA: { SEMANTICS: 'success' },
            },
            {
              STATUS_ID: 'C7:NEW',
              NAME: 'В работе',
              SORT: 10,
              EXTRA: { SEMANTICS: 'process' },
            },
          ];
        }
        return new Response(JSON.stringify({ result, next }));
      });
    const api = client();
    expect(await api.funnel()).toMatchObject({
      id: 7,
      initialStage: 'C7:NEW',
      stages: [{ semantic: 'process' }, { semantic: 'success' }],
    });
    await api.funnel();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('rejects ambiguous funnel names and repeated pagination offsets', async () => {
    const api = client();
    jest.spyOn(api, 'call').mockResolvedValue({
      result: {
        categories: [
          { id: 1, name: 'Сервис' },
          { id: 2, name: 'сервис' },
        ],
      },
    });
    await expect(api.funnel()).rejects.toMatchObject({
      code: 'service_funnel_ambiguous',
    });
    jest.spyOn(api, 'call').mockResolvedValue({ result: [], next: 0 });
    await expect(api.comments(77)).rejects.toMatchObject({
      code: 'pagination_invalid',
    });
  });
  it('keeps credentials out of network errors and marks uncertain writes for reconciliation', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(
        new Error('Failed URL https://portal.bitrix24.ru/rest/42/test-secret/'),
      );
    let captured: unknown;
    try {
      await client().call('crm.deal.add', { fields: {} });
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(Bitrix24Error);
    expect(captured).toMatchObject({
      code: 'connection_failed',
      uncertain: true,
    });
    expect(String(captured)).not.toContain('test-secret');
    await expect(
      client().call('crm.deal.get', { id: 77 }),
    ).rejects.toMatchObject({ uncertain: false });
    await expect(
      client({ BITRIX_API_KEY: 'only-a-secret' }).call('crm.deal.add'),
    ).rejects.toMatchObject({
      code: 'webhook_not_configured',
      uncertain: false,
    });
  });
  it('supports CRM-only scope without retrying forbidden author reads on every poll', async () => {
    const api = client();
    const request = jest
      .spyOn(api, 'call')
      .mockRejectedValue(new Bitrix24Error('insufficient_scope'));
    expect(await api.author('42')).toBe('Служба сервиса');
    expect(await api.author('42')).toBe('Служба сервиса');
    expect(await api.authorProfile('42')).toEqual({
      name: 'Служба сервиса',
      position: '',
    });
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('reads the matching employee position, shares the name cache and refreshes changed positions', async () => {
    const api = client();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000000);
    const employee = {
      ID: '42',
      LAST_NAME: 'Иванов',
      NAME: 'Иван',
      WORK_POSITION: '  Главный\n инженер  ',
    };
    const request = jest.spyOn(api, 'call').mockResolvedValue({
      result: [
        { ID: '99', NAME: 'Другой', WORK_POSITION: 'Директор' },
        employee,
      ],
    });
    expect(await api.authorProfile('42')).toEqual({
      name: 'Иванов Иван',
      position: 'Главный инженер',
    });
    expect(await api.author('42')).toBe('Иванов Иван');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('user.get', {
      FILTER: { ID: '42' },
      select: ['ID', 'NAME', 'LAST_NAME', 'SECOND_NAME', 'WORK_POSITION'],
    });
    employee.WORK_POSITION = 'Руководитель сервиса';
    clock.mockReturnValue(1300000);
    expect((await api.authorProfile('42')).position).toBe(
      'Руководитель сервиса',
    );
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('keeps missing or unavailable positions empty instead of substituting a personal name', async () => {
    const api = client();
    const request = jest.spyOn(api, 'call').mockResolvedValue({
      result: [{ ID: '42', NAME: 'Иван', WORK_POSITION: '  ' }],
    });
    expect(await api.authorProfile('42')).toEqual({
      name: 'Иван',
      position: '',
    });
    request.mockResolvedValue({ result: [{ ID: '99', NAME: 'Другой' }] });
    expect(await api.authorProfile('43')).toEqual({
      name: 'Служба сервиса',
      position: '',
    });
  });
  it('downloads a CRM file using a signed Drive link and follows validated redirects', async () => {
    const api = client();
    const request = jest.spyOn(api, 'call').mockResolvedValue({
      result: {
        ID: '25',
        SIZE: '5',
        DOWNLOAD_URL:
          'https://portal.bitrix24.ru/rest/download.json?auth=test-download-token',
      },
    });
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: {
            location: 'https://s3.bitrix24.ru/file/25?signature=test-signature',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from('hello'), {
          headers: { 'content-type': 'text/plain' },
        }),
      );
    expect((await api.downloadFile(25)).toString()).toBe('hello');
    expect(request).toHaveBeenCalledWith('disk.file.get', { id: 25 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][1]).toMatchObject({
      redirect: 'manual',
      headers: { Referer: 'https://portal.bitrix24.ru/' },
    });
    expect(fetch.mock.calls[1][0].toString()).not.toContain(
      'test-download-token',
    );
  });
  it('reports missing Drive scope without exposing download credentials', async () => {
    const api = client();
    jest
      .spyOn(api, 'call')
      .mockRejectedValue(new Bitrix24Error('insufficient_scope'));
    await expect(api.downloadFile(25)).rejects.toMatchObject({
      code: 'file_scope_required',
    });
    jest.mocked(api.call).mockResolvedValue({
      result: {
        ID: '25',
        DOWNLOAD_URL:
          'https://portal.bitrix24.ru/rest/download.json?auth=secret-download-token',
      },
    });
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('Fetch failed at secret-download-token'));
    let captured: unknown;
    try {
      await api.downloadFile(25);
    } catch (error) {
      captured = error;
    }
    expect(captured).toMatchObject({ code: 'file_download_failed' });
    expect(String(captured)).not.toContain('secret-download-token');
  });
  it.each([
    ['https://untrusted.example/file', 302, 'file_url_invalid'],
    ['http://portal.bitrix24.ru/file', 302, 'file_url_invalid'],
    ['/login', 200, 'file_download_failed'],
  ])(
    'rejects unsafe redirects or HTML login responses (%s)',
    async (location, status, code) => {
      const api = client();
      jest.spyOn(api, 'call').mockResolvedValue({
        result: {
          ID: '25',
          DOWNLOAD_URL:
            'https://portal.bitrix24.ru/rest/download.json?auth=test-token',
        },
      });
      const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('login', {
          status,
          headers: { location, 'content-type': 'text/html' },
        }),
      );
      await expect(api.downloadFile(25)).rejects.toMatchObject({ code });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects mismatched file IDs and enforces the limit before and during download', async () => {
    const api = client();
    const request = jest.spyOn(api, 'call').mockResolvedValue({
      result: {
        ID: '26',
        DOWNLOAD_URL:
          'https://portal.bitrix24.ru/rest/download.json?auth=test-token',
      },
    });
    const fetch = jest.spyOn(global, 'fetch');
    await expect(api.downloadFile(25)).rejects.toMatchObject({
      code: 'file_invalid',
    });
    request.mockResolvedValue({
      result: {
        ID: '25',
        SIZE: '10485761',
        DOWNLOAD_URL: '/rest/download.json?auth=test-token',
      },
    });
    await expect(api.downloadFile(25)).rejects.toMatchObject({
      code: 'file_too_large',
    });
    expect(fetch).not.toHaveBeenCalled();
    request.mockResolvedValue({
      result: {
        ID: '25',
        SIZE: '1',
        DOWNLOAD_URL: '/rest/download.json?auth=test-token',
      },
    });
    fetch.mockResolvedValue(new Response(Buffer.alloc(10485761)));
    await expect(api.downloadFile(25)).rejects.toMatchObject({
      code: 'file_too_large',
    });
  });
});
