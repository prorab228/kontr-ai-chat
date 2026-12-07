import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { formatAssistantText } from '../src/ui/ChatPanel.js';
import { mergeProviders } from '../src/providers/AiClient.js';

test('formatAssistantText: блок кода с языком и копированием', () => {
    const html = formatAssistantText('```python\nprint("welcome to hell")\n```');
    assert.match(html, /class="ai-code-block"/);
    assert.match(html, /class="language-python"/);
    assert.match(html, /ai-code-copy/);
    assert.ok(html.includes('print("welcome to hell")'));
    assert.ok(!html.includes('```'));
});

test('formatAssistantText: HTML внутри кода экранируется', () => {
    const html = formatAssistantText('```html\n<script>alert(1)</script>\n```');
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(!html.includes('<script>'));
});

test('formatAssistantText: незакрытый блок не теряется', () => {
    const html = formatAssistantText('```\nline 1\nline 2');
    assert.ok(html.includes('line 1'));
    assert.ok(html.includes('line 2'));
});

test('mergeProviders: провайдеры хоста идут первыми и переопределяют каталог', () => {
    const merged = mergeProviders([
        { id: 'deepseek', label: 'DeepSeek', baseUrl: 'a' },
        { id: 'openai', label: 'OpenAI', baseUrl: 'b' }
    ], [
        { id: 'kontrcad', label: 'API КонтрCAD', baseUrl: 'c' },
        { id: 'openai', label: 'OpenAI (host)', baseUrl: 'd' }
    ]);

    assert.deepEqual(merged.map((provider) => provider.id), ['kontrcad', 'deepseek', 'openai']);
    assert.equal(merged.find((provider) => provider.id === 'openai').label, 'OpenAI (host)');
    assert.equal(merged.find((provider) => provider.id === 'kontrcad').baseUrl, 'c');
});

test('публичный каталог не содержит приватного kontrcad', () => {
    const catalog = JSON.parse(fs.readFileSync(new URL('../src/providers/providers.json', import.meta.url), 'utf8'));
    assert.ok(!catalog.providers.some((provider) => provider.id === 'kontrcad'));
});
