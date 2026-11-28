import type { OperationChoice, ToolDescriptor } from '../catalog.ts';

// Ferramentas de catálogo (spec 027, domínio "Catálogo"; spec 009): cursos, módulos, aulas,
// ebooks, pacotes, preço e exclusão. Cada uma é a operação da admin-api com o mesmo nome de
// campos; a capa só entra pelo `id` de uma imagem já enviada pelo painel (`coverImageId`),
// porque o envio de imagem não é ferramenta.

const COURSE = { type: 'course' } as const;
const MODULE = { type: 'module' } as const;
const LESSON = { type: 'lesson' } as const;
const EBOOK = { type: 'ebook' } as const;
const BUNDLE = { type: 'bundle' } as const;

const VERSION_NOTE =
  'Envie em version a versão lida por último; se o item mudou nesse meio-tempo, o erro é version_conflict.';

/** A escolha por `type` das ferramentas de produto. */
function byProductType(operations: {
  course: string;
  ebook: string;
  bundle: string;
}): OperationChoice {
  return {
    argument: 'type',
    description: 'Tipo do produto: course (curso), ebook ou bundle (pacote).',
    options: operations,
  };
}

export const CATALOG_TOOLS: readonly ToolDescriptor[] = [
  {
    name: 'courses_list',
    title: 'Listar cursos',
    description:
      'Lista os cursos, com busca por título (q), filtros por situação, modo de acesso e dono, e paginação por cursor (limit de 1 a 100).',
    operation: 'listCourses',
    kind: 'read',
  },
  {
    name: 'courses_get',
    title: 'Ver curso',
    description: 'Devolve um curso com os módulos, as aulas de cada módulo e a versão atual.',
    operation: 'getCourse',
    kind: 'read',
    target: COURSE,
  },
  {
    name: 'courses_create',
    title: 'Criar curso',
    description:
      'Cria um curso em rascunho. Só o título é obrigatório. A capa é o id de uma imagem já enviada pelo painel (coverImageId). Definir preço exige o papel admin.',
    operation: 'createCourse',
  },
  {
    name: 'courses_update',
    title: 'Editar curso',
    description: `Altera os dados de um curso; envie só os campos que mudam. ${VERSION_NOTE} Mudar o preço exige o papel admin (use products_set_price).`,
    operation: 'updateCourse',
    target: COURSE,
  },
  {
    name: 'courses_publish',
    title: 'Publicar curso',
    description:
      'Publica um curso. Exige ao menos um módulo com uma aula publicada e, em curso pago, o preço definido.',
    operation: 'publishCourse',
    target: COURSE,
  },
  {
    name: 'courses_unpublish',
    title: 'Despublicar curso',
    description:
      'Volta um curso a rascunho: ele some da vitrine e da estante até ser publicado de novo. Não revoga acessos.',
    operation: 'unpublishCourse',
    target: COURSE,
  },
  {
    name: 'modules_create',
    title: 'Criar módulo',
    description: 'Cria um módulo no fim do curso (id é o do curso).',
    operation: 'createModule',
    target: COURSE,
  },
  {
    name: 'modules_update',
    title: 'Editar módulo',
    description: `Muda o título de um módulo (id é o do módulo). ${VERSION_NOTE}`,
    operation: 'updateModule',
    target: MODULE,
  },
  {
    name: 'lessons_get',
    title: 'Ver aula',
    description: 'Devolve uma aula: título, descrição, vídeo, duração, situação e versão.',
    operation: 'getLesson',
    kind: 'read',
    target: LESSON,
  },
  {
    name: 'lessons_create',
    title: 'Criar aula',
    description:
      'Cria uma aula em rascunho no fim do módulo (id é o do módulo). O vídeo é o link de um dos provedores aceitos.',
    operation: 'createLesson',
    target: MODULE,
  },
  {
    name: 'lessons_update',
    title: 'Editar aula',
    description: `Altera uma aula (id é o da aula), inclusive a situação (rascunho ou publicada); envie só os campos que mudam. ${VERSION_NOTE}`,
    operation: 'updateLesson',
    target: LESSON,
  },
  {
    name: 'lessons_reorder',
    title: 'Reordenar aulas',
    description:
      'Define a ordem das aulas de um módulo (id é o do módulo): lessonIds traz todas as aulas do módulo, na ordem nova.',
    operation: 'reorderLessons',
    target: MODULE,
  },
  {
    name: 'ebooks_list',
    title: 'Listar ebooks',
    description:
      'Lista os ebooks, com busca por título (q), filtros por situação e modo de acesso e paginação por cursor (limit de 1 a 100).',
    operation: 'listEbooks',
    kind: 'read',
  },
  {
    name: 'ebooks_get',
    title: 'Ver ebook',
    description: 'Devolve um ebook com os dados completos e a versão atual.',
    operation: 'getEbook',
    kind: 'read',
    target: EBOOK,
  },
  {
    name: 'ebooks_create',
    title: 'Criar ebook',
    description:
      'Cria um ebook em rascunho. Só o título é obrigatório. A capa é o id de uma imagem já enviada pelo painel (coverImageId). Definir preço exige o papel admin.',
    operation: 'createEbook',
  },
  {
    name: 'ebooks_update',
    title: 'Editar ebook',
    description: `Altera os dados de um ebook; envie só os campos que mudam. ${VERSION_NOTE} Mudar o preço exige o papel admin (use products_set_price).`,
    operation: 'updateEbook',
    target: EBOOK,
  },
  {
    name: 'bundles_list',
    title: 'Listar pacotes',
    description:
      'Lista os pacotes, com busca por título (q), filtros por situação e modo de acesso e paginação por cursor (limit de 1 a 100).',
    operation: 'listBundles',
    kind: 'read',
  },
  {
    name: 'bundles_get',
    title: 'Ver pacote',
    description: 'Devolve um pacote com os itens (cursos e ebooks) e a versão atual.',
    operation: 'getBundle',
    kind: 'read',
    target: BUNDLE,
  },
  {
    name: 'bundles_create',
    title: 'Criar pacote',
    description:
      'Cria um pacote em rascunho. Só o título é obrigatório. A capa é o id de uma imagem já enviada pelo painel (coverImageId). Definir preço exige o papel admin.',
    operation: 'createBundle',
  },
  {
    name: 'bundles_update',
    title: 'Editar pacote',
    description: `Altera os dados de um pacote; envie só os campos que mudam. ${VERSION_NOTE} Mudar o preço exige o papel admin (use products_set_price).`,
    operation: 'updateBundle',
    target: BUNDLE,
  },
  {
    name: 'products_set_price',
    title: 'Definir o preço de um produto',
    description: `Define o preço, em centavos, de um curso, ebook ou pacote (type e id). ${VERSION_NOTE} Só o papel admin.`,
    operation: byProductType({
      course: 'updateCourse',
      ebook: 'updateEbook',
      bundle: 'updateBundle',
    }),
    // Spec 027: "só com `priceCents` e `version`".
    body: ['priceCents', 'version'],
    required: ['priceCents'],
    // O núcleo exige `product.set_price` de quem muda `priceCents` (spec 009): só `admin`.
    requires: ['product.set_price'],
    target: { typeFrom: 'type' },
  },
  {
    name: 'products_delete',
    title: 'Excluir um produto',
    description:
      'Exclui um curso, ebook ou pacote (type e id). Produto com pedido, acesso concedido ou progresso não é excluído: o erro é product_has_links.',
    operation: byProductType({
      course: 'deleteCourse',
      ebook: 'deleteEbook',
      bundle: 'deleteBundle',
    }),
    kind: 'destructive',
    target: { typeFrom: 'type' },
  },
];
