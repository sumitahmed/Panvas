import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import {
  CORE_CLASSIC_COVERS,
  DEFAULT_NOTEBOOK_COVER,
  NOTEBOOK_COVER_CATEGORIES,
  NOTEBOOK_COVER_TEMPLATES,
  getAllNotebookCoverCategories,
  getAllNotebookCoverTemplates,
  getNotebookCoverIdentity,
  getNotebookCoverTemplate,
  registerExternalCoverPacks,
  resolveNotebookCover,
  type ExternalCoverPack,
} from '../src/lib/notebookCover.ts';
import { projectActiveLibraryFiles } from '../src/components/library/libraryModel.ts';
import {
  deleteCustomTemplate,
  duplicateCustomTemplate,
  getCustomTemplate,
  isCustomTemplateId,
  listCustomTemplates,
  renameCustomTemplate,
  resetCustomTemplateMemoryCache,
  saveCustomTemplate,
  toCustomTemplateId,
} from '../src/services/templates/customTemplateService.ts';
import {
  buildWorkspaceBackup,
  parseWorkspaceBackup,
  remapWorkspaceBackup,
  serializeWorkspaceBackup,
  type BackupSource,
} from '../src/services/backup/backupService.ts';
import { DEFAULT_PAGE_PROPERTY_SET, type BuiltinPageTemplateId } from '../src/types/notebook.ts';

const readSource = (rel: string) => readFile(new URL(`../${rel}`, import.meta.url), 'utf8');

test('Core Cover Studio defines 10 Classic Stationery covers, preserves 6 legacy IDs, supports custom images, and accepts external Pro cover packs', () => {
  assert.equal(NOTEBOOK_COVER_CATEGORIES.length, 1);
  assert.equal(NOTEBOOK_COVER_CATEGORIES[0].id, 'classic');
  assert.equal(CORE_CLASSIC_COVERS.length, 10);
  assert.equal(NOTEBOOK_COVER_TEMPLATES.length, 10);

  for (const item of CORE_CLASSIC_COVERS) {
    assert.equal(item.category, 'classic');
    assert.ok(item.spineBg && item.ink && item.accent && item.titlePlateBg && item.titlePlateText, `${item.id} has cohesive spine and plate colors`);
  }

  for (const legacyId of ['linen', 'leather', 'midnight', 'sage', 'plum', 'sand'] as const) {
    assert.equal(getNotebookCoverIdentity({ kind: 'template', id: legacyId }), `template:${legacyId}`);
    assert.equal(getNotebookCoverTemplate(legacyId).category, 'classic');
  }

  assert.equal(getNotebookCoverIdentity(undefined), 'template:linen');
  assert.equal(getNotebookCoverTemplate('unknown-id' as any).id, DEFAULT_NOTEBOOK_COVER.kind === 'template' ? DEFAULT_NOTEBOOK_COVER.id : 'linen');

  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const imgResolved = resolveNotebookCover({ kind: 'image', dataUrl, position: '20% 80%' });
  assert.equal(imgResolved.kind, 'image');
  assert.equal(imgResolved.position, '20% 80%');
  assert.ok(imgResolved.identity.startsWith('image:'));

  // External Cover Pack Extension Registry (Panvas Pro boundary)
  const testPack: ExternalCoverPack = {
    packId: 'test-pro-pack',
    categories: [{ id: 'ascii', label: 'ASCII', isPro: true }],
    templates: [{
      id: 'ascii-waves',
      name: 'ASCII Waves',
      category: 'ascii',
      isPro: true,
      background: 'linear-gradient(160deg, #0E1217 0%, #161D24 100%)',
      startColor: '#0E1217',
      endColor: '#161D24',
      spineBg: '#090C10',
      spineText: '#E6F1EC',
      spineAccentBand: '#7CE3C4',
      pageEdgeTone: '#ECE9E2',
      ink: '#E6F1EC',
      accent: '#7CE3C4',
      titlePlacement: 'bottom',
      titlePlateBg: '#0A0E12',
      titlePlateText: '#E6F1EC',
      titleRuleColor: '#24333D',
      subtitleTag: 'ASCII // 01',
    }],
    renderCover: () => {},
  };
  const unregister = registerExternalCoverPacks([testPack]);
  try {
    assert.equal(getAllNotebookCoverCategories().length, 2);
    assert.equal(getAllNotebookCoverTemplates().length, 11);
    assert.equal(getNotebookCoverTemplate('ascii-waves').category, 'ascii');
    assert.equal(getNotebookCoverTemplate('ascii-waves').isPro, true);
  } finally {
    unregister();
  }
  assert.equal(getAllNotebookCoverCategories().length, 1);
  assert.equal(getAllNotebookCoverTemplates().length, 10);
});

