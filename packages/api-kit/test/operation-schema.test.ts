import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import {
  ContractError,
  loadContract,
  operationInputSchema,
  operationOutputSchema,
  parseContract,
} from '../src/index.ts';
import { fixtureContract } from './helpers.ts';
import { PHASE1_FIXTURE } from './phase1-helpers.ts';

type Document = {
  paths: Record<string, Record<string, Record<string, unknown>>>;
  components: { schemas: Record<string, Record<string, unknown>> };
};

/** O contrato de teste com as formas que as ferramentas MCP encontram no contrato real. */
function schemaContract(change: (document: Document) => void = () => {}) {
  const document = structuredClone(fixtureContract().document) as Document;
  document.components.schemas.Refund = {
    type: 'object',
    required: [['amountCents'], 'reason'].flat(),
    properties: {
      amountCents: { type: 'integer', minimum: 1, example: 1990 },
      reason: { $ref: '#/components/schemas/Reason' },
      example: { type: 'string', 'x-nuva-note': 'propriedade chamada example' },
    },
    additionalProperties: false,
    example: { amountCents: 1990 },
  };
  document.components.schemas.Reason = {
    type: 'string',
    enum: ['duplicate', 'requested'],
    'x-nuva-labels': { duplicate: 'Duplicado' },
  };
  document.components.schemas.Node = {
    type: 'object',
    properties: { children: { type: 'array', items: { $ref: '#/components/schemas/Node' } } },
  };
  document.paths['/api/v1/items/{id}/refunds'] = {
    post: {
      operationId: 'refundItem',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'notify', in: 'query', schema: { type: 'boolean', default: true } },
        { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
        { name: 'session', in: 'cookie', schema: { type: 'string' } },
      ],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Refund' } } },
      },
      responses: {
        '202': { description: 'Aceito.' },
        '201': {
          description: 'Criado.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } },
        },
        '400': { $ref: '#/components/responses/Problem' },
      },
    },
  };
  change(document);
  return parseContract(document, 'esquemas.yaml');
}

// O pacote é CommonJS: sob NodeNext o `default` pode vir embrulhado.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as unknown as (ajv: Ajv2020) => void;

function compile(schema: Record<string, unknown>) {
  // Modo estrito: palavra desconhecida (do OpenAPI) faria a compilação falhar.
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats(ajv);
  return ajv.compile(schema);
}

