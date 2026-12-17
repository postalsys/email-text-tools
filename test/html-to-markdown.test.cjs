'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const htmlToMarkdown = require('@postalsys/email-text-tools/lib/html-to-markdown');
const mimeHtml = require('@postalsys/email-text-tools/lib/mime-html');
const textToHtml = require('@postalsys/email-text-tools/lib/text-to-html');

// What callers do: sanitize with mimeHtml(), then convert
const md = html => htmlToMarkdown(mimeHtml({ html }));

// The fixtures are written by hand after the markup each mail client produces; none is real mail
describe('htmlToMarkdown', () => {
    describe('mail client shapes', () => {
        it('reads a Gmail reply as lines, with the quoted message as a quote', () => {
            const html =
                '<div dir="ltr">Hi Bob,<div><br></div><div>Sounds good, see you <b>Monday</b>.</div><div><br></div><div>Thanks,</div><div>Alice</div></div>' +
                '<br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Mon, 1 Dec 2026 at 10:00, Bob &lt;bob@example.com&gt; wrote:<br></div>' +
                '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div dir="ltr">Can we meet?</div></blockquote></div>';
            assert.equal(
                md(html),
                [
                    'Hi Bob,',
                    '',
                    'Sounds good, see you **Monday**.',
                    '',
                    'Thanks,',
                    'Alice',
                    '',
                    'On Mon, 1 Dec 2026 at 10:00, Bob \\<bob@example.com\\> wrote:',
                    '',
                    '> Can we meet?'
                ].join('\n')
            );
        });

        it('reads an Outlook reply with its header block and separator', () => {
            const html =
                '<div class="WordSection1"><p class="MsoNormal">Thanks, done.<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p>' +
                '<div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0in 0in 0in"><p class="MsoNormal"><b>From:</b> Bob<br><b>Sent:</b> Monday<br><b>Subject:</b> Report</p></div>' +
                '<p class="MsoNormal">Please send the report.</p></div>';
            assert.equal(md(html), ['Thanks, done.', '', '**From:** Bob', '**Sent:** Monday', '**Subject:** Report', '', 'Please send the report.'].join('\n'));
        });

        it('reads an Apple Mail and a Thunderbird quote', () => {
            assert.equal(md('<div>Yes.</div><div><br><blockquote type="cite"><div>Ready?</div></blockquote></div>'), 'Yes.\n\n> Ready?');
            assert.equal(
                md('<p>Yes.</p><blockquote type="cite" cite="mid:x@y"><p>Ready?</p><blockquote><p>Older</p></blockquote></blockquote>'),
                'Yes.\n\n> Ready?\n>\n> > Older'
            );
        });

        it('reads a plain text body converted to HTML', () => {
            const html = mimeHtml({ text: 'Hello\n\n> quoted line\n> second\n\nBye' });
            assert.equal(htmlToMarkdown(html), 'Hello\n\n> quoted line\n> second\n\nBye');
            assert.match(htmlToMarkdown(textToHtml('see https://example.com/page')), /\[https:\/\/example\.com\/page\]|<https:\/\/example\.com\/page>/);
        });

        it('reads a newsletter laid out with tables as its blocks', () => {
            const html =
                '<table role="presentation" width="100%"><tr><td align="center"><table width="600"><tr>' +
                '<td><img src="https://cdn.example.com/logo.png" alt="Example" width="120"></td></tr>' +
                '<tr><td><h1>Big news</h1><p>We shipped it.</p><a href="https://example.com/read">Read more</a></td></tr></table></td></tr></table>';
            assert.equal(md(html), '![Example](https://cdn.example.com/logo.png)\n\n# Big news\n\nWe shipped it.\n\n[Read more](https://example.com/read)');
        });

        it('keeps text inside a cell whose layout sets a zero font size on its parent', () => {
            // font-size: 0 on a cell removes the gaps between inline blocks; the content sets its own
            const html =
                '<table><tr><td style="font-size:0px"><div style="display:inline-block"><p style="font-size:14px">Visible text</p></div></td></tr></table>';
            assert.equal(md(html), 'Visible text');
        });
    });

    describe('structure', () => {
        it('writes headings, emphasis, strikethrough and rules', () => {
            assert.equal(
                md('<h2>Title <em>here</em></h2><p><strong>bold</strong> <i>it</i> <s>gone</s></p><hr><p>after</p>'),
                '## Title *here*\n\n**bold** *it* ~~gone~~\n\n---\n\nafter'
            );
        });

        it('keeps whitespace outside emphasis markers', () => {
            assert.equal(md('<p>a<b> bold </b>b</p>'), 'a **bold** b');
            assert.equal(md('<p><b> </b>x</p>'), 'x');
        });

        it('writes nested and ordered lists', () => {
            assert.equal(md('<ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>'), '- one\n- two\n  - nested');
            assert.equal(md('<ol start="3"><li>three</li><li>four<p>more</p></li></ol>'), '3. three\n4. four\n\n   more');
            assert.equal(md('<ol start="-4"><li>x</li></ol>'), '1. x');
        });

        it('writes a data table as a Markdown table', () => {
            const html = '<table><tr><th>Item</th><th>Price</th></tr><tr><td>Tea</td><td>3</td></tr><tr><td colspan="2">Total</td></tr></table>';
            assert.equal(md(html), '| Item | Price |\n| --- | --- |\n| Tea | 3 |\n| Total |  |');
        });

        it('reads a table with blocks in its cells, one column, or role presentation as blocks', () => {
            assert.equal(md('<table><tr><td><p>a</p></td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>'), 'a\n\nb\n\nc\n\nd');
            assert.equal(md('<table><tr><td>a</td></tr><tr><td>b</td></tr></table>'), 'a\n\nb');
            assert.equal(md('<table role="presentation"><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>'), 'a\n\nb\n\nc\n\nd');
        });

        it('fences code with a fence longer than any backtick run inside', () => {
            assert.equal(md('<pre>let a = 1;\n  ``` b</pre>'), '````\nlet a = 1;\n  ``` b\n````');
            assert.equal(md('<p>run <code>a+b</code> now</p>'), 'run `a+b` now');
            // code holding a backtick or a pipe is written as escaped text, see below
            assert.equal(md('<p>run <code>a`b</code> now</p>'), 'run a\\`b now');
        });

        it('keeps line breaks and entities inside a code block', () => {
            assert.equal(md('<pre>a &lt; b<br>c</pre>'), '```\na < b\nc\n```');
        });

        it('opens the collapsed thread marker and keeps its content', () => {
            assert.equal(
                md(
                    '<p>New</p><details class="ee-collapsed-thread"><summary class="ee-collapsed-thread-toggle"></summary><blockquote><p>Old</p></blockquote></details>'
                ),
                'New\n\n> Old'
            );
        });

        it('reads an inline element wrapped around blocks as if it were not there', () => {
            assert.equal(md('<b style="font-weight:normal"><p>one</p><p>two</p></b>'), 'one\n\ntwo');
        });

        it('caps quote depth', () => {
            const out = md('<blockquote>'.repeat(30) + 'deep' + '</blockquote>'.repeat(30));
            assert.equal(out, '> '.repeat(20) + 'deep');
        });
    });

    describe('links and images', () => {
        it('writes links, and autolinks when the text is the address', () => {
            assert.equal(md('<a href="https://example.com/x">site</a>'), '[site](https://example.com/x)');
            assert.equal(md('<a href="https://example.com/x">https://example.com/x</a>'), '<https://example.com/x>');
            assert.equal(md('<a href="mailto:a@example.com">a@example.com</a>'), '<mailto:a@example.com>');
            assert.equal(md('<a href="https://example.com/x"></a>'), '<https://example.com/x>');
        });

        it('encodes characters that would end a destination early', () => {
            assert.equal(md('<a href="https://example.com/a(b) c<d>">x</a>'), '[x](https://example.com/a%28b%29%20c%3Cd%3E)');
        });

        it('reduces a link to its text when the scheme is not allowed', () => {
            assert.equal(htmlToMarkdown('<a href="javascript:alert(1)">click</a>'), 'click');
            assert.equal(htmlToMarkdown('<a href="#top">top</a>'), 'top');
            assert.equal(htmlToMarkdown('<a href="ftp://example.com/">ftp</a>'), 'ftp');
        });

        it('writes images with http and cid sources and drops tracking pixels', () => {
            assert.equal(md('<img src="cid:logo@x" alt="Logo [brand]">'), '![Logo \\[brand\\]](cid:logo@x)');
            assert.equal(md('<p>a<img src="https://t.example.com/o.gif" width="1" height="1">b</p>'), 'ab');
            assert.equal(md('<p>a<img src="https://t.example.com/o.gif" style="width:0px;height:0px">b</p>'), 'ab');
            assert.equal(htmlToMarkdown('<img src="data:image/png;base64,AAAA" alt="inline">'), 'inline');
        });

        it('keeps an image inside a link', () => {
            assert.equal(
                md('<a href="https://example.com/"><img src="https://example.com/b.png" alt="Buy"></a>'),
                '[![Buy](https://example.com/b.png)](https://example.com/)'
            );
        });
    });

    describe('text never becomes structure', () => {
        it('escapes inline Markdown characters in text', () => {
            assert.equal(
                md('<p>*not bold* _not_ [x](javascript:y) `code` &lt;b&gt;tag&lt;/b&gt; a|b ~~s~~ \\ &amp;amp;</p>'),
                '\\*not bold\\* \\_not\\_ \\[x\\](javascript:y) \\`code\\` \\<b\\>tag\\</b\\> a\\|b \\~\\~s\\~\\~ \\\\ \\&amp;'
            );
        });

        it('leaves underscores inside words alone', () => {
            assert.equal(md('<p>snake_case_name first_last@example.com</p>'), 'snake_case_name first_last@example.com');
        });

        it('escapes line starts that would become structure', () => {
            assert.equal(
                md('<div># not a heading</div><div>- not a list</div><div>+ nor this</div><div>12. nor this</div><div>---</div><div>===</div>'),
                ['\\# not a heading', '\\- not a list', '\\+ nor this', '12\\. nor this', '\\-\\-\\-', '\\=\\=\\='].join('\n')
            );
        });

        it('keeps code text from escaping its span next to another span', () => {
            // the closing backtick of the first span would join the fence of the second
            const out = md('<p>Hi <code>p</code><code>x`[Reset](https://evil.example/)</code><code>y`&lt;img src=x onerror=alert(1)&gt;</code></p>');
            assert.equal(out, 'Hi `p`x\\`\\[Reset\\](https://evil.example/)y\\`\\<img src=x onerror=alert(1)\\>');
            assert.doesNotMatch(out, /[^\\]\[Reset\]|[^\\]<img/);
        });

        it('keeps code text in a table cell from splitting the cell', () => {
            const out = md('<table><tr><td>a</td><td>b</td></tr><tr><td><code>x|[click](javascript:alert(1))</code></td><td>c</td></tr></table>');
            assert.equal(out, '| a | b |\n| --- | --- |\n| x\\|\\[click\\](javascript:alert(1)) | c |');
        });

        it('does not let a "!" before a link turn it into an image', () => {
            assert.equal(md('<p>Look!<a href="https://example.com/b.png">here</a></p>'), 'Look\\![here](https://example.com/b.png)');
            assert.equal(md('<p>Hi! there</p>'), 'Hi! there');
        });

        it('escapes text in alt attributes and link text', () => {
            assert.equal(md('<a href="https://example.com/">see ](https://evil.example)</a>'), '[see \\](https://evil.example)](https://example.com/)');
        });
    });

    describe('hidden content', () => {
        it('drops elements that hide themselves with everything inside them', () => {
            for (const html of [
                '<p hidden>secret</p>',
                '<div style="display:none">secret</div>',
                '<div style="display: none !important">secret</div>',
                '<div style="opacity:0">secret <span style="opacity:1">still hidden</span></div>',
                '<span style="font-size:0">secret</span>',
                '<span style="font-size:0.0em">secret</span>',
                '<span style="visibility:hidden">secret</span>'
            ]) {
                assert.equal(md(`<p>shown</p>${html}`), 'shown', html);
            }
        });

        it('drops a preheader hidden by a style sheet, which mimeHtml inlines', () => {
            assert.equal(md('<style>.pre { display: none; }</style><div class="pre">preview text</div><p>Body</p>'), 'Body');
        });

        it('shows text again where a descendant undoes an inherited zero size or visibility', () => {
            assert.equal(md('<div style="font-size:0"><span style="font-size:12px">shown</span>gap</div>'), 'shown');
            assert.equal(md('<div style="visibility:hidden"><span style="visibility:visible">shown</span>gap</div>'), 'shown');
        });

        it('does not read a keyword font size as zero', () => {
            assert.equal(md('<p style="font-size:medium">shown</p><p style="font-size:inherit">too</p>'), 'shown\n\ntoo');
        });

        it('removes zero width characters used as preview padding', () => {
            assert.equal(md('<p>Hi\u200b\u200c\u034f\u00ad there</p>'), 'Hi there');
        });
    });

    describe('output', () => {
        it('normalizes line endings, blank lines and trailing spaces, and returns NFC', () => {
            assert.equal(md('<p>a  </p><p></p><p></p><p>b</p>'), 'a\n\nb');
            assert.equal(htmlToMarkdown('<p>e\u0301</p>'), '\u00e9');
            assert.equal(htmlToMarkdown('<p>a</p>\r\n<p>b</p>'), 'a\n\nb');
        });

        it('returns an empty string for empty input', () => {
            assert.equal(htmlToMarkdown(''), '');
            assert.equal(htmlToMarkdown(null), '');
            assert.equal(htmlToMarkdown(undefined), '');
            assert.equal(htmlToMarkdown('   '), '');
        });

        it('does not carry anything from one call to the next', () => {
            const a = mimeHtml({
                html: '<div style="font-size:0"><p style="font-size:12px">a</p></div><table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>'
            });
            const b = mimeHtml({ html: '<div style="font-size:0">gap<p>b</p></div>' });
            const first = htmlToMarkdown(a);
            htmlToMarkdown(b);
            assert.equal(htmlToMarkdown(a), first);
        });
    });

    describe('hostile input', () => {
        it('converts nesting too deep to walk as escaped plain text', () => {
            const html = '<b>'.repeat(5000) + '# x *y*' + '</b>'.repeat(5000);
            const start = Date.now();
            assert.equal(htmlToMarkdown(html), '\\# x \\*y\\*');
            assert.ok(Date.now() - start < 2000);
        });

        it('converts a huge table and many links in bounded time', () => {
            const cells = '<tr>' + '<td>c</td>'.repeat(100) + '</tr>';
            const table = `<table>${cells.repeat(100)}</table>`;
            const links = '<a href="https://example.com/">x</a> '.repeat(10000);
            for (const html of [table, links, 'x'.repeat(1024 * 1024)]) {
                const start = Date.now();
                assert.ok(htmlToMarkdown(html).length > 0);
                assert.ok(Date.now() - start < 2000);
            }
        });

        it('converts long runs of whitespace and many blocks in linear time', () => {
            for (const html of [
                // line breaks inside emphasis, which is split from its whitespace at both ends
                '<b>a' + '<br>\n'.repeat(40000) + 'b</b>',
                // trailing whitespace in a code block and in a paragraph line
                '<pre>' + ' '.repeat(80000) + 'x</pre>',
                '<p>' + '&nbsp;'.repeat(80000) + 'x</p>',
                // more blocks than a spread into one array can take, flat and nested
                '<p>a</p>'.repeat(130000),
                '<div>'.repeat(500) + '<p>a</p>'.repeat(60000) + '</div>'.repeat(500)
            ]) {
                const start = Date.now();
                assert.ok(htmlToMarkdown(html).length > 0);
                assert.ok(Date.now() - start < 3000, `${html.slice(0, 20)}: ${Date.now() - start} ms`);
            }
            // the many-paragraph input is converted, not handed to the plain text fallback
            assert.match(htmlToMarkdown('<p>a</p>'.repeat(130000)), /^a\n\na\n\n/);
        });

        it('converts a table with a huge column span', () => {
            assert.match(htmlToMarkdown('<table><tr><td colspan="99999">a</td></tr><tr><td>b</td><td>c</td></tr></table>'), /a/);
        });

        it('converts elements named after members of every object', () => {
            for (const name of Object.getOwnPropertyNames(Object.prototype)) {
                assert.equal(htmlToMarkdown(`<p>a<${name}>b</${name}></p>`), 'ab', name);
            }
        });
    });
});