test('NotebookCoverThumbnail renders shelf, mini, and full variants across Core and registered Pro covers', async t => {
  const [React, { renderToStaticMarkup }] = await Promise.all([
    import('react'),
    import('react-dom/server'),
  ]);
  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    appType: 'custom',
    logLevel: 'silent',
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { '@': path.resolve('src') } },
  });
  t.after(() => server.close());

  const [{ NotebookCoverThumbnail }, coverMod] = await Promise.all([
    server.ssrLoadModule('/src/components/library/NotebookCoverThumbnail.tsx'),
    server.ssrLoadModule('/src/lib/notebookCover.ts'),
  ]);

  const unregister = coverMod.registerExternalCoverPacks([{
    packId: 'ssr-test-pack',
    categories: [{ id: 'cyber', label: 'Cyber / Y2K', isPro: true }],
    templates: [{
      id: 'cyber-acid-frame',
      name: 'Acid Spec',
      category: 'cyber',
      isPro: true,
      background: 'linear-gradient(160deg, #101214 0%, #1A1E21 100%)',
      startColor: '#101214',
      endColor: '#1A1E21',
      spineBg: '#090A0B',
      spineText: '#F2F4F0',
      spineAccentBand: '#D2FF3F',
      pageEdgeTone: '#ECE9E2',
      ink: '#F2F4F0',
      accent: '#D2FF3F',
      titlePlacement: 'bottom',
      titlePlateBg: '#0B0C0E',
      titlePlateText: '#F2F4F0',
      titleRuleColor: '#2A3022',
      subtitleTag: 'SPEC // 02',
    }],
    renderCover: () => {},
  }]);
  t.after(unregister);

  for (const sampleId of ['linen', 'leather', 'midnight', 'stationery-kraft-band', 'stationery-botanical-mist', 'cyber-acid-frame'] as const) {
    const html = renderToStaticMarkup(React.createElement(NotebookCoverThumbnail, {
      title: 'Systems Architecture',
      cover: { kind: 'template', id: sampleId },
      variant: 'full',
    }));
    assert.match(html, new RegExp(`data-cover-id="template:${sampleId}"`));
    assert.match(html, /Systems Architecture/);
    assert.match(html, /panvas-cover-plate/);
  }
  const miniHtml = renderToStaticMarkup(React.createElement(NotebookCoverThumbnail, {
    title: 'Mini',
    cover: { kind: 'template', id: 'leather' },
    variant: 'mini',
  }));
  assert.match(miniHtml, /data-cover-id="template:leather"/);
  assert.match(miniHtml, /panvas-cover-mini-spine/);
  assert.doesNotMatch(miniHtml, /Mini/);
});

test('3D Bookshelf CSS, default shelf mode, and Contract A PDF cover thumbnail wiring are intact', async () => {
  const [css, shelf, workspace, cards] = await Promise.all([
    readSource('src/styles/bookshelf.css'),
    readSource('src/components/library/LibraryBookshelf3D.tsx'),
    readSource('src/components/library/LibraryWorkspace.tsx'),
    readSource('src/components/library/FilePreviewCards.tsx'),
  ]);

  assert.match(css, /perspective:\s*2200px/);
  assert.match(css, /380ms var\(--panvas-ease-shelf\)/);
  assert.match(css, /rotateY\(-84deg\)/);
  assert.match(css, /translateX\(var\(--book-shift\)\)/);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /\.panvas-book-spine-groove/);
  assert.match(css, /\.panvas-book-pages-top/);

  assert.match(shelf, /usePdfCoverThumbnail/);
  assert.match(shelf, /ArrowLeft/);
  assert.match(shelf, /ArrowRight/);
  assert.match(shelf, /bookshelf\.css/);

  assert.match(workspace, /VIEW_MODE_STORAGE_KEY = 'panvas\.library\.viewMode'/);
  assert.match(workspace, /return 'shelf';/);
  assert.match(workspace, /viewMode === 'shelf' \? 'shelf' : isMobileViewport \? 'grid' : viewMode/);
  assert.match(workspace, /usePdfCoverThumbnail/);
  assert.match(workspace, /lazy\(\(\) =>\s*import\('\.\/NotebookCoverPicker'\)/);
  assert.match(cards, /usePdfCoverThumbnail/);

  const files = projectActiveLibraryFiles({
    activeWorkspaceId: 'ws-1',
    notebooks: [{ id: 'nb-1', workspaceId: 'ws-1', folderId: null, name: 'Notes', createdAt: 1, updatedAt: 2, order: 0, isExpanded: true, userId: null }],
    notebookPages: [{ id: 'pdf-page-1', notebookId: 'nb-1', sectionId: 'sec-1', title: 'Paper.pdf', type: 'pdf', pdfDataId: 'pdf-blob-42', createdAt: 1, updatedAt: 2, order: 0, userId: null }],
    canvasFiles: [],
  }, 100);
  const pdfFile = files.find(f => f.type === 'pdf');
  assert.equal(pdfFile?.pdfDataId, 'pdf-blob-42');
});

