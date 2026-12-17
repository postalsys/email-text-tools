#!/usr/bin/env node
'use strict';

// htmlToMarkdown() over generated messages of four sizes, after mimeHtml() as callers run it. Reports
// the median and the 99th percentile per size band, and the Markdown size as a share of the
// sanitized HTML. Run after a build: node benchmark/markdown-benchmark.cjs

const mimeHtml = require('@postalsys/email-text-tools/lib/mime-html');
const htmlToMarkdown = require('@postalsys/email-text-tools/lib/html-to-markdown');

// A newsletter-like body: layout tables, a style sheet, headings, links, images and a data table,
// repeated until the sanitized HTML reaches the target size
function message(targetBytes) {
    const section = i => `
        <table role="presentation" width="100%"><tr><td class="pad" style="font-size:0">
            <div class="col"><h2 class="h">Section ${i}</h2>
            <p class="p">Lorem ipsum <b>dolor</b> sit amet, <a href="https://example.com/${i}?utm_source=x">consectetur</a> adipiscing elit,
            sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>
            <img src="https://cdn.example.com/${i}.png" alt="Picture ${i}" width="300">
            <ul><li>first point</li><li>second <i>point</i></li></ul></div>
        </td></tr></table>
        <table><tr><th>Item</th><th>Price</th></tr><tr><td>Tea ${i}</td><td>3</td></tr><tr><td>Cake</td><td>4</td></tr></table>`;
    let body = '';
    let i = 0;
    while (body.length < targetBytes) {
        body += section(i++);
    }
    return `<html><head><style>.h{color:#333;font-family:Arial}.p{line-height:1.5;font-size:14px}.col{display:inline-block;width:100%}.pad{padding:8px}</style></head>
        <body><div style="display:none">preview text</div>${body}</body></html>`;
}

function percentile(sorted, p) {
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

const bands = [
    ['5 KB', 5 * 1024, 400],
    ['50 KB', 50 * 1024, 200],
    ['500 KB', 500 * 1024, 40],
    ['1 MB', 1024 * 1024, 20]
];

console.log('htmlToMarkdown benchmark (sanitized HTML in, Markdown out)\n');
console.log('| Input | Sanitized HTML | Markdown | p50 | p99 |');
console.log('| --- | --- | --- | --- | --- |');
for (const [label, size, iterations] of bands) {
    const html = mimeHtml({ html: message(size) });
    for (let i = 0; i < 5; i++) {
        htmlToMarkdown(html);
    }
    const times = [];
    let markdown = '';
    for (let i = 0; i < iterations; i++) {
        const start = process.hrtime.bigint();
        markdown = htmlToMarkdown(html);
        times.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    times.sort((a, b) => a - b);
    console.log(
        `| ${label} | ${(html.length / 1024).toFixed(0)} KB | ${(markdown.length / 1024).toFixed(0)} KB (${((markdown.length / html.length) * 100).toFixed(0)}%) | ${percentile(times, 0.5).toFixed(2)} ms | ${percentile(times, 0.99).toFixed(2)} ms |`
    );
}
