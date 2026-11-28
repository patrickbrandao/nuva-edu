# Catálogo de ferramentas do MCP

<!-- Gerado por `pnpm --filter @nuva-edu/admin-api mcp:catalog`. Não edite à mão. -->

64 ferramentas. A permissão de cada uma é a da operação da API administrativa que ela executa.

| Ferramenta | Operação | Permissão | Papel | Tipo |
| --- | --- | --- | --- | --- |
| `users_list` | `listUsers` | `users.list` | `manager`, `admin` | leitura |
| `users_get` | `getUser` | `users.list` | `manager`, `admin` | leitura |
| `users_suspend` | `suspendUser` | `users.suspend` | `manager`, `admin` | destrutiva |
| `users_unsuspend` | `reactivateUser` | `users.suspend` | `manager`, `admin` | escrita |
| `users_set_role` | `setUserRole` | `staff.manage` | `admin` | destrutiva |
| `entitlements_list` | `listUserEntitlements` | `entitlement.manage` | `manager`, `admin` | leitura |
| `entitlements_grant` | `grantEntitlement` | `entitlement.manage` | `manager`, `admin` | escrita |
| `entitlements_revoke` | `revokeEntitlement` | `entitlement.manage` | `manager`, `admin` | destrutiva |
| `courses_list` | `listCourses` | `course.edit` | `manager`, `admin` | leitura |
| `courses_get` | `getCourse` | `course.edit` | `manager`, `admin` | leitura |
| `courses_create` | `createCourse` | `course.create` | `manager`, `admin` | escrita |
| `courses_update` | `updateCourse` | `course.edit` | `manager`, `admin` | escrita |
| `courses_publish` | `publishCourse` | `course.publish` | `manager`, `admin` | escrita |
| `courses_unpublish` | `unpublishCourse` | `course.publish` | `manager`, `admin` | escrita |
| `modules_create` | `createModule` | `course.edit` | `manager`, `admin` | escrita |
| `modules_update` | `updateModule` | `course.edit` | `manager`, `admin` | escrita |
| `lessons_get` | `getLesson` | `course.edit` | `manager`, `admin` | leitura |
| `lessons_create` | `createLesson` | `course.edit` | `manager`, `admin` | escrita |
| `lessons_update` | `updateLesson` | `course.edit` | `manager`, `admin` | escrita |
| `lessons_reorder` | `reorderLessons` | `course.edit` | `manager`, `admin` | escrita |
| `ebooks_list` | `listEbooks` | `ebook.link` | `manager`, `admin` | leitura |
| `ebooks_get` | `getEbook` | `ebook.link` | `manager`, `admin` | leitura |
| `ebooks_create` | `createEbook` | `ebook_bundle.manage` | `manager`, `admin` | escrita |
| `ebooks_update` | `updateEbook` | `ebook_bundle.manage` | `manager`, `admin` | escrita |
| `bundles_list` | `listBundles` | `ebook_bundle.manage` | `manager`, `admin` | leitura |
| `bundles_get` | `getBundle` | `ebook_bundle.manage` | `manager`, `admin` | leitura |
| `bundles_create` | `createBundle` | `ebook_bundle.manage` | `manager`, `admin` | escrita |
| `bundles_update` | `updateBundle` | `ebook_bundle.manage` | `manager`, `admin` | escrita |
| `products_set_price` | `updateCourse`, `updateEbook`, `updateBundle` | `course.edit`, `ebook_bundle.manage`, `product.set_price` | `admin` | escrita |
| `products_delete` | `deleteCourse`, `deleteEbook`, `deleteBundle` | `course.delete`, `ebook_bundle.manage` | `manager`, `admin` | destrutiva |
| `orders_list` | `listOrders` | `sales.view` | `manager`, `admin` | leitura |
| `orders_get` | `getOrder` | `sales.view` | `manager`, `admin` | leitura |
| `subscriptions_list` | `listSubscriptions` | `sales.view` | `manager`, `admin` | leitura |
| `orders_refund` | `requestOrderRefund` | `order.refund` | `admin` | destrutiva |
| `plans_list` | `listPlans` | `plan.manage` | `admin` | leitura |
| `plans_create` | `createPlan` | `plan.manage` | `admin` | escrita |
| `plans_update` | `updatePlan` | `plan.manage` | `admin` | escrita |
| `coupons_list` | `listCoupons` | `coupon.manage` | `admin` | leitura |
| `coupons_create` | `createCoupon` | `coupon.manage` | `admin` | escrita |
| `coupons_update` | `updateCoupon` | `coupon.manage` | `admin` | escrita |
| `forum_topics_list` | `listForumTopicsForModeration` | `forum.moderate` | `manager`, `admin` | leitura |
| `forum_posts_list` | `listForumPostsForModeration` | `forum.moderate` | `manager`, `admin` | leitura |
| `forum_topic_close` | `moderateForumTopic` | `forum.moderate` | `manager`, `admin` | escrita |
| `forum_topic_pin` | `moderateForumTopic` | `forum.moderate` | `manager`, `admin` | escrita |
| `forum_post_hide` | `createForumModerationAction` | `forum.moderate` | `manager`, `admin` | escrita |
| `forum_categories_create` | `createForumCategory` | `forum.category.manage` | `manager`, `admin` | escrita |
| `reports_list` | `listForumModerationQueue` | `report.handle` | `manager`, `admin` | leitura |
| `reports_resolve` | `createForumModerationAction` | `forum.moderate` | `manager`, `admin` | escrita |
| `tickets_list` | `listTickets` | `ticket.handle` | `manager`, `admin` | leitura |
| `tickets_get` | `getTicket` | `ticket.handle` | `manager`, `admin` | leitura |
| `tickets_reply` | `replyToTicket` | `ticket.handle` | `manager`, `admin` | escrita |
| `tickets_set_status` | `updateTicket` | `ticket.handle` | `manager`, `admin` | escrita |
| `events_list` | `listEvents` | `event.manage` | `manager`, `admin` | leitura |
| `events_create` | `createEvent` | `event.manage` | `manager`, `admin` | escrita |
| `events_update` | `updateEvent` | `event.manage` | `manager`, `admin` | escrita |
| `announcements_list` | `listAnnouncements` | `announcement.publish` | `manager`, `admin` | leitura |
| `announcements_create` | `createAnnouncement` | `announcement.publish` | `manager`, `admin` | escrita |
| `announcements_update` | `updateAnnouncement` | `announcement.publish` | `manager`, `admin` | escrita |
| `announcements_publish` | `publishAnnouncement` | `announcement.publish` | `manager`, `admin` | escrita |
| `jobs_failed_list` | `listOpsJobs` | `ops.manage` | `admin` | leitura |
| `webhooks_failed_list` | `listWebhookEvents` | `ops.manage` | `admin` | leitura |
| `audit_search` | `listAuditEntries` | `audit.view` | `admin` | leitura |
| `settings_get` | `getBranding`, `getCertificateSettings` | `settings.manage` | `admin` | leitura |
| `settings_update` | `saveCertificateSettings` | `settings.manage` | `admin` | escrita |

## users_list

**Listar usuários.** Lista alunos e equipe, com busca por nome ou e-mail (q), filtros por papel e situação e paginação por cursor (limit de 1 a 100).

- Operação: `listUsers` (`GET /api/v1/users`)
- Permissão: `users.list`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `q` | string | não |  |
| `role` | UserRole | não |  |
| `status` | "active" \| "suspended" \| "unverified" | não |  |
| `sort` | "name" \| "-createdAt" \| "-lastLoginAt" | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "q": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "role": {
      "$ref": "#/$defs/UserRole"
    },
    "status": {
      "type": "string",
      "enum": [
        "active",
        "suspended",
        "unverified"
      ]
    },
    "sort": {
      "type": "string",
      "enum": [
        "name",
        "-createdAt",
        "-lastLoginAt"
      ],
      "default": "-createdAt"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "UserRole": {
      "type": "string",
      "enum": [
        "student",
        "instructor",
        "manager",
        "admin"
      ],
      "description": "Papel do usuário (`specs/008-papeis-e-permissoes.md`)."
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## users_get

**Ver usuário.** Devolve a ficha de um usuário: dados da conta, papel, situação e a suspensão vigente.

- Operação: `getUser` (`GET /api/v1/users/{id}`)
- Permissão: `users.list`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## users_suspend

**Suspender usuário.** Suspende um usuário. kind "full" encerra as sessões e impede o login; "posting" só impede publicar. durationDays nulo é por tempo indeterminado. Suspender conta da equipe exige o papel admin.

- Operação: `suspendUser` (`POST /api/v1/users/{id}/suspend`)
- Permissão: `users.suspend`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: true`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `kind` | SuspensionKind | sim |  |
| `reason` | string | sim | Motivo interno, visível só à equipe. |
| `durationDays` | 1 \| 7 \| 30 \| null | sim | Prazo em dias; `null` é por tempo indeterminado. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "kind": {
      "$ref": "#/$defs/SuspensionKind"
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 500,
      "description": "Motivo interno, visível só à equipe."
    },
    "durationDays": {
      "type": [
        "integer",
        "null"
      ],
      "enum": [
        1,
        7,
        30,
        null
      ],
      "description": "Prazo em dias; `null` é por tempo indeterminado."
    }
  },
  "required": [
    "id",
    "kind",
    "reason",
    "durationDays"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "SuspensionKind": {
      "type": "string",
      "enum": [
        "posting",
        "full"
      ],
      "description": "`posting` impede publicar; `full` encerra as sessões e recusa o login\n(`specs/008-papeis-e-permissoes.md`, \"Suspensão\").\n"
    }
  }
}
```

</details>

## users_unsuspend

**Reativar usuário.** Encerra a suspensão vigente de um usuário.

- Operação: `reactivateUser` (`POST /api/v1/users/{id}/reactivate`)
- Permissão: `users.suspend`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## users_set_role

**Mudar o papel de um usuário.** Muda o papel de um usuário para student, instructor ou manager. Promover a admin não existe por aqui: só pelo painel.

- Operação: `setUserRole` (`PATCH /api/v1/users/{id}/role`)
- Permissão: `staff.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: true`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `role` | UserRole | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "role": {
      "$ref": "#/$defs/UserRole"
    }
  },
  "required": [
    "id",
    "role"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "UserRole": {
      "type": "string",
      "enum": [
        "student",
        "instructor",
        "manager",
        "admin"
      ],
      "description": "Papel do usuário (`specs/008-papeis-e-permissoes.md`)."
    }
  }
}
```

</details>

## entitlements_list

**Listar os acessos de um usuário.** Devolve a árvore de direitos de acesso de um usuário (id): compras, assinaturas e concessões manuais, com os derivados, inclusive vencidos e revogados.

- Operação: `listUserEntitlements` (`GET /api/v1/users/{id}/entitlements`)
- Permissão: `entitlement.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## entitlements_grant

**Conceder acesso.** Concede acesso manual a um curso, ebook ou pacote para o usuário (id), com motivo obrigatório e validade opcional. O usuário é avisado por e-mail.