describe('operationInputSchema', () => {
  it('junta caminho, consulta, cabeçalho e corpo num objeto só', () => {
    const input = operationInputSchema(schemaContract(), 'refundItem');
    expect(input.schema).toEqual({
      type: 'object',
      properties: {
        id: { type: 'integer', minimum: 1 },
        notify: { type: 'boolean', default: true },
        idempotencyKey: { type: 'string' },
        amountCents: { type: 'integer', minimum: 1 },
        reason: { $ref: '#/$defs/Reason' },
        example: { type: 'string' },
      },
      required: ['id', 'idempotencyKey', 'amountCents', 'reason'],
      additionalProperties: false,
      $defs: { Reason: { type: 'string', enum: ['duplicate', 'requested'] } },
    });
    expect(input.arguments).toEqual({
      id: { in: 'path', name: 'id' },
      notify: { in: 'query', name: 'notify' },
      idempotencyKey: { in: 'header', name: 'Idempotency-Key' },
      amountCents: { in: 'body', name: 'amountCents' },
      reason: { in: 'body', name: 'reason' },
      example: { in: 'body', name: 'example' },
    });
  });

  it('o esquema vale sozinho num validador estrito', () => {
    const validate = compile(operationInputSchema(schemaContract(), 'refundItem').schema);
    expect(validate({ id: 3, idempotencyKey: 'k', amountCents: 10, reason: 'duplicate' })).toBe(
      true,
    );
    expect(validate({ id: 3, idempotencyKey: 'k', amountCents: 10, reason: 'outro' })).toBe(false);
    expect(
      validate({ id: 3, idempotencyKey: 'k', amountCents: 10, reason: 'duplicate', x: 1 }),
    ).toBe(false);
  });

  it('não altera o documento do contrato', () => {
    const contract = schemaContract();
    const before = structuredClone(contract.document);
    operationInputSchema(contract, 'refundItem');
    operationOutputSchema(contract, 'refundItem');
    expect(contract.document).toEqual(before);
  });

  it('split separa os argumentos no formato de invokeOperation', () => {
    const input = operationInputSchema(schemaContract(), 'refundItem');
    expect(
      input.split({
        id: 3,
        notify: false,
        idempotencyKey: 'k-1',
        amountCents: 10,
        reason: 'duplicate',
        ignorado: undefined,
        extra: 1,
      }),
    ).toEqual({
      params: { id: 3 },
      query: { notify: false },
      headers: { 'Idempotency-Key': 'k-1' },
      // Nome desconhecido vai ao corpo: quem recusa é a validação do contrato.
      body: { amountCents: 10, reason: 'duplicate', extra: 1 },
    });
    // Corpo obrigatório sem campos: objeto vazio, para a validação apontar o que falta.
    expect(input.split({ id: 3 }).body).toEqual({});
  });

  it('split não deixa um argumento virar protótipo', () => {
    const input = operationInputSchema(schemaContract(), 'refundItem');
    const split = input.split(JSON.parse('{"id":1,"__proto__":{"admin":true}}'));
    expect(Object.getPrototypeOf(split.body)).toBe(Object.prototype);
    expect(Object.hasOwn(split.body ?? {}, '__proto__')).toBe(true);
    expect(({} as { admin?: boolean }).admin).toBeUndefined();
  });

  it('operação sem corpo: só parâmetros; nome desconhecido vai à consulta', () => {
    const input = operationInputSchema(fixtureContract(), 'listItems');
    expect(input.schema).toEqual({
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
        tag: { type: 'array', items: { type: 'string' } },
        xTraceLevel: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    });
    expect(input.split({ limit: 5, xTraceLevel: 2, outro: 'x' })).toEqual({
      params: {},
      query: { limit: 5, outro: 'x' },
      headers: { 'X-Trace-Level': '2' },
      body: undefined,
    });
    expect(operationInputSchema(fixtureContract(), 'getHealth').schema).toEqual({
      type: 'object',
      properties: {},
      additionalProperties: false,
    });
  });

  it('corpo opcional: nenhum campo dele é obrigatório, e sem campos não há corpo', () => {
    const contract = schemaContract((document) => {
      const operation = document.paths['/api/v1/items/{id}/refunds']?.post as {
        requestBody: { required: boolean };
      };
      operation.requestBody.required = false;
    });
    const input = operationInputSchema(contract, 'refundItem');
    expect(input.schema.required).toEqual(['id', 'idempotencyKey']);
    expect(input.split({ id: 1 }).body).toBeUndefined();
    expect(input.split({ id: 1, amountCents: 5 }).body).toEqual({ amountCents: 5 });
  });

  it('corpo que aceita campos livres mantém additionalProperties', () => {
    const contract = schemaContract((document) => {
      document.components.schemas.Refund = {
        type: 'object',
        properties: { note: { type: 'string' } },
        additionalProperties: { $ref: '#/components/schemas/Reason' },
      };
    });
    const { schema } = operationInputSchema(contract, 'refundItem');
    expect(schema.additionalProperties).toEqual({ $ref: '#/$defs/Reason' });
    expect(schema.$defs).toHaveProperty('Reason');
  });

  it('colisão de nomes entre parâmetro e corpo é acusada', () => {
    const colliding = schemaContract((document) => {
      const refund = document.components.schemas.Refund as { properties: Record<string, unknown> };
      refund.properties.id = { type: 'string' };
    });
    expect(() => operationInputSchema(colliding, 'refundItem')).toThrow(ContractError);
    expect(() => operationInputSchema(colliding, 'refundItem')).toThrow(
      /o argumento "id" aparece duas vezes na entrada \(path e body\)/,
    );

    const header = schemaContract((document) => {
      const refund = document.components.schemas.Refund as { properties: Record<string, unknown> };
      refund.properties.idempotencyKey = { type: 'string' };
    });
    expect(() => operationInputSchema(header, 'refundItem')).toThrow(
      /"idempotencyKey".*header e body/,
    );
  });

  it('corpo que não é objeto simples é recusado com mensagem clara', () => {
    for (const body of [
      { type: 'array', items: { type: 'string' } },
      { allOf: [{ $ref: '#/components/schemas/Reason' }] },
      { type: 'object', properties: { a: { type: 'string' } }, oneOf: [{ required: ['a'] }] },
    ]) {
      const contract = schemaContract((document) => {
        document.components.schemas.Refund = body;
      });
      expect(() => operationInputSchema(contract, 'refundItem')).toThrow(
        /o corpo JSON não é um objeto simples/,
      );
    }
  });

  it('corpo multipart não entra: só os parâmetros', () => {
    const input = operationInputSchema(loadContract(PHASE1_FIXTURE), 'uploadImage');
    expect(input.schema.properties).toEqual({});
  });

  it('operação inexistente lança', () => {
    expect(() => operationInputSchema(fixtureContract(), 'naoExiste')).toThrow(ContractError);
  });
});

describe('operationOutputSchema', () => {
  it('devolve o corpo da resposta de sucesso de menor status, com os $defs', () => {
    const schema = operationOutputSchema(fixtureContract(), 'listItems');
    expect(schema).toMatchObject({
      allOf: [{ $ref: '#/$defs/Page' }, { type: 'object', required: ['items'] }],
      $defs: { Page: { type: 'object' }, Item: { type: 'object', additionalProperties: false } },
    });
    const validate = compile(schema ?? {});
    expect(validate({ items: [], nextCursor: null })).toBe(true);
    expect(validate({ items: [{ id: 'x' }], nextCursor: null })).toBe(false);
  });

  it('esquema recursivo não entra em laço', () => {
    const schema = operationOutputSchema(schemaContract(), 'refundItem');
    expect(schema).toEqual({
      $ref: '#/$defs/Node',
      $defs: {
        Node: {
          type: 'object',
          properties: { children: { type: 'array', items: { $ref: '#/$defs/Node' } } },
        },
      },
    });
    expect(compile(schema ?? {})({ children: [{ children: [] }] })).toBe(true);
  });

  it('resposta sem corpo ou que não é JSON: null', () => {
    expect(operationOutputSchema(fixtureContract(), 'deleteItem')).toBeNull();
    expect(operationOutputSchema(fixtureContract(), 'login')).toBeNull();
    expect(operationOutputSchema(loadContract(PHASE1_FIXTURE), 'oauthCallback')).toBeNull();
  });

  it('referência fora de components.schemas é recusada', () => {
    const contract = schemaContract((document) => {
      document.components.schemas.Node = { $ref: 'https://exemplo.test/esquema.json' };
    });
    expect(() => operationOutputSchema(contract, 'refundItem')).toThrow(/referência não suportada/);
  });
});
