import * as fs from 'fs';
import * as path from 'path';
import { ExternalProviderManager } from '../src/services/externalProviders';

describe('UniFi OS Studio UI & Providers Interactive Inspector (MAC-16 -> MAC-19)', () => {
  const publicDir = path.join(__dirname, '../public');
  const indexHtmlPath = path.join(publicDir, 'index.html');
  const componentsCssPath = path.join(publicDir, 'css/components.css');
  const providersViewPath = path.join(publicDir, 'js/providers-view.js');
  const subscriptionsViewPath = path.join(publicDir, 'js/subscriptions-view.js');
  const managementViewPath = path.join(publicDir, 'js/management-view.js');

  test('MAC-16: Zero undefined CSS tokens (--border-color, --bg-card, --color-primary, --text-main, --color-danger) & Sharp Compartment Frames', () => {
    const filesToCheck = [
      indexHtmlPath,
      componentsCssPath,
      providersViewPath,
      subscriptionsViewPath,
      managementViewPath
    ];

    const forbiddenTokens = [
      '--border-color',
      '--bg-card',
      '--color-primary',
      '--text-main',
      '--color-danger'
    ];

    for (const filePath of filesToCheck) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const token of forbiddenTokens) {
        expect(content.includes(token)).toBe(false);
      }
    }

    const componentsCss = fs.readFileSync(componentsCssPath, 'utf8');
    expect(componentsCss).toContain('.provider-card');
    expect(componentsCss).toContain('border: 1.5px solid var(--border-default)');
    expect(componentsCss).toContain('background: var(--bg-surface)');
    expect(componentsCss).toContain('.provider-card--enabled');
    expect(componentsCss).toContain('.provider-card--selected');
    expect(componentsCss).toContain('.provider-card-header');
    expect(componentsCss).toContain('.provider-endpoint-box');
    expect(componentsCss).toContain('.provider-model-chip');
    expect(componentsCss).toContain('.provider-card-footer');
  });

  test('MAC-17: Provider card 1-click interactive inspector & event bubbling guards', () => {
    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
    const providersJs = fs.readFileSync(providersViewPath, 'utf8');

    expect(indexHtml).toContain('id="provider-inspector-container"');
    expect(providersJs).toContain('selectAndManageProvider');
    expect(providersJs).toContain('onclick="selectAndManageProvider(');
    expect(providersJs).toContain('event.stopPropagation()');

    // Verify 4 sections inside inspector: Quick Actions, Inline Auth/Endpoint Edit, Interactive Model Chips Manager, cURL Preview
    expect(providersJs).toContain('testProviderFromInspector');
    expect(providersJs).toContain('scanModelsForInspector');
    expect(providersJs).toContain('saveProviderFromInspector');
    expect(providersJs).toContain('addModelToProvider');
    expect(providersJs).toContain('removeModelFromProvider');
    expect(providersJs).toContain('inspector-curl-preview');
  });

  test('MAC-18: API Key Data Integrity on Inline/Modal Save (masked or omitted key preserves stored API Key)', () => {
    const store = new Map<string, string>();
    const mockSqlite = {
      getSetting: (k: string, def: string) => (store.has(k) ? store.get(k)! : def),
      setSetting: (k: string, v: string) => store.set(k, v)
    };

    const originalApiKey = 'sk-live-secret-key-9988776655';
    ExternalProviderManager.updateProvider(mockSqlite, 'deepseek', {
      apiKey: originalApiKey,
      enabled: true
    });

    // Verify masked output hides secret
    const maskedList = ExternalProviderManager.getMaskedProviders(mockSqlite);
    const maskedDeepseek = maskedList.find((p) => p.id === 'deepseek');
    expect(maskedDeepseek).toBeDefined();
    expect(maskedDeepseek!.apiKey).toContain('••••');

    // 1. Update models without passing apiKey (like addModelToProvider / removeModelFromProvider)
    ExternalProviderManager.updateProvider(mockSqlite, 'deepseek', {
      models: ['deepseek-chat', 'deepseek-reasoner']
    });

    let stored = ExternalProviderManager.getProviders(mockSqlite).find((p) => p.id === 'deepseek');
    expect(stored!.apiKey).toBe(originalApiKey);
    expect(stored!.models).toEqual(['deepseek-chat', 'deepseek-reasoner']);

    // 2. Update URL passing masked apiKey from UI
    ExternalProviderManager.updateProvider(mockSqlite, 'deepseek', {
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: maskedDeepseek!.apiKey
    });

    stored = ExternalProviderManager.getProviders(mockSqlite).find((p) => p.id === 'deepseek');
    expect(stored!.apiKey).toBe(originalApiKey);
  });

  test('MAC-19: Synchronized Dark/Light Modal & Inspector Theme tokens', () => {
    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
    const modalIdx = indexHtml.indexOf('id="provider-config-modal"');
    expect(modalIdx).toBeGreaterThan(-1);

    const modalSection = indexHtml.slice(modalIdx, modalIdx + 3500);
    expect(modalSection).toContain('background: var(--bg-surface)');
    expect(modalSection).toContain('border: 1px solid var(--border-default)');
    expect(modalSection).toContain('color: var(--text-primary)');
  });

  test('MAC-20: Model Combos Bulk Add/Remove, Multi-Select Picker & Reorder controls', () => {
    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
    const mgmtJs = fs.readFileSync(managementViewPath, 'utf8');

    expect(indexHtml).toContain('id="modal-model-picker"');
    expect(indexHtml).toContain('id="model-picker-search"');
    expect(indexHtml).toContain('id="model-picker-paste"');
    expect(indexHtml).toContain('openModelPickerForEditModal()');
    expect(indexHtml).toContain('clearAllModelsInEditModal()');

    expect(mgmtJs).toContain('window.toggleComboBulkMode');
    expect(mgmtJs).toContain('window.bulkRemoveComboModels');
    expect(mgmtJs).toContain('window.openModelPicker');
    expect(mgmtJs).toContain('window.moveModelInEditModal');
    expect(mgmtJs).toContain('parsePastedModelList');
  });
});