- Operação: `grantEntitlement` (`POST /api/v1/users/{id}/entitlements`)
- Permissão: `entitlement.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `productType` | ProductType | sim |  |
| `productId` | Uuid | sim |  |
| `expiresAt` | DateTime \| null | não | Fim do acesso; `null` ou ausente é vitalício. |
| `reason` | string | sim | Motivo, obrigatório; vai para a auditoria. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "productType": {
      "$ref": "#/$defs/ProductType"
    },
    "productId": {
      "$ref": "#/$defs/Uuid"
    },
    "expiresAt": {
      "oneOf": [
        {
          "$ref": "#/$defs/DateTime"
        },
        {
          "type": "null"
        }
      ],
      "description": "Fim do acesso; `null` ou ausente é vitalício."
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 500,
      "description": "Motivo, obrigatório; vai para a auditoria."
    }
  },
  "required": [
    "id",
    "productType",
    "productId",
    "reason"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "ProductType": {
      "type": "string",
      "enum": [
        "course",
        "bundle",
        "ebook"
      ],
      "description": "Tipo de produto do catálogo (`specs/009-catalogo-e-conteudo.md`)."
    },
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    }
  }
}
```

</details>

## entitlements_revoke

**Revogar acesso concedido.** Revoga uma concessão manual de acesso (id do direito), com motivo obrigatório. Só vale para concessões manuais.

- Operação: `revokeEntitlement` (`POST /api/v1/entitlements/{id}/revoke`)
- Permissão: `entitlement.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: true`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `reason` | string | sim | Motivo, para a auditoria. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 500,
      "description": "Motivo, para a auditoria."
    }
  },
  "required": [
    "id",
    "reason"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## courses_list

**Listar cursos.** Lista os cursos, com busca por título (q), filtros por situação, modo de acesso e dono, e paginação por cursor (limit de 1 a 100).

- Operação: `listCourses` (`GET /api/v1/courses`)
- Permissão: `course.edit`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `q` | string | não |  |
| `status` | "draft" \| "published" \| "archived" | não |  |
| `accessMode` | AccessMode | não |  |
| `ownerId` | Uuid | não |  |
| `awaitingReview` | boolean | não |  |
| `sort` | "title" \| "-createdAt" \| "-updatedAt" | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "q": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "status": {
      "type": "string",
      "enum": [
        "draft",
        "published",
        "archived"
      ]
    },
    "accessMode": {
      "$ref": "#/$defs/AccessMode"
    },
    "ownerId": {
      "$ref": "#/$defs/Uuid"
    },
    "awaitingReview": {
      "type": "boolean"
    },
    "sort": {
      "type": "string",
      "enum": [
        "title",
        "-createdAt",
        "-updatedAt"
      ],
      "default": "-updatedAt"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## courses_get

**Ver curso.** Devolve um curso com os módulos, as aulas de cada módulo e a versão atual.

- Operação: `getCourse` (`GET /api/v1/courses/{id}`)
- Permissão: `course.edit`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## courses_create

**Criar curso.** Cria um curso em rascunho. Só o título é obrigatório. A capa é o id de uma imagem já enviada pelo painel (coverImageId). Definir preço exige o papel admin.

- Operação: `createCourse` (`POST /api/v1/courses`)
- Permissão: `course.create`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `slug` | Slug | não |  |
| `title` | string | sim |  |
| `summary` | string \| null | não |  |
| `description` | string \| null | não | Markdown, exibido sanitizado. |
| `coverImageId` | Uuid \| null | não | Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove. |
| `level` | CourseLevel \| null | não |  |
| `accessMode` | AccessMode | não |  |
| `priceCents` | integer \| null | não | Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório (≥ 0) quando o modo é `paid`; `null` nos demais.  |
| `accessDays` | integer \| null | não | Dias de acesso a partir da compra; `null` é vitalício. |
| `ownerId` | Uuid \| null | não | Só `manager` e `admin`. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "slug": {
      "$ref": "#/$defs/Slug"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "summary": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 300
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000,
      "description": "Markdown, exibido sanitizado."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove."
    },
    "level": {
      "oneOf": [
        {
          "$ref": "#/$defs/CourseLevel"
        },
        {
          "type": "null"
        }
      ]
    },
    "accessMode": {
      "$ref": "#/$defs/AccessMode"
    },
    "priceCents": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 0,
      "maximum": 1000000000,
      "description": "Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório\n(≥ 0) quando o modo é `paid`; `null` nos demais.\n"
    },
    "accessDays": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 36500,
      "description": "Dias de acesso a partir da compra; `null` é vitalício."
    },
    "ownerId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Só `manager` e `admin`."
    }
  },
  "required": [
    "title"
  ],
  "additionalProperties": false,
  "$defs": {
    "Slug": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160,
      "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$",
      "description": "Identificador legível na URL: minúsculas, dígitos e hífens.",
      "examples": [
        "introducao-ao-python"
      ]
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "CourseLevel": {
      "type": "string",
      "enum": [
        "beginner",
        "intermediate",
        "advanced"
      ],
      "description": "Nível do curso."
    },
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    }
  }
}
```

</details>

## courses_update

**Editar curso.** Altera os dados de um curso; envie só os campos que mudam. Envie em version a versão lida por último; se o item mudou nesse meio-tempo, o erro é version_conflict. Mudar o preço exige o papel admin (use products_set_price).

- Operação: `updateCourse` (`PATCH /api/v1/courses/{id}`)
- Permissão: `course.edit`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `slug` | Slug | não |  |
| `title` | string | não |  |
| `summary` | string \| null | não |  |
| `description` | string \| null | não | Markdown, exibido sanitizado. |
| `coverImageId` | Uuid \| null | não | Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove. |
| `level` | CourseLevel \| null | não |  |
| `accessMode` | AccessMode | não |  |
| `priceCents` | integer \| null | não | Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório (≥ 0) quando o modo é `paid`; `null` nos demais.  |
| `accessDays` | integer \| null | não | Dias de acesso a partir da compra; `null` é vitalício. |
| `certificateEnabled` | boolean | não |  |
| `certificateHours` | integer \| null | não |  |
| `version` | CatalogVersionInput | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "slug": {
      "$ref": "#/$defs/Slug"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "summary": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 300
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000,
      "description": "Markdown, exibido sanitizado."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove."
    },
    "level": {
      "oneOf": [
        {
          "$ref": "#/$defs/CourseLevel"
        },
        {
          "type": "null"
        }
      ]
    },
    "accessMode": {
      "$ref": "#/$defs/AccessMode"
    },
    "priceCents": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 0,
      "maximum": 1000000000,
      "description": "Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório\n(≥ 0) quando o modo é `paid`; `null` nos demais.\n"
    },
    "accessDays": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 36500,
      "description": "Dias de acesso a partir da compra; `null` é vitalício."
    },
    "certificateEnabled": {
      "type": "boolean"
    },
    "certificateHours": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 10000
    },
    "version": {
      "$ref": "#/$defs/CatalogVersionInput"
    }
  },
  "required": [
    "id",
    "version"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Slug": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160,
      "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$",
      "description": "Identificador legível na URL: minúsculas, dígitos e hífens.",
      "examples": [
        "introducao-ao-python"
      ]
    },
    "CourseLevel": {
      "type": "string",
      "enum": [
        "beginner",
        "intermediate",
        "advanced"
      ],
      "description": "Nível do curso."
    },
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    },
    "CatalogVersionInput": {
      "type": "integer",
      "minimum": 1,
      "description": "O `version` da última resposta do item. Diferente do gravado: `409` `version_conflict`,\nsem gravar; o site relê o item e a pessoa refaz a edição.\n"
    }
  }
}
```

</details>

## courses_publish

**Publicar curso.** Publica um curso. Exige ao menos um módulo com uma aula publicada e, em curso pago, o preço definido.

- Operação: `publishCourse` (`POST /api/v1/courses/{id}/publish`)
- Permissão: `course.publish`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## courses_unpublish

**Despublicar curso.** Volta um curso a rascunho: ele some da vitrine e da estante até ser publicado de novo. Não revoga acessos.

- Operação: `unpublishCourse` (`POST /api/v1/courses/{id}/unpublish`)
- Permissão: `course.publish`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## modules_create

**Criar módulo.** Cria um módulo no fim do curso (id é o do curso).

- Operação: `createModule` (`POST /api/v1/courses/{id}/modules`)
- Permissão: `course.edit`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `title` | string | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    }
  },
  "required": [
    "id",
    "title"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## modules_update

**Editar módulo.** Muda o título de um módulo (id é o do módulo). Envie em version a versão lida por último; se o item mudou nesse meio-tempo, o erro é version_conflict.

- Operação: `updateModule` (`PATCH /api/v1/modules/{id}`)
- Permissão: `course.edit`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `title` | string | sim |  |
| `version` | CatalogVersionInput | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "version": {
      "$ref": "#/$defs/CatalogVersionInput"
    }
  },
  "required": [
    "id",
    "title",
    "version"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "CatalogVersionInput": {
      "type": "integer",
      "minimum": 1,
      "description": "O `version` da última resposta do item. Diferente do gravado: `409` `version_conflict`,\nsem gravar; o site relê o item e a pessoa refaz a edição.\n"
    }
  }
}
```

</details>

## lessons_get

**Ver aula.** Devolve uma aula: título, descrição, vídeo, duração, situação e versão.

- Operação: `getLesson` (`GET /api/v1/lessons/{id}`)
- Permissão: `course.edit`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## lessons_create

**Criar aula.** Cria uma aula em rascunho no fim do módulo (id é o do módulo). O vídeo é o link de um dos provedores aceitos.

- Operação: `createLesson` (`POST /api/v1/modules/{id}/lessons`)
- Permissão: `course.edit`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `title` | string | sim |  |
| `description` | string \| null | não | Markdown, exibido sanitizado. |
| `videoUrl` | string \| null | não | Vídeo principal. Regras de URL de conteúdo (`specs/009-catalogo-e-conteudo.md`): `https` (`http` só em `*.localhost`), sem credenciais, sem espaços, até 2.000 caracteres; fora delas, `422` `content_url_invalid` com o campo e o motivo. A URL nunca é buscada pelo servidor.  |
| `durationSeconds` | integer \| null | não | Informada pelo autor; o sistema não mede vídeo externo. Ausente ou `null` grava `0` ("não informada"); a resposta traz sempre o inteiro.  |
| `isSample` | boolean | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000,
      "description": "Markdown, exibido sanitizado."
    },
    "videoUrl": {
      "type": [
        "string",
        "null"
      ],
      "minLength": 1,
      "description": "Vídeo principal. Regras de URL de conteúdo (`specs/009-catalogo-e-conteudo.md`): `https` (`http`\nsó em\n`*.localhost`), sem credenciais, sem espaços, até 2.000 caracteres; fora delas, `422`\n`content_url_invalid` com o campo e o motivo. A URL nunca é buscada pelo servidor.\n"
    },
    "durationSeconds": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 0,
      "maximum": 86400,
      "description": "Informada pelo autor; o sistema não mede vídeo externo. Ausente ou `null` grava `0`\n(\"não informada\"); a resposta traz sempre o inteiro.\n"
    },
    "isSample": {
      "type": "boolean",
      "default": false
    }
  },
  "required": [
    "id",
    "title"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## lessons_update

**Editar aula.** Altera uma aula (id é o da aula), inclusive a situação (rascunho ou publicada); envie só os campos que mudam. Envie em version a versão lida por último; se o item mudou nesse meio-tempo, o erro é version_conflict.

- Operação: `updateLesson` (`PATCH /api/v1/lessons/{id}`)
- Permissão: `course.edit`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `title` | string | não |  |
| `description` | string \| null | não | Markdown, exibido sanitizado. |
| `videoUrl` | string \| null | não | Vídeo principal. Regras de URL de conteúdo (`specs/009-catalogo-e-conteudo.md`): `https` (`http` só em `*.localhost`), sem credenciais, sem espaços, até 2.000 caracteres; fora delas, `422` `content_url_invalid` com o campo e o motivo. A URL nunca é buscada pelo servidor.  |
| `durationSeconds` | integer \| null | não | `null` grava `0` ("não informada"); a resposta traz sempre o inteiro. |
| `isSample` | boolean | não |  |
| `status` | PublicationStatus | não |  |
| `version` | CatalogVersionInput | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000,
      "description": "Markdown, exibido sanitizado."
    },
    "videoUrl": {
      "type": [
        "string",
        "null"
      ],
      "minLength": 1,
      "description": "Vídeo principal. Regras de URL de conteúdo (`specs/009-catalogo-e-conteudo.md`): `https` (`http`\nsó em\n`*.localhost`), sem credenciais, sem espaços, até 2.000 caracteres; fora delas, `422`\n`content_url_invalid` com o campo e o motivo. A URL nunca é buscada pelo servidor.\n"
    },
    "durationSeconds": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 0,
      "maximum": 86400,
      "description": "`null` grava `0` (\"não informada\"); a resposta traz sempre o inteiro."
    },
    "isSample": {
      "type": "boolean"
    },
    "status": {
      "$ref": "#/$defs/PublicationStatus"
    },
    "version": {
      "$ref": "#/$defs/CatalogVersionInput"
    }
  },
  "required": [
    "id",
    "version"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "PublicationStatus": {
      "type": "string",
      "enum": [
        "draft",
        "published"
      ],
      "description": "Estado de publicação de produto e de aula; só `published` aparece no classroom."
    },
    "CatalogVersionInput": {
      "type": "integer",
      "minimum": 1,
      "description": "O `version` da última resposta do item. Diferente do gravado: `409` `version_conflict`,\nsem gravar; o site relê o item e a pessoa refaz a edição.\n"
    }
  }
}
```

