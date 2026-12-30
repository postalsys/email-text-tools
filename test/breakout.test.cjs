'use strict';

// Received markup that tries to get out of the place it is rendered in: out of the web-safe wrapper,
// past the style filter, out of Markdown code, or past the limits on what the parser may build.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('../dist/vendor/jsdom.cjs');

const mimeHtml = require('@postalsys/email-text-tools/lib/mime-html');
const htmlToMarkdown = require('@postalsys/email-text-tools/lib/html-to-markdown');

const FALLBACK = '<div style="overflow: auto;"><div style="white-space: pre-wrap;">';

// The page as a browser reads it once the rendered message is joined into it
const page = (before, html, after) => new JSDOM(before + html + after).window.document;

describe('the wrapper around a message', () => {
    for (const forbidden of ['form', 'button', 'object']) {
        for (const item of ['li', 'dd']) {
            it(`holds an unwrapped ${forbidden} between two ${item} elements`, () => {
                const html = `<${item}><div><div><div><${forbidden}><${item}>x</${item}></${forbidden}></div></div></div></${item}><p id="esc">out</p>`;
                const document = page('<main><div id="box">', mimeHtml({ html }), '</div></main>');
                assert.equal(document.querySelector('main').children.length, 1);
                const box = document.getElementById('box');
                assert.equal(box.children.length, 1);
                assert.equal(box.firstElementChild.children.length, 1);
                assert.ok(box.firstElementChild.firstElementChild.contains(document.getElementById('esc')));
            });
        }
    }

    it('holds a bare list item when the page shows the message in a list', () => {
        for (const [open, item, close] of [
            ['<ul><li>', 'li', '</li></ul>'],
            ['<dl><dd>', 'dd', '</dd></dl>']
        ]) {
            const document = page(open, mimeHtml({ html: `<${item}>x</${item}><p id="esc">out</p>` }), close);
            assert.ok(document.querySelector('section').contains(document.getElementById('esc')), item);
        }
    });

    it('keeps an ordinary message as it is', () => {
        const html = '<ul><li>a</li><li><p>b</p></li></ul><table><tbody><tr><td>c</td></tr></tbody></table>';
        assert.equal(mimeHtml({ html }), `<div style="overflow: auto; contain: paint;"><section>${html}</section></div>`);
    });
});

describe('CSS escapes in a style', () => {
    const styleOf = html => /<p id="esc"([^>]*)>/.exec(mimeHtml({ html }))[1];
    const names = [
        'p\\osition',
        'p\\6f sition',
        'p\\\\osition',
        'p\\5cosition',
        'p\\5c osition',
        'p\\5c 6fsition',
        'p\\\\6f sition',
        '\\\\70osition',
        'z\\\\oom',
        'a\\\\ll'
    ];
    for (const name of names) {
        it(`${name} leaves no escape and no forbidden property`, () => {
            for (const html of [
                `<p id="esc" style="${name}:fixed;color:red">x</p>`,
                `<html><head><style>#esc{${name}:fixed;color:red}</style></head><body><p id="esc">x</p></body></html>`
            ]) {
                const style = styleOf(html);
                assert.ok(!style.includes('\\'), style);
                assert.doesNotMatch(style, /(position|zoom|\ball)\s*:/);
            }
        });
    }

    it('keeps the other declarations of the element', () => {
        assert.match(styleOf('<p id="esc" style="c\\6flor:red;p\\\\osition:fixed;top:0">x</p>'), /color: ?red/);
    });
});

describe('the size of the tree a message creates', () => {
    const unclosed = count => Array.from({ length: count }, (_, i) => `<b a=${i.toString(36)}>`).join('');
    const paragraphs = count => '<p>x'.repeat(count);
    const hostile = {
        'formatting elements reopened in every paragraph': `<p>${unclosed(300)}${paragraphs(1500)}`,
        'the same inside noscript': `<noscript><p>${unclosed(300)}${paragraphs(1500)}</noscript>`,
        'end tags hidden in an attribute': `<p>${unclosed(300)}<p title=">${'</b>'.repeat(300)}">x${paragraphs(1500)}`,
        'depth hidden behind comments': `${'<b><!-- ></b> -->'.repeat(1500)}x`,
        'a long attribute repeated': `<p><b title="${'t'.repeat(100 * 1024)}">${paragraphs(100)}`
    };
    for (const [name, html] of Object.entries(hostile)) {
        it(`${name} is shown as text`, async () => {
            for (const out of [mimeHtml({ html }), await mimeHtml.async({ html })]) {
                assert.ok(out.startsWith(FALLBACK), out.slice(0, 120));
                assert.ok(out.length < html.length * 8);
            }
        });
    }

    it('a large newsletter is still rendered', () => {
        const row = '<tr><td style="padding:4px"><a href="https://example.com/">item</a></td><td><img src="https://example.com/a.png"></td></tr>';
        const out = mimeHtml({ html: `<table><tbody>${row.repeat(3000)}</tbody></table>` });
        assert.ok(!out.startsWith(FALLBACK));
        assert.equal(out.match(/<tr>/g).length, 3000);
    });
});

describe('message text in Markdown code', () => {
    // U+1FEF is a character of its own that Unicode NFC turns into a backtick
    const varia = '\u1fef';
    const payload = '&lt;img src=x onerror="probe()"&gt;';

    // Markdown with its code spans, fenced blocks and escaped characters taken out: what is left is live
    const live = markdown =>
        markdown
            .replace(/^(`{3,})\n[^]*?\n\1$/gm, '')
            .replace(/\\[^\n]/g, '')
            .replace(/(?<!`)(`+)(?!`)[^`\n]*(?<!`)\1(?!`)/g, '');

    it('a character that becomes a backtick does not end a code span or a fence', () => {
        for (const html of [
            `<p><code>x${varia}${payload}</code></p>`,
            `<p>${varia}<code>${payload}</code></p>`,
            `<pre>a\n${varia.repeat(3)}\n\n${payload}</pre>`
        ]) {
            const markdown = htmlToMarkdown(html);
            assert.doesNotMatch(live(markdown), /<img/, markdown);
        }
    });

    it('code nested deeper than the list limit is written as escaped text', () => {
        const nest = (depth, inner) => '<ul><li>'.repeat(depth) + inner + '</li></ul>'.repeat(depth);
        const code = `<pre>a\n\n${payload}</pre>`;
        assert.match(htmlToMarkdown(nest(21, code)), /\\<img/);
        const held = htmlToMarkdown(nest(20, code));
        assert.match(held, /```\n/);
        assert.doesNotMatch(held, /\\<img/);
        assert.match(htmlToMarkdown(code), /^```\na\n\n<img/);
    });

    it('an address can not hold a backtick or a pipe', () => {
        const markdown = htmlToMarkdown(
            `<table><tr><td>h1</td><td>h2</td></tr><tr><td><a href="https://e.example/|a\`${varia}">t</a><code>${payload}</code></td><td>z</td></tr></table>`
        );
        assert.match(markdown, /\(https:\/\/e\.example\/%7Ca%60%60\)/);
        assert.doesNotMatch(live(markdown), /<img/);
    });
});