test('TemplateRegistry has zero hardcoded SVG <text> labels and renders all GoodNotes papers, planners, and music templates', async t => {
  const registrySource = await readSource('src/components/notebook/templates/TemplateRegistry.tsx');
  assert.doesNotMatch(registrySource, /<text\b/, 'structured templates must not hardcode uneditable SVG <text>');
  assert.match(registrySource, /export function renderRuledLines\(/);

  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    appType: 'custom',
    logLevel: 'silent',
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { '@': path.resolve('src') } },
  });
  t.after(() => server.close());

  const [React, { renderToStaticMarkup }, registryMod, previewMod, rendererMod] = await Promise.all([
    import('react'),
    import('react-dom/server'),
    server.ssrLoadModule('/src/components/notebook/templates/TemplateRegistry.tsx'),
    server.ssrLoadModule('/src/components/notebook/templates/TemplatePreview.tsx'),
    server.ssrLoadModule('/src/components/notebook/PageRenderer.tsx'),
  ]);

  const newTemplates: BuiltinPageTemplateId[] = [
    'Legal', 'Single column', 'Single column mix',
    'Two column', 'Two column left', 'Two column right', 'Three column',
    'Weekly planner A', 'Weekly planner B',
    'Monthly planner B', 'Monthly planner C',
    'Accounting', 'Guitar tablature', 'Guitar score',
  ];

  for (const tpl of newTemplates) {
    assert.ok(registryMod.TEMPLATE_REGISTRY[tpl], `${tpl} exists in TEMPLATE_REGISTRY`);
    const previewHtml = renderToStaticMarkup(React.createElement(previewMod.TemplatePreview, {
      template: tpl,
      properties: { ...DEFAULT_PAGE_PROPERTY_SET, template: tpl, ruleLineColor: '#64748b' },
    }));
    assert.match(previewHtml, /data-template-preview=/);
    const pageHtml = renderToStaticMarkup(React.createElement(rendererMod.PageRenderer, {
      id: `test-${tpl}`,
      width: 794,
      height: 1123,
      properties: { ...DEFAULT_PAGE_PROPERTY_SET, template: tpl, ruleLineColor: '#64748b' },
    }));
    assert.match(pageHtml, /<svg/);
  }

  // Every structured template exposes editable placeholder fields
  for (const [tpl, expectedKeys] of [
    ['Cornell', ['cues', 'notes', 'summary']],
    ['Lecture Notes', ['course-topic', 'date', 'key-concepts', 'detailed-notes']],
    ['Assignment', ['assignment-due', 'problem-requirements', 'work-solution']],
    ['Daily planner', ['title', 'date', 'schedule', 'priorities', 'notes', 'hour-0']],
    ['Weekly planner', ['title', 'day-0', 'day-6']],
    ['Weekly planner A', ['title', 'week-of', 'day-0', 'notes']],
    ['Weekly planner B', ['title', 'day-0', 'day-6']],
    ['Monthly planner', ['month', 'day-0', 'day-6']],
    ['Monthly planner B', ['month', 'day-0', 'day-6']],
    ['Monthly planner C', ['month', 'priorities', 'habits']],
    ['Accounting', ['title', 'period', 'col-date', 'col-desc', 'col-debit', 'col-credit', 'col-balance']],
    ['Calendar', ['title', 'day-0', 'goals']],
  ] as const) {
    const fields = registryMod.editableTemplateFields(tpl, 794, 1123);
    const keys = new Set(fields.map((f: any) => f.key));
    for (const k of expectedKeys) assert.ok(keys.has(k), `${tpl} exposes editable field ${k}`);
  }
});