</details>

## lessons_reorder

**Reordenar aulas.** Define a ordem das aulas de um módulo (id é o do módulo): lessonIds traz todas as aulas do módulo, na ordem nova.

- Operação: `reorderLessons` (`PUT /api/v1/modules/{id}/lessons/order`)
- Permissão: `course.edit`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `lessonIds` | Uuid[] | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "lessonIds": {
      "type": "array",
      "maxItems": 500,
      "uniqueItems": true,
      "items": {
        "$ref": "#/$defs/Uuid"
      }
    }
  },
  "required": [
    "id",
    "lessonIds"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## ebooks_list

**Listar ebooks.** Lista os ebooks, com busca por título (q), filtros por situação e modo de acesso e paginação por cursor (limit de 1 a 100).

- Operação: `listEbooks` (`GET /api/v1/ebooks`)
- Permissão: `ebook.link`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `q` | string | não |  |
| `status` | "draft" \| "published" \| "archived" | não |  |
| `accessMode` | AccessMode | não |  |
| `sort` | "title" \| "-createdAt" \| "-updatedAt" | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "q": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "status": {
      "type": "string",
      "enum": [
        "draft",
        "published",
        "archived"
      ]
    },
    "accessMode": {
      "$ref": "#/$defs/AccessMode"
    },
    "sort": {
      "type": "string",
      "enum": [
        "title",
        "-createdAt",
        "-updatedAt"
      ],
      "default": "-updatedAt"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## ebooks_get

**Ver ebook.** Devolve um ebook com os dados completos e a versão atual.

- Operação: `getEbook` (`GET /api/v1/ebooks/{id}`)
- Permissão: `ebook.link`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## ebooks_create

**Criar ebook.** Cria um ebook em rascunho. Só o título é obrigatório. A capa é o id de uma imagem já enviada pelo painel (coverImageId). Definir preço exige o papel admin.

- Operação: `createEbook` (`POST /api/v1/ebooks`)
- Permissão: `ebook_bundle.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `slug` | Slug | não |  |
| `title` | string | sim |  |
| `summary` | string \| null | não |  |
| `description` | string \| null | não | Markdown, exibido sanitizado. |
| `coverImageId` | Uuid \| null | não | Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove. |
| `authorName` | string \| null | não |  |
| `fileUrl` | string \| null | não | Arquivo do ebook. Regras de URL de conteúdo (`specs/009-catalogo-e-conteudo.md`): `https` (`http` só em `*.localhost`), sem credenciais, sem espaços, até 2.000 caracteres; fora delas, `422` `content_url_invalid` com o campo e o motivo. A URL nunca é buscada pelo servidor.  |
| `pages` | integer \| null | não |  |
| `accessMode` | AccessMode | não |  |
| `priceCents` | integer \| null | não | Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório (≥ 0) quando o modo é `paid`; `null` nos demais.  |
| `accessDays` | integer \| null | não | Dias de acesso a partir da compra; `null` é vitalício. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "slug": {
      "$ref": "#/$defs/Slug"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "summary": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 300
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000,
      "description": "Markdown, exibido sanitizado."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove."
    },
    "authorName": {
      "type": [
        "string",
        "null"
      ],
      "minLength": 1,
      "maxLength": 160
    },
    "fileUrl": {
      "type": [
        "string",
        "null"
      ],
      "minLength": 1,
      "description": "Arquivo do ebook. Regras de URL de conteúdo (`specs/009-catalogo-e-conteudo.md`): `https`\n(`http` só em\n`*.localhost`), sem credenciais, sem espaços, até 2.000 caracteres; fora delas, `422`\n`content_url_invalid` com o campo e o motivo. A URL nunca é buscada pelo servidor.\n"
    },
    "pages": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 100000
    },
    "accessMode": {
      "$ref": "#/$defs/AccessMode"
    },
    "priceCents": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 0,
      "maximum": 1000000000,
      "description": "Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório\n(≥ 0) quando o modo é `paid`; `null` nos demais.\n"
    },
    "accessDays": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 36500,
      "description": "Dias de acesso a partir da compra; `null` é vitalício."
    }
  },
  "required": [
    "title"
  ],
  "additionalProperties": false,
  "$defs": {
    "Slug": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160,
      "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$",
      "description": "Identificador legível na URL: minúsculas, dígitos e hífens.",
      "examples": [
        "introducao-ao-python"
      ]
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    }
  }
}
```

</details>

## ebooks_update

**Editar ebook.** Altera os dados de um ebook; envie só os campos que mudam. Envie em version a versão lida por último; se o item mudou nesse meio-tempo, o erro é version_conflict. Mudar o preço exige o papel admin (use products_set_price).

- Operação: `updateEbook` (`PATCH /api/v1/ebooks/{id}`)
- Permissão: `ebook_bundle.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `slug` | Slug | não |  |
| `title` | string | não |  |
| `summary` | string \| null | não |  |
| `description` | string \| null | não | Markdown, exibido sanitizado. |
| `coverImageId` | Uuid \| null | não | Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove. |
| `authorName` | string \| null | não |  |
| `fileUrl` | string \| null | não | Arquivo do ebook. Regras de URL de conteúdo (`specs/009-catalogo-e-conteudo.md`): `https` (`http` só em `*.localhost`), sem credenciais, sem espaços, até 2.000 caracteres; fora delas, `422` `content_url_invalid` com o campo e o motivo. A URL nunca é buscada pelo servidor.  |
| `pages` | integer \| null | não |  |
| `accessMode` | AccessMode | não |  |
| `priceCents` | integer \| null | não | Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório (≥ 0) quando o modo é `paid`; `null` nos demais.  |
| `accessDays` | integer \| null | não | Dias de acesso a partir da compra; `null` é vitalício. |
| `version` | CatalogVersionInput | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "slug": {
      "$ref": "#/$defs/Slug"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "summary": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 300
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000,
      "description": "Markdown, exibido sanitizado."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove."
    },
    "authorName": {
      "type": [
        "string",
        "null"
      ],
      "minLength": 1,
      "maxLength": 160
    },
    "fileUrl": {
      "type": [
        "string",
        "null"
      ],
      "minLength": 1,
      "description": "Arquivo do ebook. Regras de URL de conteúdo (`specs/009-catalogo-e-conteudo.md`): `https`\n(`http` só em\n`*.localhost`), sem credenciais, sem espaços, até 2.000 caracteres; fora delas, `422`\n`content_url_invalid` com o campo e o motivo. A URL nunca é buscada pelo servidor.\n"
    },
    "pages": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 100000
    },
    "accessMode": {
      "$ref": "#/$defs/AccessMode"
    },
    "priceCents": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 0,
      "maximum": 1000000000,
      "description": "Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório\n(≥ 0) quando o modo é `paid`; `null` nos demais.\n"
    },
    "accessDays": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 36500,
      "description": "Dias de acesso a partir da compra; `null` é vitalício."
    },
    "version": {
      "$ref": "#/$defs/CatalogVersionInput"
    }
  },
  "required": [
    "id",
    "version"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Slug": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160,
      "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$",
      "description": "Identificador legível na URL: minúsculas, dígitos e hífens.",
      "examples": [
        "introducao-ao-python"
      ]
    },
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    },
    "CatalogVersionInput": {
      "type": "integer",
      "minimum": 1,
      "description": "O `version` da última resposta do item. Diferente do gravado: `409` `version_conflict`,\nsem gravar; o site relê o item e a pessoa refaz a edição.\n"
    }
  }
}
```

</details>

## bundles_list

**Listar pacotes.** Lista os pacotes, com busca por título (q), filtros por situação e modo de acesso e paginação por cursor (limit de 1 a 100).

- Operação: `listBundles` (`GET /api/v1/bundles`)
- Permissão: `ebook_bundle.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `q` | string | não |  |
| `status` | "draft" \| "published" \| "archived" | não |  |
| `accessMode` | AccessMode | não |  |
| `sort` | "title" \| "-createdAt" \| "-updatedAt" | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "q": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "status": {
      "type": "string",
      "enum": [
        "draft",
        "published",
        "archived"
      ]
    },
    "accessMode": {
      "$ref": "#/$defs/AccessMode"
    },
    "sort": {
      "type": "string",
      "enum": [
        "title",
        "-createdAt",
        "-updatedAt"
      ],
      "default": "-updatedAt"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## bundles_get

**Ver pacote.** Devolve um pacote com os itens (cursos e ebooks) e a versão atual.

- Operação: `getBundle` (`GET /api/v1/bundles/{id}`)
- Permissão: `ebook_bundle.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## bundles_create

**Criar pacote.** Cria um pacote em rascunho. Só o título é obrigatório. A capa é o id de uma imagem já enviada pelo painel (coverImageId). Definir preço exige o papel admin.

- Operação: `createBundle` (`POST /api/v1/bundles`)
- Permissão: `ebook_bundle.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `slug` | Slug | não |  |
| `title` | string | sim |  |
| `summary` | string \| null | não |  |
| `description` | string \| null | não | Markdown, exibido sanitizado. |
| `coverImageId` | Uuid \| null | não | Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove. |
| `accessMode` | AccessMode | não |  |
| `priceCents` | integer \| null | não | Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório (≥ 0) quando o modo é `paid`; `null` nos demais.  |
| `accessDays` | integer \| null | não | Dias de acesso a partir da compra; `null` é vitalício. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "slug": {
      "$ref": "#/$defs/Slug"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "summary": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 300
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000,
      "description": "Markdown, exibido sanitizado."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove."
    },
    "accessMode": {
      "$ref": "#/$defs/AccessMode"
    },
    "priceCents": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 0,
      "maximum": 1000000000,
      "description": "Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório\n(≥ 0) quando o modo é `paid`; `null` nos demais.\n"
    },
    "accessDays": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 36500,
      "description": "Dias de acesso a partir da compra; `null` é vitalício."
    }
  },
  "required": [
    "title"
  ],
  "additionalProperties": false,
  "$defs": {
    "Slug": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160,
      "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$",
      "description": "Identificador legível na URL: minúsculas, dígitos e hífens.",
      "examples": [
        "introducao-ao-python"
      ]
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    }
  }
}
```

</details>

## bundles_update

**Editar pacote.** Altera os dados de um pacote; envie só os campos que mudam. Envie em version a versão lida por último; se o item mudou nesse meio-tempo, o erro é version_conflict. Mudar o preço exige o papel admin (use products_set_price).

- Operação: `updateBundle` (`PATCH /api/v1/bundles/{id}`)
- Permissão: `ebook_bundle.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `slug` | Slug | não |  |
| `title` | string | não |  |
| `summary` | string \| null | não |  |
| `description` | string \| null | não | Markdown, exibido sanitizado. |
| `coverImageId` | Uuid \| null | não | Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove. |
| `accessMode` | AccessMode | não |  |
| `priceCents` | integer \| null | não | Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório (≥ 0) quando o modo é `paid`; `null` nos demais.  |
| `accessDays` | integer \| null | não | Dias de acesso a partir da compra; `null` é vitalício. |
| `version` | CatalogVersionInput | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "slug": {
      "$ref": "#/$defs/Slug"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "summary": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 300
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000,
      "description": "Markdown, exibido sanitizado."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem `product_cover` enviada antes por `POST /api/v1/images`; `null` remove."
    },
    "accessMode": {
      "$ref": "#/$defs/AccessMode"
    },
    "priceCents": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 0,
      "maximum": 1000000000,
      "description": "Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório\n(≥ 0) quando o modo é `paid`; `null` nos demais.\n"
    },
    "accessDays": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 36500,
      "description": "Dias de acesso a partir da compra; `null` é vitalício."
    },
    "version": {
      "$ref": "#/$defs/CatalogVersionInput"
    }
  },
  "required": [
    "id",
    "version"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Slug": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160,
      "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$",
      "description": "Identificador legível na URL: minúsculas, dígitos e hífens.",
      "examples": [
        "introducao-ao-python"
      ]
    },
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    },
    "CatalogVersionInput": {
      "type": "integer",
      "minimum": 1,
      "description": "O `version` da última resposta do item. Diferente do gravado: `409` `version_conflict`,\nsem gravar; o site relê o item e a pessoa refaz a edição.\n"
    }
  }
}
```

</details>

## products_set_price

**Definir o preço de um produto.** Define o preço, em centavos, de um curso, ebook ou pacote (type e id). Envie em version a versão lida por último; se o item mudou nesse meio-tempo, o erro é version_conflict. Só o papel admin.

- Operação: `updateCourse` (`PATCH /api/v1/courses/{id}`)
- Operação: `updateEbook` (`PATCH /api/v1/ebooks/{id}`)
- Operação: `updateBundle` (`PATCH /api/v1/bundles/{id}`)
- Permissão: `course.edit`, `ebook_bundle.manage`, `product.set_price`
- Papel: `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `type` | "course" \| "ebook" \| "bundle" | sim | Tipo do produto: course (curso), ebook ou bundle (pacote). |
| `id` | Uuid | sim |  |
| `priceCents` | integer \| null | sim | Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório (≥ 0) quando o modo é `paid`; `null` nos demais.  |
| `version` | CatalogVersionInput | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "type": {
      "type": "string",
      "enum": [
        "course",
        "ebook",
        "bundle"
      ],
      "description": "Tipo do produto: course (curso), ebook ou bundle (pacote)."
    },
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "priceCents": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 0,
      "maximum": 1000000000,
      "description": "Preço em centavos; exige `product.set_price` (só `admin`; outro papel: `403`). Obrigatório\n(≥ 0) quando o modo é `paid`; `null` nos demais.\n"
    },
    "version": {
      "$ref": "#/$defs/CatalogVersionInput"
    }
  },
  "required": [
    "type",
    "id",
    "version",
    "priceCents"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Slug": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160,
      "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$",
      "description": "Identificador legível na URL: minúsculas, dígitos e hífens.",
      "examples": [
        "introducao-ao-python"
      ]
    },
    "CourseLevel": {
      "type": "string",
      "enum": [
        "beginner",
        "intermediate",
        "advanced"
      ],
      "description": "Nível do curso."
    },
    "AccessMode": {
      "type": "string",
      "enum": [
        "open",
        "paid",
        "private"
      ],
      "description": "Modo de acesso do produto (`specs/009-catalogo-e-conteudo.md`, \"Modos de acesso\"): `open` para\nqualquer usuário logado, `paid` para quem tem direito ativo, `private` só por concessão, pacote\nou\nplano, e nunca na vitrine.\n"
    },
    "CatalogVersionInput": {
      "type": "integer",
      "minimum": 1,
      "description": "O `version` da última resposta do item. Diferente do gravado: `409` `version_conflict`,\nsem gravar; o site relê o item e a pessoa refaz a edição.\n"
    }
  }
}
```

</details>

## products_delete

**Excluir um produto.** Exclui um curso, ebook ou pacote (type e id). Produto com pedido, acesso concedido ou progresso não é excluído: o erro é product_has_links.

- Operação: `deleteCourse` (`DELETE /api/v1/courses/{id}`)
- Operação: `deleteEbook` (`DELETE /api/v1/ebooks/{id}`)
- Operação: `deleteBundle` (`DELETE /api/v1/bundles/{id}`)
- Permissão: `course.delete`, `ebook_bundle.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: true`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `type` | "course" \| "ebook" \| "bundle" | sim | Tipo do produto: course (curso), ebook ou bundle (pacote). |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "type": {
      "type": "string",
      "enum": [
        "course",
        "ebook",
        "bundle"
      ],
      "description": "Tipo do produto: course (curso), ebook ou bundle (pacote)."
    },
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "type",
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## orders_list

**Listar pedidos.** Lista os pedidos, com os totais do filtro: período (from, to), situação, produto, cupom, busca por número, nome ou e-mail (q) e paginação por cursor (limit de 1 a 100).

- Operação: `listOrders` (`GET /api/v1/orders`)
- Permissão: `sales.view`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `from` | DateTime | não |  |
| `to` | DateTime | não |  |
| `status` | OrderStatus | não |  |
| `productType` | ProductType | não |  |
| `productId` | Uuid | não |  |
| `couponId` | Uuid | não |  |
| `q` | string | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "from": {
      "$ref": "#/$defs/DateTime"
    },
    "to": {
      "$ref": "#/$defs/DateTime"
    },
    "status": {
      "$ref": "#/$defs/OrderStatus"
    },
    "productType": {
      "$ref": "#/$defs/ProductType"
    },
    "productId": {
      "$ref": "#/$defs/Uuid"
    },
    "couponId": {
      "$ref": "#/$defs/Uuid"
    },
    "q": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    },
    "OrderStatus": {
      "type": "string",
      "enum": [
        "draft",
        "pending",
        "paid",
        "partially_refunded",
        "refunded",
        "canceled",
        "expired",
        "chargeback"
      ],
      "description": "Estado do pedido (`specs/011-vendas-e-checkout.md`, \"Pedido e seus estados\"). `draft` é\nresto de tentativa que não chegou ao provedor: aparece na consulta do admin, não na do\naluno.\n"
    },
    "ProductType": {
      "type": "string",
      "enum": [
        "course",
        "bundle",
        "ebook"
      ],
      "description": "Tipo de produto do catálogo (`specs/009-catalogo-e-conteudo.md`)."
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## orders_get

**Ver pedido.** Devolve um pedido com os itens e os preços congelados, o comprador, as cobranças e os reembolsos.

- Operação: `getOrder` (`GET /api/v1/orders/{id}`)
- Permissão: `sales.view`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## subscriptions_list

**Listar assinaturas.** Lista as assinaturas, com filtros por período (from, to), situação, plano e usuário, busca (q) e paginação por cursor (limit de 1 a 100).

- Operação: `listSubscriptions` (`GET /api/v1/subscriptions`)
- Permissão: `sales.view`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `from` | DateTime | não |  |
| `to` | DateTime | não |  |
| `status` | SubscriptionStatus | não |  |
| `planId` | Uuid | não |  |
| `userId` | Uuid | não |  |
| `q` | string | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "from": {
      "$ref": "#/$defs/DateTime"
    },
    "to": {
      "$ref": "#/$defs/DateTime"
    },
    "status": {
      "$ref": "#/$defs/SubscriptionStatus"
    },
    "planId": {
      "$ref": "#/$defs/Uuid"
    },
    "userId": {
      "$ref": "#/$defs/Uuid"
    },
    "q": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    },
    "SubscriptionStatus": {
      "type": "string",
      "enum": [
        "pending",
        "active",
        "past_due",
        "suspended",
        "canceling",
        "ended",
        "expired"
      ],
      "description": "Estado da assinatura (`specs/012-assinaturas.md`, \"Ciclo de vida\"). `pending` aguarda a\nprimeira cobrança; `active` está em dia; `past_due` está em carência, com acesso;\n`suspended` perdeu o acesso; `canceling` foi cancelada e mantém o acesso até\n`currentPeriodEnd`; `ended` encerrou; `expired` nunca foi paga, inclusive a `pending`\ncancelada pelo aluno.\n"
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## orders_refund

**Reembolsar pedido.** Pede o reembolso de um pedido pago (id), com motivo obrigatório. Sem items, reembolsa o saldo de todos os itens; com items, só os itens e valores enviados. O acesso do item reembolsado é revogado. Envie idempotencyKey para repetir a chamada sem reembolsar duas vezes. Só o papel admin.

- Operação: `requestOrderRefund` (`POST /api/v1/orders/{id}/refunds`)
- Permissão: `order.refund`
- Papel: `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: true`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `idempotencyKey` | string | não |  |
| `reason` | string | sim | Motivo informado pelo admin. |
| `items` | RefundItemInput[] \| null | não | Itens e valores do pedido; ausente ou `null` reembolsa o pedido inteiro, pelo saldo não reembolsado de cada item.  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "idempotencyKey": {
      "type": "string",
      "minLength": 8,
      "maxLength": 128
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 500,
      "description": "Motivo informado pelo admin."
    },
    "items": {
      "oneOf": [
        {
          "type": "array",
          "minItems": 1,
          "maxItems": 50,
          "items": {
            "$ref": "#/$defs/RefundItemInput"
          }
        },
        {
          "type": "null"
        }
      ],
      "description": "Itens e valores do pedido; ausente ou `null` reembolsa o pedido inteiro, pelo\nsaldo não reembolsado de cada item.\n"
    }
  },
  "required": [
    "id",
    "reason"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "RefundItemInput": {
      "type": "object",
      "description": "Item e valor a reembolsar (`specs/011-vendas-e-checkout.md`, \"Reembolso\").",
      "required": [
        "orderItemId",
        "amountCents"
      ],
      "properties": {
        "orderItemId": {
          "$ref": "#/$defs/Uuid"
        },
        "amountCents": {
          "type": "integer",
          "minimum": 1,
          "description": "Em centavos; no máximo o pago e ainda não reembolsado do item."
        }
      },
      "additionalProperties": false
    }
  }
}
```

</details>

## plans_list

**Listar planos.** Lista os planos de assinatura, com busca (q), filtros por ativo, intervalo e grupo e paginação por cursor (limit de 1 a 100). Só o papel admin.

- Operação: `listPlans` (`GET /api/v1/plans`)
- Permissão: `plan.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `q` | string | não |  |
| `active` | boolean | não |  |
| `interval` | PlanInterval | não |  |
| `groupKey` | string | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "q": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "active": {
      "type": "boolean"
    },
    "interval": {
      "$ref": "#/$defs/PlanInterval"
    },
    "groupKey": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "PlanInterval": {
      "type": "string",
      "enum": [
        "month",
        "year"
      ],
      "description": "Periodicidade da cobrança do plano (`specs/012-assinaturas.md`, \"Planos\")."
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## plans_create

**Criar plano.** Cria um plano de assinatura: grupo, título, intervalo e preço em centavos; os produtos incluídos vão em items, ou includesAll para tudo. Só o papel admin.

- Operação: `createPlan` (`POST /api/v1/plans`)
- Permissão: `plan.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `slug` | Slug | não | Identificador público; gerado de `groupKey` e `interval` quando ausente e imutável depois da criação.  |
| `groupKey` | Slug | sim | Chave que agrupa as periodicidades na vitrine: a mesma nos planos mensal e anual do mesmo conteúdo. Imutável.  |
| `title` | string | sim |  |
| `description` | string \| null | não |  |
| `interval` | PlanInterval | sim |  |
| `priceCents` | integer | sim | Preço por período. |
| `includesAll` | boolean | não |  |
| `includesPrivate` | boolean | não |  |
| `active` | boolean | não |  |
| `position` | integer | não |  |
| `items` | PlanItemInput[] | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "slug": {
      "$ref": "#/$defs/Slug",
      "description": "Identificador público; gerado de `groupKey` e `interval` quando ausente e imutável\ndepois da criação.\n"
    },
    "groupKey": {
      "$ref": "#/$defs/Slug",
      "description": "Chave que agrupa as periodicidades na vitrine: a mesma nos planos mensal e anual do\nmesmo conteúdo. Imutável.\n"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000
    },
    "interval": {
      "$ref": "#/$defs/PlanInterval"
    },
    "priceCents": {
      "type": "integer",
      "minimum": 1,
      "description": "Preço por período."
    },
    "includesAll": {
      "type": "boolean",
      "default": false
    },
    "includesPrivate": {
      "type": "boolean",
      "default": false
    },
    "active": {
      "type": "boolean",
      "default": true
    },
    "position": {
      "type": "integer",
      "minimum": 0,
      "default": 0
    },
    "items": {
      "type": "array",
      "maxItems": 500,
      "default": [],
      "items": {
        "$ref": "#/$defs/PlanItemInput"
      }
    }
  },
  "required": [
    "groupKey",
    "title",
    "interval",
    "priceCents"
  ],
  "additionalProperties": false,
  "$defs": {
    "Slug": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160,
      "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$",
      "description": "Identificador legível na URL: minúsculas, dígitos e hífens.",
      "examples": [
        "introducao-ao-python"
      ]
    },
    "PlanInterval": {
      "type": "string",
      "enum": [
        "month",
        "year"
      ],
      "description": "Periodicidade da cobrança do plano (`specs/012-assinaturas.md`, \"Planos\")."
    },
    "PlanItemInput": {
      "type": "object",
      "description": "Produto liberado por um plano.",
      "required": [
        "productType",
        "productId"
      ],
      "properties": {
        "productType": {
          "$ref": "#/$defs/ProductType"
        },
        "productId": {
          "$ref": "#/$defs/Uuid"
        }
      },
      "additionalProperties": false
    },
    "ProductType": {
      "type": "string",
      "enum": [
        "course",
        "bundle",
        "ebook"
      ],
      "description": "Tipo de produto do catálogo (`specs/009-catalogo-e-conteudo.md`)."
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## plans_update

**Editar plano.** Altera um plano; envie só os campos que mudam. active false desativa o plano para novas assinaturas, sem encerrar as vigentes. Só o papel admin.

- Operação: `updatePlan` (`PATCH /api/v1/plans/{id}`)
- Permissão: `plan.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `title` | string | não |  |
| `description` | string \| null | não |  |
| `priceCents` | integer | não |  |
| `includesAll` | boolean | não |  |
| `includesPrivate` | boolean | não |  |
| `active` | boolean | não |  |
| `position` | integer | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 20000
    },
    "priceCents": {
      "type": "integer",
      "minimum": 1
    },
    "includesAll": {
      "type": "boolean"
    },
    "includesPrivate": {
      "type": "boolean"
    },
    "active": {
      "type": "boolean"
    },
    "position": {
      "type": "integer",
      "minimum": 0
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## coupons_list

**Listar cupons.** Lista os cupons, com busca pelo código (q), filtros por ativo e alcance e paginação por cursor (limit de 1 a 100). Só o papel admin.

- Operação: `listCoupons` (`GET /api/v1/coupons`)
- Permissão: `coupon.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `q` | string | não |  |
| `active` | boolean | não |  |
| `appliesTo` | CouponAppliesTo | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "q": {
      "type": "string",
      "minLength": 1,
      "maxLength": 40
    },
    "active": {
      "type": "boolean"
    },
    "appliesTo": {
      "$ref": "#/$defs/CouponAppliesTo"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "CouponAppliesTo": {
      "type": "string",
      "enum": [
        "orders",
        "subscriptions",
        "both"
      ],
      "description": "A que o cupom se aplica (`specs/012-assinaturas.md`, \"Cupom na assinatura\"): pedidos\navulsos (`orders`), assinaturas (`subscriptions`) ou os dois (`both`). Na assinatura, o\ncupom vale só na primeira cobrança.\n"
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## coupons_create

**Criar cupom.** Cria um cupom: código, tipo (percentual ou valor fixo), validade, limites de uso e os produtos a que se aplica. Só o papel admin.

- Operação: `createCoupon` (`POST /api/v1/coupons`)
- Permissão: `coupon.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `code` | string | sim | Comparado sem diferenciar maiúsculas. |
| `kind` | CouponKind | sim |  |
| `percentOff` | integer \| null | não | Obrigatório em `percent`; proibido em `fixed`. |
| `amountOffCents` | integer \| null | não | Obrigatório em `fixed`; proibido em `percent`. |
| `startsAt` | DateTime \| null | não | Início da validade; `null` sem prazo para começar. |
| `endsAt` | DateTime \| null | não | Fim da validade; `null` sem prazo para acabar. |
| `maxUses` | integer \| null | não | Total de usos; `null` ilimitado. |
| `maxUsesPerUser` | integer | não |  |
| `appliesTo` | CouponAppliesTo | não |  |
| `products` | CouponProductInput[] | não | Restrição de produtos; vazia vale para todos. |
| `active` | boolean | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "code": {
      "type": "string",
      "minLength": 3,
      "maxLength": 40,
      "pattern": "^[A-Za-z0-9-]+$",
      "description": "Comparado sem diferenciar maiúsculas."
    },
    "kind": {
      "$ref": "#/$defs/CouponKind"
    },
    "percentOff": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 100,
      "description": "Obrigatório em `percent`; proibido em `fixed`."
    },
    "amountOffCents": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "description": "Obrigatório em `fixed`; proibido em `percent`."
    },
    "startsAt": {
      "oneOf": [
        {
          "$ref": "#/$defs/DateTime"
        },
        {
          "type": "null"
        }
      ],
      "description": "Início da validade; `null` sem prazo para começar."
    },
    "endsAt": {
      "oneOf": [
        {
          "$ref": "#/$defs/DateTime"
        },
        {
          "type": "null"
        }
      ],
      "description": "Fim da validade; `null` sem prazo para acabar."
    },
    "maxUses": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "description": "Total de usos; `null` ilimitado."
    },
    "maxUsesPerUser": {
      "type": "integer",
      "minimum": 1,
      "default": 1
    },
    "appliesTo": {
      "$ref": "#/$defs/CouponAppliesTo"
    },
    "products": {
      "type": "array",
      "maxItems": 500,
      "default": [],
      "description": "Restrição de produtos; vazia vale para todos.",
      "items": {
        "$ref": "#/$defs/CouponProductInput"
      }
    },
    "active": {
      "type": "boolean",
      "default": true
    }
  },
  "required": [
    "code",
    "kind"
  ],
  "additionalProperties": false,
  "$defs": {
    "CouponKind": {
      "type": "string",
      "enum": [
        "percent",
        "fixed"
      ],
      "description": "`percent` desconta uma porcentagem de cada item elegível; `fixed` desconta um valor em\ncentavos rateado entre os itens elegíveis (`specs/011-vendas-e-checkout.md`, \"Cupons\").\n"
    },
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    },
    "CouponAppliesTo": {
      "type": "string",
      "enum": [
        "orders",
        "subscriptions",
        "both"
      ],
      "description": "A que o cupom se aplica (`specs/012-assinaturas.md`, \"Cupom na assinatura\"): pedidos\navulsos (`orders`), assinaturas (`subscriptions`) ou os dois (`both`). Na assinatura, o\ncupom vale só na primeira cobrança.\n"
    },
    "CouponProductInput": {
      "type": "object",
      "description": "Produto restringindo o cupom; vazio é o mesmo que todos.",
      "required": [
        "productType",
        "productId"
      ],
      "properties": {
        "productType": {
          "$ref": "#/$defs/ProductType"
        },
        "productId": {
          "$ref": "#/$defs/Uuid"
        }
      },
      "additionalProperties": false
    },
    "ProductType": {
      "type": "string",
      "enum": [
        "course",
        "bundle",
        "ebook"
      ],
      "description": "Tipo de produto do catálogo (`specs/009-catalogo-e-conteudo.md`)."
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## coupons_update

**Editar cupom.** Altera um cupom; envie só os campos que mudam. active false desativa o cupom. Só o papel admin.

- Operação: `updateCoupon` (`PATCH /api/v1/coupons/{id}`)
- Permissão: `coupon.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `code` | string | não |  |
| `kind` | CouponKind | não |  |
| `percentOff` | integer \| null | não |  |
| `amountOffCents` | integer \| null | não |  |
| `startsAt` | DateTime \| null | não |  |
| `endsAt` | DateTime \| null | não |  |
| `maxUses` | integer \| null | não |  |
| `maxUsesPerUser` | integer | não |  |
| `appliesTo` | CouponAppliesTo | não |  |
| `products` | CouponProductInput[] | não |  |
| `active` | boolean | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "code": {
      "type": "string",
      "minLength": 3,
      "maxLength": 40,
      "pattern": "^[A-Za-z0-9-]+$"
    },
    "kind": {
      "$ref": "#/$defs/CouponKind"
    },
    "percentOff": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1,
      "maximum": 100
    },
    "amountOffCents": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1
    },
    "startsAt": {
      "oneOf": [
        {
          "$ref": "#/$defs/DateTime"
        },
        {
          "type": "null"
        }
      ]
    },
    "endsAt": {
      "oneOf": [
        {
          "$ref": "#/$defs/DateTime"
        },
        {
          "type": "null"
        }
      ]
    },
    "maxUses": {
      "type": [
        "integer",
        "null"
      ],
      "minimum": 1
    },
    "maxUsesPerUser": {
      "type": "integer",
      "minimum": 1
    },
    "appliesTo": {
      "$ref": "#/$defs/CouponAppliesTo"
    },
    "products": {
      "type": "array",
      "maxItems": 500,
      "items": {
        "$ref": "#/$defs/CouponProductInput"
      }
    },
    "active": {
      "type": "boolean"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "CouponKind": {
      "type": "string",
      "enum": [
        "percent",
        "fixed"
      ],
      "description": "`percent` desconta uma porcentagem de cada item elegível; `fixed` desconta um valor em\ncentavos rateado entre os itens elegíveis (`specs/011-vendas-e-checkout.md`, \"Cupons\").\n"
    },
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    },
    "CouponAppliesTo": {
      "type": "string",
      "enum": [
        "orders",
        "subscriptions",
        "both"
      ],
      "description": "A que o cupom se aplica (`specs/012-assinaturas.md`, \"Cupom na assinatura\"): pedidos\navulsos (`orders`), assinaturas (`subscriptions`) ou os dois (`both`). Na assinatura, o\ncupom vale só na primeira cobrança.\n"
    },
    "CouponProductInput": {
      "type": "object",
      "description": "Produto restringindo o cupom; vazio é o mesmo que todos.",
      "required": [
        "productType",
        "productId"
      ],
      "properties": {
        "productType": {
          "$ref": "#/$defs/ProductType"
        },
        "productId": {
          "$ref": "#/$defs/Uuid"
        }
      },
      "additionalProperties": false
    },
    "ProductType": {
      "type": "string",
      "enum": [
        "course",
        "bundle",
        "ebook"
      ],
      "description": "Tipo de produto do catálogo (`specs/009-catalogo-e-conteudo.md`)."
    }
  }
}
```

</details>

## forum_topics_list

**Listar tópicos do fórum.** Lista os tópicos do fórum para moderação, inclusive os ocultos, com filtros por categoria e situação, busca (q) e paginação por cursor (limit de 1 a 100).

- Operação: `listForumTopicsForModeration` (`GET /api/v1/forum/topics`)
- Permissão: `forum.moderate`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `categoryId` | Uuid | não |  |
| `status` | "open" \| "closed" \| "hidden" | não |  |
| `q` | string | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "categoryId": {
      "$ref": "#/$defs/Uuid"
    },
    "status": {
      "type": "string",
      "enum": [
        "open",
        "closed",
        "hidden"
      ]
    },
    "q": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## forum_posts_list

**Listar respostas de um tópico.** Lista as respostas de um tópico (id é o do tópico), inclusive as ocultas, com paginação por cursor (limit de 1 a 100).

- Operação: `listForumPostsForModeration` (`GET /api/v1/forum/topics/{id}/posts`)
- Permissão: `forum.moderate`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## forum_topic_close

**Fechar ou reabrir tópico.** Fecha um tópico para novas respostas (closed true) ou o reabre (closed false). O motivo (reason) vai para a auditoria.

- Operação: `moderateForumTopic` (`PATCH /api/v1/forum/topics/{id}`)
- Permissão: `forum.moderate`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `closed` | boolean | sim |  |
| `reason` | string | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "closed": {
      "type": "boolean"
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    }
  },
  "required": [
    "id",
    "closed"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## forum_topic_pin

**Fixar ou desafixar tópico.** Fixa um tópico no topo da categoria (pinned true) ou o desafixa (pinned false). O motivo (reason) vai para a auditoria.

- Operação: `moderateForumTopic` (`PATCH /api/v1/forum/topics/{id}`)
- Permissão: `forum.moderate`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `pinned` | boolean | sim |  |
| `reason` | string | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "pinned": {
      "type": "boolean"
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    }
  },
  "required": [
    "id",
    "pinned"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## forum_post_hide

**Ocultar resposta do fórum.** Oculta uma resposta do fórum (targetId é o da resposta), com motivo obrigatório. As denúncias abertas sobre ela ficam resolvidas e o autor é avisado.

- Operação: `createForumModerationAction` (`POST /api/v1/moderation/actions`)
- Permissão: `forum.moderate`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `targetId` | Uuid | sim |  |
| `reason` | string | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "targetId": {
      "$ref": "#/$defs/Uuid"
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    }
  },
  "required": [
    "targetId",
    "reason"
  ],
  "additionalProperties": false,
  "$defs": {
    "ReportTargetType": {
      "type": "string",
      "enum": [
        "forum_topic",
        "forum_post"
      ]
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## forum_categories_create

**Criar categoria do fórum.** Cria uma categoria geral do fórum: nome, descrição e público (all para qualquer aluno, active para quem tem acesso ativo a algum produto).

- Operação: `createForumCategory` (`POST /api/v1/forum/categories`)
- Permissão: `forum.category.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `name` | string | sim |  |
| `description` | string \| null | não |  |
| `audience` | "all" \| "active" | sim |  |
| `position` | integer | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "name": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "description": {
      "oneOf": [
        {
          "type": "string",
          "maxLength": 2000
        },
        {
          "type": "null"
        }
      ]
    },
    "audience": {
      "type": "string",
      "enum": [
        "all",
        "active"
      ]
    },
    "position": {
      "type": "integer",
      "minimum": 0
    }
  },
  "required": [
    "name",
    "audience"
  ],
  "additionalProperties": false
}
```

</details>

## reports_list

**Listar a fila de denúncias.** Lista a fila de moderação: os conteúdos denunciados, com o número de denunciantes, filtros por tipo do alvo, situação e motivo e paginação por cursor (limit de 1 a 100).

- Operação: `listForumModerationQueue` (`GET /api/v1/moderation/queue`)
- Permissão: `report.handle`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `targetType` | ReportTargetType | não |  |
| `status` | ReportState | não |  |
| `reason` | ReportReason | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "targetType": {
      "$ref": "#/$defs/ReportTargetType"
    },
    "status": {
      "$ref": "#/$defs/ReportState"
    },
    "reason": {
      "$ref": "#/$defs/ReportReason"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "ReportTargetType": {
      "type": "string",
      "enum": [
        "forum_topic",
        "forum_post"
      ]
    },
    "ReportState": {
      "type": "string",
      "enum": [
        "open",
        "resolved",
        "dismissed"
      ]
    },
    "ReportReason": {
      "type": "string",
      "enum": [
        "spam",
        "harassment",
        "inappropriate",
        "piracy",
        "personal_data",
        "other"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## reports_resolve

**Resolver denúncia.** Aplica uma ação de moderação ao conteúdo denunciado (targetType e targetId), com motivo obrigatório: dismiss descarta as denúncias, hide oculta, unhide volta a exibir, edit troca o texto (bodyMd) e close fecha o tópico. As denúncias abertas do alvo saem da fila.

- Operação: `createForumModerationAction` (`POST /api/v1/moderation/actions`)
- Permissão: `forum.moderate`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `action` | "dismiss" \| "hide" \| "unhide" \| "edit" \| "close" | sim |  |
| `targetType` | ReportTargetType | sim |  |
| `targetId` | Uuid | sim |  |
| `reason` | string | sim |  |
| `bodyMd` | string | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "action": {
      "type": "string",
      "enum": [
        "dismiss",
        "hide",
        "unhide",
        "edit",
        "close"
      ]
    },
    "targetType": {
      "$ref": "#/$defs/ReportTargetType"
    },
    "targetId": {
      "$ref": "#/$defs/Uuid"
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "bodyMd": {
      "type": "string",
      "minLength": 1,
      "maxLength": 20000
    }
  },
  "required": [
    "action",
    "targetType",
    "targetId",
    "reason"
  ],
  "additionalProperties": false,
  "$defs": {
    "ReportTargetType": {
      "type": "string",
      "enum": [
        "forum_topic",
        "forum_post"
      ]
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## tickets_list

**Listar chamados.** Lista os chamados de suporte, com filtros por situação, tipo, responsável e curso e paginação por cursor (limit de 1 a 100).

- Operação: `listTickets` (`GET /api/v1/tickets`)
- Permissão: `ticket.handle`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `status` | TicketStatus | não |  |
| `kind` | TicketKind | não |  |
| `assigneeId` | Uuid \| string | não |  |
| `courseId` | Uuid | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/TicketStatus"
    },
    "kind": {
      "$ref": "#/$defs/TicketKind"
    },
    "assigneeId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "string",
          "const": "none"
        }
      ]
    },
    "courseId": {
      "$ref": "#/$defs/Uuid"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "TicketStatus": {
      "type": "string",
      "enum": [
        "open",
        "pending",
        "resolved",
        "closed"
      ],
      "description": "Estado do chamado (`specs/023-chamados-de-suporte.md`, \"Estados\"): `open` aguarda a\nequipe, `pending` aguarda o aluno, `resolved` volta a `open` se o aluno responder no prazo\ne `closed` não aceita mais respostas.\n"
    },
    "TicketKind": {
      "type": "string",
      "enum": [
        "question",
        "access",
        "payment",
        "refund",
        "broken_link",
        "bug",
        "suggestion",
        "privacy"
      ],
      "description": "Tipo do chamado (`specs/023-chamados-de-suporte.md`, \"Tipos\")."
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## tickets_get

**Ver chamado.** Devolve um chamado com as mensagens, inclusive as notas internas da equipe, que o aluno não vê.

- Operação: `getTicket` (`GET /api/v1/tickets/{id}`)
- Permissão: `ticket.handle`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## tickets_reply

**Responder chamado.** Responde um chamado em Markdown (bodyMd); o aluno é avisado. Com internal true grava uma nota interna, invisível ao aluno e sem aviso.

- Operação: `replyToTicket` (`POST /api/v1/tickets/{id}/messages`)
- Permissão: `ticket.handle`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `bodyMd` | string | sim | Markdown; sem anexos, aceita links. |
| `internal` | boolean | não | `true` grava nota interna, invisível ao aluno. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "bodyMd": {
      "type": "string",
      "minLength": 1,
      "maxLength": 10000,
      "description": "Markdown; sem anexos, aceita links."
    },
    "internal": {
      "type": "boolean",
      "default": false,
      "description": "`true` grava nota interna, invisível ao aluno."
    }
  },
  "required": [
    "id",
    "bodyMd"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## tickets_set_status

**Mudar a situação de um chamado.** Muda a situação de um chamado: open (aguarda a equipe), pending (aguarda o aluno), resolved ou closed (não aceita mais respostas).

- Operação: `updateTicket` (`PATCH /api/v1/tickets/{id}`)
- Permissão: `ticket.handle`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `status` | TicketStatus | sim |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "status": {
      "$ref": "#/$defs/TicketStatus"
    }
  },
  "required": [
    "id",
    "status"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "TicketStatus": {
      "type": "string",
      "enum": [
        "open",
        "pending",
        "resolved",
        "closed"
      ],
      "description": "Estado do chamado (`specs/023-chamados-de-suporte.md`, \"Estados\"): `open` aguarda a\nequipe, `pending` aguarda o aluno, `resolved` volta a `open` se o aluno responder no prazo\ne `closed` não aceita mais respostas.\n"
    },
    "TicketKind": {
      "type": "string",
      "enum": [
        "question",
        "access",
        "payment",
        "refund",
        "broken_link",
        "bug",
        "suggestion",
        "privacy"
      ],
      "description": "Tipo do chamado (`specs/023-chamados-de-suporte.md`, \"Tipos\")."
    }
  }
}
```

</details>

## events_list

**Listar eventos.** Lista os eventos do calendário, com filtros por período (from, to) e curso e paginação por cursor (limit de 1 a 100).

- Operação: `listEvents` (`GET /api/v1/events`)
- Permissão: `event.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `from` | DateTime | não |  |
| `to` | DateTime | não |  |
| `courseId` | Uuid | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "from": {
      "$ref": "#/$defs/DateTime"
    },
    "to": {
      "$ref": "#/$defs/DateTime"
    },
    "courseId": {
      "$ref": "#/$defs/Uuid"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## events_create

**Criar evento.** Cria um evento: título, descrição em Markdown, tipo, início e fim em UTC, link da transmissão e público (all, active ou product, com products). repeatWeeks cria um por semana. A capa é o id de uma imagem já enviada pelo painel (coverImageId). Devolve a lista dos eventos criados em items.

- Operação: `createEvent` (`POST /api/v1/events`)
- Permissão: `event.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `title` | string | sim |  |
| `descriptionMd` | string | sim | Descrição em Markdown; o servidor grava também o HTML saneado. |
| `kind` | EventKind | sim |  |
| `startsAt` | DateTime | sim | Início, com fuso; guardado em UTC. |
| `endsAt` | DateTime | sim | Fim; depois do início e no máximo 12 horas depois. |
| `streamUrl` | string \| null | não | URL `https` da transmissão; nulo (ou vazio) enquanto não existe. |
| `audience` | Audience | não |  |
| `products` | AudienceProductInput[] | não | Produtos do público; só é lido com `audience` `product`. |
| `courseId` | Uuid \| null | não | Curso relacionado; obrigatório para o `instructor`. |
| `recordingLessonId` | Uuid \| null | não | Aula que guarda a gravação. |
| `coverImageId` | Uuid \| null | não | Imagem de finalidade `event_cover`, enviada antes por `POST /api/v1/images`. |
| `repeatWeeks` | integer | não | Total de eventos criados, um por semana; 1 não repete. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "descriptionMd": {
      "type": "string",
      "minLength": 1,
      "maxLength": 20000,
      "description": "Descrição em Markdown; o servidor grava também o HTML saneado."
    },
    "kind": {
      "$ref": "#/$defs/EventKind"
    },
    "startsAt": {
      "$ref": "#/$defs/DateTime",
      "description": "Início, com fuso; guardado em UTC."
    },
    "endsAt": {
      "$ref": "#/$defs/DateTime",
      "description": "Fim; depois do início e no máximo 12 horas depois."
    },
    "streamUrl": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 2000,
      "description": "URL `https` da transmissão; nulo (ou vazio) enquanto não existe."
    },
    "audience": {
      "$ref": "#/$defs/Audience"
    },
    "products": {
      "type": "array",
      "maxItems": 50,
      "description": "Produtos do público; só é lido com `audience` `product`.",
      "items": {
        "$ref": "#/$defs/AudienceProductInput"
      }
    },
    "courseId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Curso relacionado; obrigatório para o `instructor`."
    },
    "recordingLessonId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Aula que guarda a gravação."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem de finalidade `event_cover`, enviada antes por `POST /api/v1/images`."
    },
    "repeatWeeks": {
      "type": "integer",
      "minimum": 1,
      "maximum": 26,
      "default": 1,
      "description": "Total de eventos criados, um por semana; 1 não repete."
    }
  },
  "required": [
    "title",
    "descriptionMd",
    "kind",
    "startsAt",
    "endsAt"
  ],
  "additionalProperties": false,
  "$defs": {
    "EventKind": {
      "type": "string",
      "enum": [
        "live",
        "meeting",
        "workshop",
        "other"
      ],
      "description": "Tipo do evento (`specs/018-calendario-e-eventos.md`, \"Regras\")."
    },
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    },
    "Audience": {
      "type": "string",
      "enum": [
        "all",
        "active",
        "product"
      ],
      "description": "Público de evento e de novidade: `all` (qualquer cadastrado), `active` (quem tem direito\nativo a produto que não é `open`) ou `product` (quem tem direito ativo a um dos produtos\nlistados). A equipe sempre pertence ao público.\n"
    },
    "AudienceProductInput": {
      "type": "object",
      "description": "Produto do público `product`, na escrita.\n",
      "required": [
        "productType",
        "productId"
      ],
      "properties": {
        "productType": {
          "$ref": "#/$defs/ProductType"
        },
        "productId": {
          "$ref": "#/$defs/Uuid"
        }
      },
      "additionalProperties": false
    },
    "ProductType": {
      "type": "string",
      "enum": [
        "course",
        "bundle",
        "ebook"
      ],
      "description": "Tipo de produto do catálogo (`specs/009-catalogo-e-conteudo.md`)."
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## events_update

**Editar evento.** Altera um evento; envie só os campos que mudam. Mudança de horário ou de link avisa o público. recordingLessonId aponta a aula com a gravação.

- Operação: `updateEvent` (`PATCH /api/v1/events/{id}`)
- Permissão: `event.manage`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `title` | string | não |  |
| `descriptionMd` | string | não | Descrição em Markdown; o servidor grava também o HTML saneado. |
| `kind` | EventKind | não |  |
| `startsAt` | DateTime | não | Início, com fuso; guardado em UTC. |
| `endsAt` | DateTime | não | Fim; depois do início e no máximo 12 horas depois. |
| `streamUrl` | string \| null | não | URL `https` da transmissão; nulo (ou vazio) enquanto não existe. |
| `audience` | Audience | não |  |
| `products` | AudienceProductInput[] | não | Produtos do público; só é lido com `audience` `product`. |
| `courseId` | Uuid \| null | não | Curso relacionado; obrigatório para o `instructor`. |
| `recordingLessonId` | Uuid \| null | não | Aula que guarda a gravação. |
| `coverImageId` | Uuid \| null | não | Imagem de finalidade `event_cover`, enviada antes por `POST /api/v1/images`. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160
    },
    "descriptionMd": {
      "type": "string",
      "minLength": 1,
      "maxLength": 20000,
      "description": "Descrição em Markdown; o servidor grava também o HTML saneado."
    },
    "kind": {
      "$ref": "#/$defs/EventKind"
    },
    "startsAt": {
      "$ref": "#/$defs/DateTime",
      "description": "Início, com fuso; guardado em UTC."
    },
    "endsAt": {
      "$ref": "#/$defs/DateTime",
      "description": "Fim; depois do início e no máximo 12 horas depois."
    },
    "streamUrl": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 2000,
      "description": "URL `https` da transmissão; nulo (ou vazio) enquanto não existe."
    },
    "audience": {
      "$ref": "#/$defs/Audience"
    },
    "products": {
      "type": "array",
      "maxItems": 50,
      "description": "Produtos do público; só é lido com `audience` `product`.",
      "items": {
        "$ref": "#/$defs/AudienceProductInput"
      }
    },
    "courseId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Curso relacionado; obrigatório para o `instructor`."
    },
    "recordingLessonId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Aula que guarda a gravação."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem de finalidade `event_cover`, enviada antes por `POST /api/v1/images`."
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "EventKind": {
      "type": "string",
      "enum": [
        "live",
        "meeting",
        "workshop",
        "other"
      ],
      "description": "Tipo do evento (`specs/018-calendario-e-eventos.md`, \"Regras\")."
    },
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    },
    "Audience": {
      "type": "string",
      "enum": [
        "all",
        "active",
        "product"
      ],
      "description": "Público de evento e de novidade: `all` (qualquer cadastrado), `active` (quem tem direito\nativo a produto que não é `open`) ou `product` (quem tem direito ativo a um dos produtos\nlistados). A equipe sempre pertence ao público.\n"
    },
    "AudienceProductInput": {
      "type": "object",
      "description": "Produto do público `product`, na escrita.\n",
      "required": [
        "productType",
        "productId"
      ],
      "properties": {
        "productType": {
          "$ref": "#/$defs/ProductType"
        },
        "productId": {
          "$ref": "#/$defs/Uuid"
        }
      },
      "additionalProperties": false
    },
    "ProductType": {
      "type": "string",
      "enum": [
        "course",
        "bundle",
        "ebook"
      ],
      "description": "Tipo de produto do catálogo (`specs/009-catalogo-e-conteudo.md`)."
    }
  }
}
```

</details>

## announcements_list

**Listar novidades.** Lista as novidades do mural, em qualquer situação (draft, scheduled, published, archived), com filtro por situação e paginação por cursor (limit de 1 a 100).

- Operação: `listAnnouncements` (`GET /api/v1/announcements`)
- Permissão: `announcement.publish`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `status` | AnnouncementStatus | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/AnnouncementStatus"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "AnnouncementStatus": {
      "type": "string",
      "enum": [
        "draft",
        "scheduled",
        "published",
        "archived"
      ],
      "description": "Estado da novidade (`specs/025-novidades.md`, \"Estados\"): `draft` → `scheduled` (com\n`publishAt` futuro) → `published` → `archived`, que é final.\n"
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## announcements_create

**Criar novidade.** Cria uma novidade em rascunho: título, corpo em Markdown, público (all, active ou product, com products), link opcional, fixar (pinned) e avisar ao publicar (notify). A capa é o id de uma imagem já enviada pelo painel (coverImageId). Para publicar, use announcements_publish.

- Operação: `createAnnouncement` (`POST /api/v1/announcements`)
- Permissão: `announcement.publish`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `title` | string | sim |  |
| `bodyMd` | string | sim | Corpo em Markdown; o servidor grava também o HTML saneado. |
| `audience` | Audience | não |  |
| `products` | AudienceProductInput[] | não | Produtos do público; só é lido com `audience` `product`. |
| `linkUrl` | string \| null | não | Link de destino, exibido como botão: rota interna começando com `/` ou URL `https`; nulo (ou vazio) quando não há.  |
| `linkLabel` | string \| null | não | Texto do botão; exige `linkUrl`. |
| `coverImageId` | Uuid \| null | não | Imagem de finalidade `content_image`, enviada antes por `POST /api/v1/images`. |
| `pinned` | boolean | não | Fixar no topo do mural; só `manager` e `admin`. |
| `notify` | boolean | não | Avisar o público por notificação ao publicar. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "title": {
      "type": "string",
      "minLength": 5,
      "maxLength": 150
    },
    "bodyMd": {
      "type": "string",
      "minLength": 1,
      "maxLength": 20000,
      "description": "Corpo em Markdown; o servidor grava também o HTML saneado."
    },
    "audience": {
      "$ref": "#/$defs/Audience"
    },
    "products": {
      "type": "array",
      "maxItems": 50,
      "description": "Produtos do público; só é lido com `audience` `product`.",
      "items": {
        "$ref": "#/$defs/AudienceProductInput"
      }
    },
    "linkUrl": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 2000,
      "description": "Link de destino, exibido como botão: rota interna começando com `/` ou URL `https`; nulo\n(ou vazio) quando não há.\n"
    },
    "linkLabel": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 100,
      "description": "Texto do botão; exige `linkUrl`."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem de finalidade `content_image`, enviada antes por `POST /api/v1/images`."
    },
    "pinned": {
      "type": "boolean",
      "default": false,
      "description": "Fixar no topo do mural; só `manager` e `admin`."
    },
    "notify": {
      "type": "boolean",
      "default": false,
      "description": "Avisar o público por notificação ao publicar."
    }
  },
  "required": [
    "title",
    "bodyMd"
  ],
  "additionalProperties": false,
  "$defs": {
    "Audience": {
      "type": "string",
      "enum": [
        "all",
        "active",
        "product"
      ],
      "description": "Público de evento e de novidade: `all` (qualquer cadastrado), `active` (quem tem direito\nativo a produto que não é `open`) ou `product` (quem tem direito ativo a um dos produtos\nlistados). A equipe sempre pertence ao público.\n"
    },
    "AudienceProductInput": {
      "type": "object",
      "description": "Produto do público `product`, na escrita.\n",
      "required": [
        "productType",
        "productId"
      ],
      "properties": {
        "productType": {
          "$ref": "#/$defs/ProductType"
        },
        "productId": {
          "$ref": "#/$defs/Uuid"
        }
      },
      "additionalProperties": false
    },
    "ProductType": {
      "type": "string",
      "enum": [
        "course",
        "bundle",
        "ebook"
      ],
      "description": "Tipo de produto do catálogo (`specs/009-catalogo-e-conteudo.md`)."
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    }
  }
}
```

</details>

## announcements_update

**Editar novidade.** Altera uma novidade; envie só os campos que mudam. notifyAgain true torna uma novidade publicada não lida de novo e reenvia o aviso.

- Operação: `updateAnnouncement` (`PATCH /api/v1/announcements/{id}`)
- Permissão: `announcement.publish`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `title` | string | não |  |
| `bodyMd` | string | não | Corpo em Markdown; o servidor grava também o HTML saneado. |
| `audience` | Audience | não |  |
| `products` | AudienceProductInput[] | não | Produtos do público; só é lido com `audience` `product`. |
| `linkUrl` | string \| null | não | Link de destino, exibido como botão: rota interna começando com `/` ou URL `https`; nulo (ou vazio) remove o link e o texto do botão.  |
| `linkLabel` | string \| null | não | Texto do botão; exige `linkUrl`. |
| `coverImageId` | Uuid \| null | não | Imagem de finalidade `content_image`, enviada antes por `POST /api/v1/images`. |
| `pinned` | boolean | não | Fixar no topo do mural; só `manager` e `admin`. |
| `notify` | boolean | não | Avisar o público por notificação ao publicar. |
| `notifyAgain` | boolean | não | `true` torna a novidade publicada "não lida" de novo e reenvia o aviso; não é guardado.  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "title": {
      "type": "string",
      "minLength": 5,
      "maxLength": 150
    },
    "bodyMd": {
      "type": "string",
      "minLength": 1,
      "maxLength": 20000,
      "description": "Corpo em Markdown; o servidor grava também o HTML saneado."
    },
    "audience": {
      "$ref": "#/$defs/Audience"
    },
    "products": {
      "type": "array",
      "maxItems": 50,
      "description": "Produtos do público; só é lido com `audience` `product`.",
      "items": {
        "$ref": "#/$defs/AudienceProductInput"
      }
    },
    "linkUrl": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 2000,
      "description": "Link de destino, exibido como botão: rota interna começando com `/` ou URL `https`; nulo\n(ou vazio) remove o link e o texto do botão.\n"
    },
    "linkLabel": {
      "type": [
        "string",
        "null"
      ],
      "maxLength": 100,
      "description": "Texto do botão; exige `linkUrl`."
    },
    "coverImageId": {
      "oneOf": [
        {
          "$ref": "#/$defs/Uuid"
        },
        {
          "type": "null"
        }
      ],
      "description": "Imagem de finalidade `content_image`, enviada antes por `POST /api/v1/images`."
    },
    "pinned": {
      "type": "boolean",
      "description": "Fixar no topo do mural; só `manager` e `admin`."
    },
    "notify": {
      "type": "boolean",
      "description": "Avisar o público por notificação ao publicar."
    },
    "notifyAgain": {
      "type": "boolean",
      "description": "`true` torna a novidade publicada \"não lida\" de novo e reenvia o aviso; não é guardado.\n"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "Audience": {
      "type": "string",
      "enum": [
        "all",
        "active",
        "product"
      ],
      "description": "Público de evento e de novidade: `all` (qualquer cadastrado), `active` (quem tem direito\nativo a produto que não é `open`) ou `product` (quem tem direito ativo a um dos produtos\nlistados). A equipe sempre pertence ao público.\n"
    },
    "AudienceProductInput": {
      "type": "object",
      "description": "Produto do público `product`, na escrita.\n",
      "required": [
        "productType",
        "productId"
      ],
      "properties": {
        "productType": {
          "$ref": "#/$defs/ProductType"
        },
        "productId": {
          "$ref": "#/$defs/Uuid"
        }
      },
      "additionalProperties": false
    },
    "ProductType": {
      "type": "string",
      "enum": [
        "course",
        "bundle",
        "ebook"
      ],
      "description": "Tipo de produto do catálogo (`specs/009-catalogo-e-conteudo.md`)."
    }
  }
}
```

