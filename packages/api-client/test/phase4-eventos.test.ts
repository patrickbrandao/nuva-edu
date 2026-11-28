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
  isApiError,
  uploadAdminImage,
} from '../src/index';

const BASE_URL = 'http://api.test';
const ID = '0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70';
const FROM = '2026-12-01T00:00:00Z';
const TO = '2026-12-31T23:59:59Z';

function fakeFetch(respond: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  const fetch = async (request: Request) => {
    requests.push(request);
    return respond(request);
  };
  return { fetch, requests };
}

describe('eventos do aluno na janela 598', () => {
  it('expõe as cinco operações do classroom, todas de leitura', () => {
    expectTypeOf<ClassroomPaths['/api/v1/events']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/events/live']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/events/recordings']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/events/{id}']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/events/{id}/join']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/events']['post']>().toEqualTypeOf<undefined>();
    expectTypeOf<ClassroomPaths['/api/v1/events/{id}']['patch']>().toEqualTypeOf<undefined>();
    expectTypeOf<ClassroomPaths['/api/v1/events/{id}']['delete']>().toEqualTypeOf<undefined>();
    expectTypeOf<ClassroomPaths>().not.toHaveProperty('/api/v1/events/{id}/cancel');
  });

  it('a agenda exige o intervalo e traz a hora do servidor', () => {
    expectTypeOf<ClassroomOperations['listEventAgenda']['parameters']['query']>().toEqualTypeOf<{
      from: string;
      to: string;
    }>();
    expectTypeOf<ClassroomSchemas['EventAgenda']>().toEqualTypeOf<{
      serverTime: string;
      items: ClassroomSchemas['EventSummary'][];
    }>();
  });

  it('o link de transmissão só sai pelo join: agenda, detalhe e gravação não o trazem', () => {
    expectTypeOf<ClassroomSchemas['EventSummary']>().not.toHaveProperty('streamUrl');
    expectTypeOf<ClassroomSchemas['EventView']>().not.toHaveProperty('streamUrl');
    expectTypeOf<ClassroomSchemas['EventRecording']>().not.toHaveProperty('streamUrl');
    expectTypeOf<ClassroomSchemas['EventSummary']>().not.toHaveProperty('descriptionMd');
    expectTypeOf<ClassroomSchemas['EventSummary']>().not.toHaveProperty('recordingLessonId');
    expectTypeOf<ClassroomSchemas['EventSummary']>().not.toHaveProperty('createdBy');
    expectTypeOf<ClassroomSchemas['EventJoin']>().toEqualTypeOf<{
      streamUrl: string;
      endsAt: string;
    }>();
  });

  it('o detalhe diz se pode entrar, quando o link abre e onde está a gravação', () => {
    type View = ClassroomSchemas['EventView'];
    expectTypeOf<View['canJoin']>().toEqualTypeOf<boolean>();
    expectTypeOf<View['hasRecording']>().toEqualTypeOf<boolean>();
    expectTypeOf<View['serverTime']>().toEqualTypeOf<string>();
    expectTypeOf<View['joinOpensAt']>().toEqualTypeOf<string>();
    expectTypeOf<View['coverImageId']>().toEqualTypeOf<string | null>();
    expectTypeOf<View['products']>().toEqualTypeOf<ClassroomSchemas['AudienceProductRef'][]>();
    expectTypeOf<View['recording']>().toEqualTypeOf<ClassroomSchemas['EventRecordingRef'] | null>();
    expectTypeOf<ClassroomSchemas['EventRecording']['recording']>().toEqualTypeOf<
      ClassroomSchemas['EventRecordingRef']
    >();
    expectTypeOf<ClassroomSchemas['EventRecordingPage']['items']>().toEqualTypeOf<
      ClassroomSchemas['EventRecording'][]
    >();
  });

  it('o 409 do join é um Problem com `opensAt` opcional', () => {
    type Conflict =
      ClassroomOperations['joinEvent']['responses'][409]['content']['application/problem+json'];
    expectTypeOf<Conflict>().toEqualTypeOf<ClassroomSchemas['EventJoinConflictProblem']>();
    expectTypeOf<Conflict['opensAt']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Conflict['code']>().toEqualTypeOf<ClassroomSchemas['Problem']['code']>();
  });

  it('tipo, status, público e produto do público são os mesmos nos dois contratos', () => {
    expectTypeOf<ClassroomSchemas['EventKind']>().toEqualTypeOf<AdminSchemas['EventKind']>();
    expectTypeOf<ClassroomSchemas['EventStatus']>().toEqualTypeOf<AdminSchemas['EventStatus']>();
    expectTypeOf<ClassroomSchemas['Audience']>().toEqualTypeOf<AdminSchemas['Audience']>();
    expectTypeOf<ClassroomSchemas['AudienceProductRef']>().toEqualTypeOf<
      AdminSchemas['AudienceProductRef']
    >();
    expectTypeOf<ClassroomSchemas['EventKind']>().toEqualTypeOf<
      'live' | 'meeting' | 'workshop' | 'other'
    >();
    expectTypeOf<ClassroomSchemas['EventStatus']>().toEqualTypeOf<
      'upcoming' | 'live' | 'past' | 'canceled'
    >();
    expectTypeOf<ClassroomSchemas['Audience']>().toEqualTypeOf<'all' | 'active' | 'product'>();
  });

  it('consulta agenda, ao vivo, gravações, detalhe e join por GET, sem CSRF', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({}));
    const api = createClassroomClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    await api.GET('/api/v1/events', { params: { query: { from: FROM, to: TO } } });
    await api.GET('/api/v1/events/live');
    await api.GET('/api/v1/events/recordings', { params: { query: { limit: 10, cursor: 'abc' } } });
    await api.GET('/api/v1/events/{id}', { params: { path: { id: ID } } });
    await api.GET('/api/v1/events/{id}/join', { params: { path: { id: ID } } });

    const from = encodeURIComponent(FROM);
    const to = encodeURIComponent(TO);
    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/events?from=${from}&to=${to}`);
    expect(requests[1]?.url).toBe(`${BASE_URL}/api/v1/events/live`);
    expect(requests[2]?.url).toBe(`${BASE_URL}/api/v1/events/recordings?limit=10&cursor=abc`);
    expect(requests[3]?.url).toBe(`${BASE_URL}/api/v1/events/${ID}`);
    expect(requests[4]?.url).toBe(`${BASE_URL}/api/v1/events/${ID}/join`);
    for (const request of requests) {
      expect(request.method).toBe('GET');
      expect(request.headers.get('X-CSRF-Token')).toBeNull();
    }
  });

  it('o join fora da janela lança ApiError com `event_not_open` e `opensAt` no problem', async () => {
    const problem = {
      type: 'about:blank',
      title: 'Ainda não abriu',
      status: 409,
      code: 'event_not_open',
      opensAt: '2026-12-01T18:45:00Z',
    };
    const { fetch } = fakeFetch(
      () =>
        new Response(JSON.stringify(problem), {
          status: 409,
          headers: { 'Content-Type': 'application/problem+json' },
        }),
    );
    const api = createClassroomClient({ baseUrl: BASE_URL, fetch });

    const error = await api
      .GET('/api/v1/events/{id}/join', { params: { path: { id: ID } } })
      .catch((thrown: unknown) => thrown);

    if (!isApiError(error)) throw new Error('esperado ApiError');
    expect(error.status).toBe(409);
    expect(error.code).toBe('event_not_open');
    expect(error.problem.opensAt).toBe('2026-12-01T18:45:00Z');
  });
});

describe('eventos da equipe na janela 598', () => {
  it('expõe as seis operações do admin no verbo do contrato', () => {
    expectTypeOf<AdminPaths['/api/v1/events']['get']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/events']['post']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/events/{id}']['get']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/events/{id}']['patch']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/events/{id}']['delete']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/events/{id}/cancel']['post']>().not.toBeNever();
    expectTypeOf<AdminPaths>().not.toHaveProperty('/api/v1/events/live');
    expectTypeOf<AdminPaths>().not.toHaveProperty('/api/v1/events/{id}/join');
  });

  it('a equipe vê o link, o Markdown, a aula da gravação e o cancelamento', () => {
    type Event = AdminSchemas['Event'];
    expectTypeOf<Event['streamUrl']>().toEqualTypeOf<string | null>();
    expectTypeOf<Event['descriptionMd']>().toEqualTypeOf<string>();
    expectTypeOf<Event['descriptionHtml']>().toEqualTypeOf<string>();
    expectTypeOf<Event['recordingLessonId']>().toEqualTypeOf<string | null>();
    expectTypeOf<Event['seriesId']>().toEqualTypeOf<string | null>();
    expectTypeOf<Event['coverImageId']>().toEqualTypeOf<string | null>();
    expectTypeOf<Event['canceledAt']>().toEqualTypeOf<string | null>();
    expectTypeOf<Event['products']>().toEqualTypeOf<AdminSchemas['AudienceProductRef'][]>();
    expectTypeOf<Event>().not.toHaveProperty('canJoin');
  });

  it('a lista é paginada com a hora do servidor; criar devolve a lista dos criados', () => {
    expectTypeOf<AdminSchemas['EventPage']['items']>().toEqualTypeOf<AdminSchemas['Event'][]>();
    expectTypeOf<AdminSchemas['EventPage']['serverTime']>().toEqualTypeOf<string>();
    expectTypeOf<AdminSchemas['EventList']>().toEqualTypeOf<{ items: AdminSchemas['Event'][] }>();
    expectTypeOf<
      AdminOperations['createEvent']['responses'][201]['content']['application/json']
    >().toEqualTypeOf<AdminSchemas['EventList']>();
    expectTypeOf<
      AdminOperations['cancelEvent']['responses'][200]['content']['application/json']
    >().toEqualTypeOf<AdminSchemas['Event']>();
    expectTypeOf<
      AdminOperations['deleteEvent']['responses'][204]['content']
    >().toEqualTypeOf<undefined>();
  });

  it('o produto do público entra só com tipo e id; a edição não repete semanas', () => {
    expectTypeOf<AdminSchemas['AudienceProductInput']>().toEqualTypeOf<{
      productType: AdminSchemas['ProductType'];
      productId: string;
    }>();
    expectTypeOf<AdminSchemas['CreateEvent']['repeatWeeks']>().toEqualTypeOf<number>();
    expectTypeOf<AdminSchemas['CreateEvent']['products']>().toEqualTypeOf<
      AdminSchemas['AudienceProductInput'][] | undefined
    >();
    expectTypeOf<AdminSchemas['UpdateEvent']>().not.toHaveProperty('repeatWeeks');
    expectTypeOf<AdminSchemas['UpdateEvent']['title']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<AdminSchemas['UpdateEvent']['streamUrl']>().toEqualTypeOf<
      string | null | undefined
    >();
  });

  it('lista com filtros, cria, edita, cancela e exclui com corpo, caminho e CSRF', async () => {
    const { fetch, requests } = fakeFetch((request) =>
      request.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({}),
    );
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });
    const novo = {
      title: 'Aula ao vivo',
      descriptionMd: 'Tira-dúvidas',
      kind: 'live',
      startsAt: '2026-12-01T19:00:00-03:00',
      endsAt: '2026-12-01T20:00:00-03:00',
      streamUrl: 'https://meet.example/abc',
      audience: 'product',
      products: [{ productType: 'course', productId: ID }],
      courseId: ID,
      repeatWeeks: 4,
    } satisfies AdminSchemas['CreateEvent'];

    await api.GET('/api/v1/events', {
      params: { query: { from: FROM, courseId: ID, limit: 20 } },
    });
    await api.POST('/api/v1/events', { body: novo });
    await api.GET('/api/v1/events/{id}', { params: { path: { id: ID } } });
    await api.PATCH('/api/v1/events/{id}', {
      params: { path: { id: ID } },
      body: { streamUrl: null, audience: 'all', recordingLessonId: ID },
    });
    await api.POST('/api/v1/events/{id}/cancel', { params: { path: { id: ID } } });
    const removed = await api.DELETE('/api/v1/events/{id}', { params: { path: { id: ID } } });

    expect(requests[0]?.url).toBe(
      `${BASE_URL}/api/v1/events?from=${encodeURIComponent(FROM)}&courseId=${ID}&limit=20`,
    );
    expect(requests[0]?.headers.get('X-CSRF-Token')).toBeNull();
    expect(requests[1]?.method).toBe('POST');
    expect(requests[1]?.url).toBe(`${BASE_URL}/api/v1/events`);
    expect(requests[1]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(await requests[1]?.json()).toEqual(novo);
    expect(requests[2]?.url).toBe(`${BASE_URL}/api/v1/events/${ID}`);
    expect(requests[3]?.method).toBe('PATCH');
    expect(requests[3]?.url).toBe(`${BASE_URL}/api/v1/events/${ID}`);
    expect(requests[3]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(await requests[3]?.json()).toEqual({
      streamUrl: null,
      audience: 'all',
      recordingLessonId: ID,
    });
    expect(requests[4]?.method).toBe('POST');
    expect(requests[4]?.url).toBe(`${BASE_URL}/api/v1/events/${ID}/cancel`);
    expect(requests[4]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(requests[5]?.method).toBe('DELETE');
    expect(requests[5]?.url).toBe(`${BASE_URL}/api/v1/events/${ID}`);
    expect(requests[5]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(removed.response.status).toBe(204);
    expect(removed.error).toBeUndefined();
  });

  it('a capa do evento sobe como imagem `event_cover`', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({}, { status: 201 }));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });
    const purpose: AdminImagePurpose = 'event_cover';

    await uploadAdminImage(api, new Blob(['x'], { type: 'image/png' }), purpose);

    const form = await requests[0]?.formData();
    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/images`);
    expect(form?.get('purpose')).toBe('event_cover');
    expectTypeOf<AdminSchemas['Image']['purpose']>().toEqualTypeOf<AdminImagePurpose>();
  });
});