test('customTemplateService CRUD, Dexie v7 schema, backup parity, and UI entry points work end to end', async () => {
  resetCustomTemplateMemoryCache();

  const created = await saveCustomTemplate({
    name: 'Lab Notes Grid',
    basePattern: 'grid',
    lineSpacing: 22,
    columns: 2,
    margins: 'Narrow',
    paperColor: '#F5F5F0',
    ruleLineColor: '#64748b',
    showHeaderBand: true,
    headerLeftPlaceholder: 'LAB EXPERIMENT',
    headerRightPlaceholder: 'DATE',
  });
  assert.ok(created.id.startsWith('tpl'));
  assert.ok(isCustomTemplateId(toCustomTemplateId(created.id)));
  assert.equal((await getCustomTemplate(created.id))?.name, 'Lab Notes Grid');

  const renamed = await renameCustomTemplate(created.id, 'Physics Lab Grid');
  assert.equal(renamed.name, 'Physics Lab Grid');

  const duplicated = await duplicateCustomTemplate(created.id);
  assert.notEqual(duplicated.id, created.id);
  assert.equal(duplicated.name, 'Physics Lab Grid (Copy)');
  assert.equal((await listCustomTemplates()).length, 2);

  await assert.rejects(
    saveCustomTemplate({
      name: '',
      basePattern: 'ruled',
      lineSpacing: 24,
      columns: 1,
      margins: 'Normal',
      paperColor: '#ffffff',
      ruleLineColor: '#cbd5e1',
      showHeaderBand: false,
    }),
    /1 to 80 characters/,
  );

  // Backup round-trip with customPageTemplates
  const templates = await listCustomTemplates();
  const source: BackupSource = {
    workspace: { id: 'ws-1', name: 'Study', createdAt: 1, updatedAt: 2, isPinned: false, syncStatus: 'local', userId: null, deletedAt: null },
    folders: [],
    notebooks: [{ id: 'nb-1', workspaceId: 'ws-1', folderId: null, name: 'Physics', createdAt: 1, updatedAt: 2, order: 0, isExpanded: true, userId: null, defaultPageProperties: { ...DEFAULT_PAGE_PROPERTY_SET, template: toCustomTemplateId(created.id) } }],
    sections: [{ id: 'sec-1', notebookId: 'nb-1', name: 'Lab', createdAt: 1, updatedAt: 2, order: 0, isExpanded: true, userId: null }],
    pages: [{ id: 'page-1', notebookId: 'nb-1', sectionId: 'sec-1', title: 'Exp 1', createdAt: 1, updatedAt: 2, order: 0, userId: null }],
    canvases: [],
    pagePayloads: { 'page-1': { drawing: null, content: null } },
    canvasPayloads: {},
    customPageTemplates: templates,
  };
  const backup = buildWorkspaceBackup(source, 500);
  const parsed = parseWorkspaceBackup(serializeWorkspaceBackup(backup));
  assert.equal(parsed.customPageTemplates?.length, 2);
  const remapped = remapWorkspaceBackup(parsed);
  assert.equal(remapped.customPageTemplates?.length, 2);
  assert.equal(remapped.customPageTemplates?.[0].name, parsed.customPageTemplates?.[0].name);

  await deleteCustomTemplate(duplicated.id);
  await deleteCustomTemplate(created.id);
  assert.equal((await listCustomTemplates()).length, 0);

  const [schemaSource, createDialog, gallery, panel] = await Promise.all([
    readSource('src/database/schema.ts'),
    readSource('src/components/workspace/CreateDialog.tsx'),
    readSource('src/components/notebook/templates/TemplateGalleryModal.tsx'),
    readSource('src/components/notebook/NotebookToolPropertiesPanel.tsx'),
  ]);
  assert.match(schemaSource, /this\.version\(7\)\.stores\([\s\S]*customPageTemplates:\s*'id, name, updatedAt'/);
  assert.match(createDialog, /CustomTemplateBuilderModal/);
  assert.match(createDialog, /Create Custom Template/);
  assert.match(gallery, /My Templates/);
  assert.match(gallery, /CustomTemplateBuilderModal/);
  assert.match(panel, /My Templates/);
  assert.match(panel, /CustomTemplateBuilderModal/);
});