</details>

## announcements_publish

**Publicar novidade.** Publica uma novidade na hora ou, com publishAt no futuro, agenda a publicação. O público é avisado se a novidade tem notify.

- Operação: `publishAnnouncement` (`POST /api/v1/announcements/{id}/publish`)
- Permissão: `announcement.publish`
- Papel: `manager`, `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `id` | Uuid | sim |  |
| `publishAt` | DateTime \| null | não | Data futura agenda a publicação. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "id": {
      "$ref": "#/$defs/Uuid"
    },
    "publishAt": {
      "oneOf": [
        {
          "$ref": "#/$defs/DateTime"
        },
        {
          "type": "null"
        }
      ],
      "description": "Data futura agenda a publicação."
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false,
  "$defs": {
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    }
  }
}
```

</details>

## jobs_failed_list

**Listar tarefas com falha.** Lista as tarefas em segundo plano que falharam em definitivo, com filtro por tipo (type) e paginação por cursor (limit de 1 a 100). Só o papel admin.

- Operação: `listOpsJobs` (`GET /api/v1/ops/jobs`)
- Permissão: `ops.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `type` | JobType | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "type": {
      "$ref": "#/$defs/JobType"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "OpsJobStatus": {
      "type": "string",
      "enum": [
        "queued",
        "running",
        "failed"
      ],
      "description": "Estado da tarefa na tela de operação: pendente, em execução ou com falha. Tarefas\nconcluídas não aparecem.\n"
    },
    "JobType": {
      "type": "string",
      "pattern": "^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)*$",
      "description": "Tipo da tarefa (`specs/005-worker-e-fila.md`), no formato `palavra.palavra` em minúsculas.\nFica em texto, e não em `enum`, porque o worker pode ganhar tipo que esta API ainda não\nconhece.\n",
      "examples": [
        "email.send",
        "retention.purge"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## webhooks_failed_list

**Listar avisos de pagamento com falha.** Lista os avisos (webhooks) do provedor de pagamento cujo processamento falhou, com paginação por cursor (limit de 1 a 100). Só metadados: o corpo do aviso não é devolvido. Só o papel admin.

- Operação: `listWebhookEvents` (`GET /api/v1/webhook-events`)
- Permissão: `ops.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## audit_search

