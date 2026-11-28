import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type AdminImagePurpose,
  type AdminOperations,
  type AdminPaths,
  type AdminSchemas,
  type ClassroomOperations,
  type ClassroomPaths,
  type ClassroomSchemas,
  createAdminClient,
  createClassroomClient,
  type ImagePurpose,
  isApiError,
  type StreamEventOf,
  uploadAdminImage,
} from '../src/index';

const BASE_URL = 'http://api.test';
const ID = '0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70';

function fakeFetch(respond: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  const fetch = async (request: Request) => {
    requests.push(request);
    return respond(request);
  };
  return { fetch, requests };
}

describe('novidades do aluno na janela 599', () => {
  it('expõe as quatro operações do classroom: três leituras e o visto', () => {
    expectTypeOf<ClassroomPaths['/api/v1/announcements']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/announcements/unread-count']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/announcements/seen']['post']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/announcements/{id}']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/announcements']['post']>().toEqualTypeOf<undefined>();
    expectTypeOf<
      ClassroomPaths['/api/v1/announcements/{id}']['patch']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      ClassroomPaths['/api/v1/announcements/{id}']['delete']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<ClassroomPaths>().not.toHaveProperty('/api/v1/announcements/{id}/publish');
    expectTypeOf<ClassroomPaths>().not.toHaveProperty('/api/v1/announcements/{id}/archive');
  });

  it('o aluno recebe o HTML saneado e o não lido, sem Markdown, público nem estado', () => {
    type Item = ClassroomSchemas['Announcement'];
    expectTypeOf<Item>().toEqualTypeOf<{
      id: string;
      title: string;
      bodyHtml: string;
      coverImageId: string | null;
      linkUrl: string | null;
      linkLabel: string | null;
      pinned: boolean;
      publishedAt: string;
      unread: boolean;
    }>();
    expectTypeOf<Item>().not.toHaveProperty('bodyMd');
    expectTypeOf<Item>().not.toHaveProperty('audience');
    expectTypeOf<Item>().not.toHaveProperty('status');
    expectTypeOf<Item>().not.toHaveProperty('authorId');
    expectTypeOf<ClassroomSchemas['AnnouncementPage']['items']>().toEqualTypeOf<Item[]>();
    expectTypeOf<
      ClassroomOperations['getAnnouncement']['responses'][200]['content']['application/json']
    >().toEqualTypeOf<Item>();
  });

  it('o contador e o visto trazem o total de não lidas', () => {
    expectTypeOf<ClassroomSchemas['AnnouncementUnreadCount']>().toEqualTypeOf<{
      unreadCount: number;
    }>();
    expectTypeOf<ClassroomSchemas['AnnouncementsSeen']>().toEqualTypeOf<{
      seenAt: string;
      unreadCount: number;
    }>();
    expectTypeOf<
      ClassroomOperations['markAnnouncementsSeen']['requestBody']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      ClassroomOperations['markAnnouncementsSeen']['responses'][200]['content']['application/json']
    >().toEqualTypeOf<ClassroomSchemas['AnnouncementsSeen']>();
  });

  it('o evento `announcement.published` do stream traz o id e o contador', () => {
    type Published = StreamEventOf<'announcement.published'>;
    expectTypeOf<Published>().not.toBeNever();
    expectTypeOf<Published['data']['announcementId']>().toEqualTypeOf<string>();
    expectTypeOf<Published['data']['unreadCount']>().toEqualTypeOf<number>();
  });

  it('lista, conta e abre por GET sem CSRF; marca como visto por POST sem corpo, com CSRF', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({}));
    const api = createClassroomClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    await api.GET('/api/v1/announcements', { params: { query: { limit: 10, cursor: 'abc' } } });
    await api.GET('/api/v1/announcements/unread-count');
    await api.GET('/api/v1/announcements/{id}', { params: { path: { id: ID } } });
    await api.POST('/api/v1/announcements/seen');

    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/announcements?limit=10&cursor=abc`);
    expect(requests[1]?.url).toBe(`${BASE_URL}/api/v1/announcements/unread-count`);
    expect(requests[2]?.url).toBe(`${BASE_URL}/api/v1/announcements/${ID}`);
    for (const request of requests.slice(0, 3)) {
      expect(request.method).toBe('GET');
      expect(request.headers.get('X-CSRF-Token')).toBeNull();
    }
    expect(requests[3]?.method).toBe('POST');
    expect(requests[3]?.url).toBe(`${BASE_URL}/api/v1/announcements/seen`);
    expect(requests[3]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(requests[3]?.headers.get('Content-Type')).toBeNull();
    expect(await requests[3]?.text()).toBe('');
  });

  it('novidade fora do público lança ApiError 404', async () => {
    const problem = {
      type: 'about:blank',
      title: 'Não encontrada',
      status: 404,
      code: 'not_found',
    };
    const { fetch } = fakeFetch(
      () =>
        new Response(JSON.stringify(problem), {
          status: 404,
          headers: { 'Content-Type': 'application/problem+json' },
        }),
    );
    const api = createClassroomClient({ baseUrl: BASE_URL, fetch });

    const error = await api
      .GET('/api/v1/announcements/{id}', { params: { path: { id: ID } } })
      .catch((thrown: unknown) => thrown);

    if (!isApiError(error)) throw new Error('esperado ApiError');
    expect(error.status).toBe(404);
    expect(error.code).toBe('not_found');
  });
});

describe('novidades da equipe na janela 599', () => {
  it('expõe as oito operações do admin no verbo do contrato', () => {
    expectTypeOf<AdminPaths['/api/v1/announcements']['get']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/announcements']['post']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/announcements/{id}']['get']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/announcements/{id}']['patch']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/announcements/{id}']['delete']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/announcements/{id}/publish']['post']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/announcements/{id}/unschedule']['post']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/announcements/{id}/archive']['post']>().not.toBeNever();
    expectTypeOf<AdminPaths>().not.toHaveProperty('/api/v1/announcements/seen');
    expectTypeOf<AdminPaths>().not.toHaveProperty('/api/v1/announcements/unread-count');
  });

  it('a equipe vê o Markdown, o público, o estado e as datas; não é o esquema do aluno', () => {
    type Item = AdminSchemas['Announcement'];
    expectTypeOf<Item['bodyMd']>().toEqualTypeOf<string>();
    expectTypeOf<Item['bodyHtml']>().toEqualTypeOf<string>();
    expectTypeOf<Item['audience']>().toEqualTypeOf<AdminSchemas['Audience']>();
    expectTypeOf<Item['products']>().toEqualTypeOf<AdminSchemas['AudienceProductRef'][]>();
    expectTypeOf<Item['status']>().toEqualTypeOf<AdminSchemas['AnnouncementStatus']>();
    expectTypeOf<Item['publishAt']>().toEqualTypeOf<string | null>();
    expectTypeOf<Item['publishedAt']>().toEqualTypeOf<string | null>();
    expectTypeOf<Item['archivedAt']>().toEqualTypeOf<string | null>();
    expectTypeOf<Item['notify']>().toEqualTypeOf<boolean>();
    expectTypeOf<Item['authorId']>().toEqualTypeOf<string>();
    expectTypeOf<Item>().not.toHaveProperty('unread');
    expectTypeOf<Item>().not.toEqualTypeOf<ClassroomSchemas['Announcement']>();
    expectTypeOf<AdminSchemas['AnnouncementStatus']>().toEqualTypeOf<
      'draft' | 'scheduled' | 'published' | 'archived'
    >();
    expectTypeOf<AdminSchemas['AnnouncementPage']['items']>().toEqualTypeOf<Item[]>();
  });

  it('criar exige título e corpo; `pinned` e `notify` (default false) ficam obrigatórios no tipo', () => {
    type Create = AdminSchemas['CreateAnnouncement'];
    expectTypeOf<Create['title']>().toEqualTypeOf<string>();
    expectTypeOf<Create['bodyMd']>().toEqualTypeOf<string>();
    expectTypeOf<Create['pinned']>().toEqualTypeOf<boolean>();
    expectTypeOf<Create['notify']>().toEqualTypeOf<boolean>();
    expectTypeOf<Create['audience']>().toEqualTypeOf<AdminSchemas['Audience'] | undefined>();
    expectTypeOf<Create['products']>().toEqualTypeOf<
      AdminSchemas['AudienceProductInput'][] | undefined
    >();
    expectTypeOf<Create['coverImageId']>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<Create>().not.toHaveProperty('notifyAgain');
  });

  it('editar é parcial e tem `notifyAgain`; publicar tem corpo opcional com `publishAt`', () => {
    type Update = AdminSchemas['UpdateAnnouncement'];
    expectTypeOf<Update['title']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Update['pinned']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Update['notifyAgain']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Update['linkUrl']>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<AdminSchemas['PublishAnnouncement']>().toEqualTypeOf<{
      publishAt?: string | null;
    }>();
    expectTypeOf<AdminOperations['publishAnnouncement']['requestBody']>().toEqualTypeOf<
      { content: { 'application/json': AdminSchemas['PublishAnnouncement'] } } | undefined
    >();
    expectTypeOf<
      AdminOperations['unscheduleAnnouncement']['requestBody']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      AdminOperations['archiveAnnouncement']['requestBody']
    >().toEqualTypeOf<undefined>();
  });

  it('publicar, desagendar e arquivar devolvem a novidade; excluir devolve 204', () => {
    type Ok<Name extends keyof AdminOperations> = AdminOperations[Name] extends {
      responses: { 200: { content: { 'application/json': infer Body } } };
    }
      ? Body
      : never;
    expectTypeOf<Ok<'publishAnnouncement'>>().toEqualTypeOf<AdminSchemas['Announcement']>();
    expectTypeOf<Ok<'unscheduleAnnouncement'>>().toEqualTypeOf<AdminSchemas['Announcement']>();
    expectTypeOf<Ok<'archiveAnnouncement'>>().toEqualTypeOf<AdminSchemas['Announcement']>();
    expectTypeOf<Ok<'updateAnnouncement'>>().toEqualTypeOf<AdminSchemas['Announcement']>();
    expectTypeOf<
      AdminOperations['createAnnouncement']['responses'][201]['content']['application/json']
    >().toEqualTypeOf<AdminSchemas['Announcement']>();
    expectTypeOf<
      AdminOperations['deleteAnnouncement']['responses'][204]['content']
    >().toEqualTypeOf<undefined>();
  });

  it('lista com filtro, cria, abre, edita e exclui com corpo, caminho e CSRF', async () => {
    const { fetch, requests } = fakeFetch((request) =>
      request.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({}),
    );
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });
    const nova = {
      title: 'Turma nova',
      bodyMd: 'Inscrições **abertas**.',
      audience: 'product',
      products: [{ productType: 'course', productId: ID }],
      linkUrl: 'https://escola.example/turma',
      linkLabel: 'Saiba mais',
      coverImageId: ID,
      pinned: false,
      notify: true,
    } satisfies AdminSchemas['CreateAnnouncement'];

    await api.GET('/api/v1/announcements', {
      params: { query: { status: 'scheduled', limit: 20, cursor: 'abc' } },
    });
    await api.POST('/api/v1/announcements', { body: nova });
    await api.GET('/api/v1/announcements/{id}', { params: { path: { id: ID } } });
    await api.PATCH('/api/v1/announcements/{id}', {
      params: { path: { id: ID } },
      body: { pinned: true, coverImageId: null, notifyAgain: true },
    });
    const removed = await api.DELETE('/api/v1/announcements/{id}', {
      params: { path: { id: ID } },
    });

    expect(requests[0]?.url).toBe(
      `${BASE_URL}/api/v1/announcements?status=scheduled&limit=20&cursor=abc`,
    );
    expect(requests[0]?.headers.get('X-CSRF-Token')).toBeNull();
    expect(requests[1]?.method).toBe('POST');
    expect(requests[1]?.url).toBe(`${BASE_URL}/api/v1/announcements`);
    expect(requests[1]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(await requests[1]?.json()).toEqual(nova);
    expect(requests[2]?.method).toBe('GET');
    expect(requests[2]?.url).toBe(`${BASE_URL}/api/v1/announcements/${ID}`);
    expect(requests[3]?.method).toBe('PATCH');
    expect(requests[3]?.url).toBe(`${BASE_URL}/api/v1/announcements/${ID}`);
    expect(requests[3]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(await requests[3]?.json()).toEqual({
      pinned: true,
      coverImageId: null,
      notifyAgain: true,
    });
    expect(requests[4]?.method).toBe('DELETE');
    expect(requests[4]?.url).toBe(`${BASE_URL}/api/v1/announcements/${ID}`);
    expect(requests[4]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(removed.response.status).toBe(204);
    expect(removed.error).toBeUndefined();
  });

  it('publica SEM corpo: POST com CSRF, sem `Content-Type` e sem bytes no corpo', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({ id: ID, status: 'published' }));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    const result = await api.POST('/api/v1/announcements/{id}/publish', {
      params: { path: { id: ID } },
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/announcements/${ID}/publish`);
    expect(requests[0]?.headers.get('X-CSRF-Token')).toBe('tok');
    // Sem corpo não pode haver `Content-Type: application/json`: o Fastify recusa JSON vazio.
    expect(requests[0]?.headers.get('Content-Type')).toBeNull();
    expect(await requests[0]?.text()).toBe('');
    expect(result.data?.status).toBe('published');
  });

  it('publica com corpo: agenda com `publishAt` ou publica já com `{}` e `null`', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({}));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });
    const publishAt = '2026-12-10T12:00:00Z';

    await api.POST('/api/v1/announcements/{id}/publish', {
      params: { path: { id: ID } },
      body: { publishAt },
    });
    await api.POST('/api/v1/announcements/{id}/publish', {
      params: { path: { id: ID } },
      body: { publishAt: null },
    });
    await api.POST('/api/v1/announcements/{id}/publish', {
      params: { path: { id: ID } },
      body: {},
    });

    for (const request of requests) {
      expect(request.url).toBe(`${BASE_URL}/api/v1/announcements/${ID}/publish`);
      expect(request.headers.get('X-CSRF-Token')).toBe('tok');
      expect(request.headers.get('Content-Type')).toBe('application/json');
    }
    expect(await requests[0]?.json()).toEqual({ publishAt });
    expect(await requests[1]?.json()).toEqual({ publishAt: null });
    expect(await requests[2]?.json()).toEqual({});
  });

  it('desagenda e arquiva por POST sem corpo, com CSRF', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({}));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    await api.POST('/api/v1/announcements/{id}/unschedule', { params: { path: { id: ID } } });
    await api.POST('/api/v1/announcements/{id}/archive', { params: { path: { id: ID } } });

    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/announcements/${ID}/unschedule`);
    expect(requests[1]?.url).toBe(`${BASE_URL}/api/v1/announcements/${ID}/archive`);
    for (const request of requests) {
      expect(request.method).toBe('POST');
      expect(request.headers.get('X-CSRF-Token')).toBe('tok');
      expect(request.headers.get('Content-Type')).toBeNull();
      expect(await request.text()).toBe('');
    }
  });

  it('transição inválida lança ApiError 409', async () => {
    const problem = { type: 'about:blank', title: 'Conflito', status: 409, code: 'conflict' };
    const { fetch } = fakeFetch(
      () =>
        new Response(JSON.stringify(problem), {
          status: 409,
          headers: { 'Content-Type': 'application/problem+json' },
        }),
    );
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    const error = await api
      .POST('/api/v1/announcements/{id}/unschedule', { params: { path: { id: ID } } })
      .catch((thrown: unknown) => thrown);

    if (!isApiError(error)) throw new Error('esperado ApiError');
    expect(error.status).toBe(409);
    expect(error.code).toBe('conflict');
  });

  it('a capa da novidade sobe como imagem `content_image`, só no admin', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({}, { status: 201 }));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });
    const purpose: AdminImagePurpose = 'content_image';

    await uploadAdminImage(api, new Blob(['x'], { type: 'image/png' }), purpose);

    const form = await requests[0]?.formData();
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/images`);
    expect(requests[0]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(form?.get('purpose')).toBe('content_image');
    expectTypeOf<AdminSchemas['Image']['purpose']>().toEqualTypeOf<AdminImagePurpose>();
    expectTypeOf<'content_image'>().toExtend<AdminImagePurpose>();
    expectTypeOf<'content_image'>().not.toExtend<ImagePurpose>();
  });
});
