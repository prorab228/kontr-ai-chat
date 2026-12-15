import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { formatAssistantText } from '../src/ui/ChatPanel.js';
import { mergeProviders, parseArguments } from '../src/providers/AiClient.js';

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

test('parseArguments: валидный JSON и пустые аргументы', () => {
    assert.deepEqual(parseArguments('{"a":1}'), { a: 1 });
    assert.deepEqual(parseArguments('', 'set_blocks', 'tool_calls'), {});
});

test('parseArguments: потерянные закрывающие скобки восстанавливаются', () => {
    const broken = '{"state":{"blocks":{"languageVersion":0,"blocks":[{"type":"arduino_setup","inputs":{"SETUP_CODE":{"block":{"type":"serial_begin"}},{"type":"arduino_loop"}]},"variables":[]}}';
    assert.throws(() => JSON.parse(broken));
    const args = parseArguments(broken, 'set_blocks', 'tool_calls');
    assert.deepEqual(args.state.blocks.blocks.map((block) => block.type), ['arduino_setup', 'arduino_loop']);
});

test('parseArguments: обрыв по лимиту токенов не восстанавливается', () => {
    assert.throws(
        () => parseArguments('{"state":', 'set_blocks', 'length'),
        /лимит токенов/
    );
});

test('parseArguments: невалидный JSON даёт ошибку с именем инструмента', () => {
    assert.throws(
        () => parseArguments('[]', 'set_blocks', 'tool_calls'),
        (error) => /невалидный JSON/.test(error.message) && /set_blocks/.test(error.message)
    );
});