**Buscar na auditoria.** Busca no registro de auditoria por período (from, to), autor, ação (aceita prefixo com .*), alvo, origem, chave MCP e resultado, com paginação por cursor (limit de 1 a 100). A consulta fica registrada. Só o papel admin.

- Operação: `listAuditEntries` (`GET /api/v1/audit`)
- Permissão: `audit.view`
- Papel: `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `from` | DateTime | não |  |
| `to` | DateTime | não |  |
| `actorId` | Uuid | não |  |
| `action` | string | não |  |
| `targetType` | string | não |  |
| `targetId` | string | não |  |
| `origin` | AuditOrigin | não |  |
| `mcpKeyId` | Uuid | não |  |
| `outcome` | AuditOutcome | não |  |
| `limit` | integer | não |  |
| `cursor` | Cursor | não |  |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "from": {
      "$ref": "#/$defs/DateTime"
    },
    "to": {
      "$ref": "#/$defs/DateTime"
    },
    "actorId": {
      "$ref": "#/$defs/Uuid"
    },
    "action": {
      "type": "string",
      "pattern": "^[a-z][a-z_]*(\\.[a-z][a-z_]*)*(\\.\\*)?$",
      "maxLength": 100
    },
    "targetType": {
      "type": "string",
      "minLength": 1,
      "maxLength": 64
    },
    "targetId": {
      "type": "string",
      "minLength": 1,
      "maxLength": 128
    },
    "origin": {
      "$ref": "#/$defs/AuditOrigin"
    },
    "mcpKeyId": {
      "$ref": "#/$defs/Uuid"
    },
    "outcome": {
      "$ref": "#/$defs/AuditOutcome"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 100,
      "default": 25
    },
    "cursor": {
      "$ref": "#/$defs/Cursor"
    }
  },
  "additionalProperties": false,
  "$defs": {
    "DateTime": {
      "type": "string",
      "format": "date-time",
      "description": "Instante em ISO 8601, sempre em UTC (sufixo `Z`).",
      "examples": [
        "2026-11-24T13:45:00Z"
      ]
    },
    "Uuid": {
      "type": "string",
      "format": "uuid",
      "description": "Identificador de recurso.",
      "examples": [
        "0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70"
      ]
    },
    "AuditOrigin": {
      "type": "string",
      "enum": [
        "admin_panel",
        "mcp",
        "classroom",
        "worker",
        "cli"
      ],
      "description": "Por onde a ação foi feita (`specs/028-auditoria.md`)."
    },
    "AuditOutcome": {
      "type": "string",
      "enum": [
        "ok",
        "denied",
        "error"
      ]
    },
    "Cursor": {
      "type": "string",
      "minLength": 1,
      "description": "Cursor opaco de paginação; o cliente só o devolve como recebeu."
    }
  }
}
```

</details>

## settings_get

**Ver configurações da escola.** Devolve as configurações da escola em dois grupos: branding (nome, logotipo, cor e rodapé dos e-mails) e certificates (quem assina o certificado). Não devolve segredo nem integração. Só o papel admin.

- Operação: `getBranding` (`GET /api/v1/settings/branding`)
- Operação: `getCertificateSettings` (`GET /api/v1/settings/certificates`)
- Permissão: `settings.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: true`, `destructiveHint: false`

Sem argumentos.

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

</details>

## settings_update

**Alterar configurações da escola.** Grava o grupo de configurações enviado. certificates: signerName e signerRole (quem assina o certificado), os dois sempre juntos; nulo limpa o campo. A identidade da escola (branding) só muda pelo painel. Só o papel admin.

- Operação: `saveCertificateSettings` (`PUT /api/v1/settings/certificates`)
- Permissão: `settings.manage`
- Papel: `admin`
- Dicas: `readOnlyHint: false`, `destructiveHint: false`

| Argumento | Tipo | Obrigatório | Descrição |
| --- | --- | --- | --- |
| `certificates` | object | não | Quem assina o certificado: nome e cargo. |

<details><summary>Esquema de entrada (JSON Schema)</summary>

```json
{
  "type": "object",
  "properties": {
    "certificates": {
      "type": "object",
      "properties": {
        "signerName": {
          "type": [
            "string",
            "null"
          ],
          "minLength": 1,
          "maxLength": 120
        },
        "signerRole": {
          "type": [
            "string",
            "null"
          ],
          "minLength": 1,
          "maxLength": 120
        }
      },
      "required": [
        "signerName",
        "signerRole"
      ],
      "additionalProperties": false,
      "description": "Quem assina o certificado: nome e cargo."
    }
  },
  "minProperties": 1,
  "additionalProperties": false
}
```

</details>
