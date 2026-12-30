# email-text-tools

Email text tools

Ships ES module and CommonJS builds with type declarations, Node.js 22.22.2, 24.15.0 or newer:

```js
import { mimeHtml, textToHtml } from '@postalsys/email-text-tools';
// or
const { mimeHtml, textToHtml } = require('@postalsys/email-text-tools');
```

`require()` loads `mimeHtml` (and with it jsdom) only on first access; an ES module import loads it up front. `htmlToMarkdown()` converts sanitized HTML to Markdown, see [Markdown rendering](#markdown-rendering).

`INLINE_STYLE_BLOCK` is the `<style>` block `mimeHtml()` prepends to a message that only has a text body (font and the colours of nested quotes), for a caller that converts text with `textToHtml()` itself and wants the same styling. Reading it does not load jsdom.

## mimeHtml sanitizer policy

`mimeHtml()` sanitizes with DOMPurify and additionally removes:

- elements: `title`, `link`, `meta`, `base`, `basefont`, `frame`, `iframe`, `frameset`, `template`, `script`, `noframes`, `noscript`, `object`, `embed`, `dialog`, `canvas`, `audio`, `video`, `applet`, and forms with their controls (`form`, `input`, `button`, `select`, `textarea`; their text content is kept)
- attributes: `action`, `formaction`, `popover`, `popovertarget`
- CSS rules whose selector uses `:is()`, `:where()`, `:has()` or a `:not()` containing another pseudo-class, and any `<style>` text beyond 256 KB per message
- CSS inlining altogether when the style text holds more than 5,000 selectors, or the product of the selectors and the elements exceeds 5,000,000 (inlining costs one selector match per element). The sanitized HTML is then returned with its `<style>` rules dropped and `data-css-inlining="skipped"` on the wrapper `<div>`
- a `style` attribute that still names a forbidden property after the CSSOM has filtered it, which means the CSSOM could not parse that declaration: the attribute is reduced to the declarations it did parse, or removed
- SVG and MathML (DOMPurify runs with the `html` profile only): the namespace confusion between the three is where most sanitizer bypasses have come from, and mail has no use for either
- `width`, `min-width`, `max-width`, `height`, `min-height` and `max-height` from the body's own style, which would otherwise size the container the host gave the message

The output is two wrappers: an outer `<div style="overflow: auto; contain: paint;">` that is never given anything else, and inside it a `<section>` carrying the sanitized styles of the message body (a `<section>`, because an `<li>` or `<dd>` in the message would otherwise close one of the page it is shown in). Everything the body does (its margins, a `display: contents`, a box-shadow) is clipped by the outer element. `position` is forbidden on every element because it is the one property that escapes an overflow clip, and the paint containment makes the outer element the containing block of a fixed or absolute descendant in case one slips through. Every `a` and `area` gets `target="_blank" rel="noopener noreferrer"`, whatever `rel` it came with.

Markup without a `<style>` start tag is sanitized once; the first pass exists to find and filter the stylesheets before they are inlined.

Input nested more than about 1000 elements deep, input that would create more than 50,000 elements or 4 MB of attribute text, and input the parser cannot process is rendered as escaped plain text instead of throwing. `inlineHtml()` applies the same depth limit to the quoted message and to the new content, and quotes escaped text instead when it is exceeded.

## Markdown rendering

`htmlToMarkdown(html)` converts sanitized HTML, the output of `mimeHtml()`, to Markdown for readers that are programs: an integration that stores the body, or a language model that reads it. It does not sanitize, so it must never be handed raw message HTML to make it safe.

```js
const { mimeHtml, htmlToMarkdown } = require('@postalsys/email-text-tools');
const markdown = htmlToMarkdown(mimeHtml({ html, text }));
```

It does not load jsdom. The rules below are the specification of the output; a change to any of them is a change to the output that callers see.

**Text never becomes structure.** Every character of message text that could start Markdown syntax is escaped: `\`, `` ` ``, `*`, `[`, `]`, `<`, `>`, `|`, `~`, an `_` that is not between two letters or digits, an `&` that would read as a character reference, and a `!` at the end of a run of text (it would make a link that follows an image). A line of text that would start a heading (`#`), a list item (`-`, `+`, `1.`), or a rule or setext underline (a line of `-` or `=`) is escaped at its start. Structure in the output comes only from elements in the HTML.

**Hidden content.** An element with the `hidden` attribute, `display: none` or a zero `opacity` in its own style is left out with everything inside it. Text under a zero `font-size` or `visibility: hidden` / `collapse` is left out unless an element closer to it declares a size or visibility of its own (layout tables set a zero font size on a cell and give the content inside a real one). `mimeHtml()` has inlined the style sheets by then; text hidden any other way stays. Zero width characters and the soft hyphen are removed.

**Elements.**

- `h1` to `h6`: `#` to `######` and the heading text on one line.
- `p` and other blocks: paragraphs, separated by a blank line. A `div` holding only inline content is one line, which is how Gmail and Outlook on the web write a message; an empty one (`<div><br></div>`) is a blank line. `br` is a line break.
- `b`, `strong`: `**`. `i`, `em`, `cite`, `dfn`: `*`. `s`, `strike`, `del`: `~~`. Whitespace at either end stays outside the markers.
- `code`, `kbd`, `samp`, `tt`: a code span in single backticks. Code that holds a backtick or a `|` is written as escaped text instead, because either could end the span early (a neighbouring span's backtick joins the next fence; GFM splits table cells on `|` before it reads code). `pre`: a fenced code block with at least three backticks and one more than the longest run inside; its text is kept as it is.
- `ul`, `ol` (with `start`), `menu`, `dir`: `- ` and `1. ` items. Content after the first line, and nested lists, are indented to the item text. A list nested in an item keeps the list tight.
- `blockquote`: `> ` before every line, nested quotes adding a level. From 20 levels down no further markers are added.
- `hr`: `---`.
- `table`: a Markdown table when it holds data (at least two rows and two columns, at most 50 columns and 2,000 cells, no block element inside a cell, and no `role="presentation"` or `role="none"`); the first row is the header and `colspan` adds empty cells. Any other table, which is most tables in mail, is read as the blocks inside its cells, row by row.
- `details` and `summary`: the summary as a paragraph, then the content. The collapsed thread marker EmailEngine puts around quoted history is therefore shown open.
- `a`: `[text](url)` for `http:`, `https:` and `mailto:` targets, `<url>` when the text is the address or there is no text. Any other target (`javascript:`, `#anchor`, `ftp:`) leaves the text only.
- `img`: `![alt](src)` for `http:`, `https:` and `cid:` sources, the alt text alone for any other source, and nothing for an image of one pixel or less in either dimension (a tracking pixel).
- Whitespace in destinations and `(`, `)`, `<`, `>`, `\` are percent-encoded, so nothing in an address can end the link early.
- Inline elements wrapped around blocks (a `span` or `font` around a whole section) are read as if they were not there. Elements whose content is never shown as text (`head`, `script`, `style`, `template`, `svg`, `math`, media and embeds) are left out.

**Output.** `\n` line endings, no trailing whitespace outside code blocks, at most one blank line in a row, no leading or trailing blank lines, Unicode NFC. Empty input gives an empty string. The same HTML always gives the same Markdown.

**Hostile input.** Input nested more than about 1000 elements deep is converted to plain text with its tags removed, escaped the same way. The function never throws on markup. Time is linear in the input: about 2.5 ms for 50 KB of sanitized HTML and 60 ms for 1 MB (see `docs/PERFORMANCE.md`).

## Reply and forward headers

`inlineHtml()` and `inlineText()` quote a message under new content, the way a mail client does when replying or forwarding. The lines they add (the "On ... wrote:" line of a reply, the header block of a forward) are written in the language of the `locale` option:

```js
inlineText('reply', 'Tack!', message, { locale: 'sv', tz: 'Europe/Stockholm' });
// Tack!
//
// > Den mån 16 nov. 2026 kl. 10:45 skrev Jane Doe <jane@example.com>:
// > ...
```

The action is `reply`, `reply-all` (the same as `reply`) or `forward`. `tz` is an IANA time zone and defaults to the time zone of the host; an unknown one is read as UTC.

**Languages.** There is one entry per language, picked by the language part of the tag, so `sv-SE` and `sv_FI` are both `sv`; a region, a script and Unicode extensions (calendar, numbering system, hour cycle) are otherwise ignored. Two languages have a second entry: `en-GB` (the same words, day-first dates on a 24-hour clock) and Traditional Chinese (`zh-Hant`, also chosen for `zh-TW`, `zh-HK` and `zh-MO`; an explicit script wins over the region). `no` is read as `nb`. The 55 entries:

`af` `ar` `az` `be` `bg` `bs` `ca` `cs` `cy` `da` `de` `el` `en` `en-GB` `eo` `es` `et` `eu` `fi` `fr` `fy` `ga` `gl` `he` `hr` `hu` `hy` `id` `is` `it` `ja` `ka` `kk` `ko` `lt` `lv` `mk` `ms` `nb` `nl` `nn` `pl` `pt` `ro` `ru` `sk` `sl` `sq` `sr` `sv` `tr` `uk` `vi` `zh` `zh-Hant`

Any other locale, a malformed one included, is written in English. That covers the official languages of the EU except Maltese, which is left out until a native speaker has reviewed it, and it leaves out Persian and Thai, whose dates belong to calendars of their own. Portuguese uses European wording, Serbian is Cyrillic. The translations were written for this library and compared against the wording of other mail clients, not reviewed by native speakers one by one: corrections are welcome, the table is `src/lib/inline-locales.ts`.

**Dates.** A date is written the way the language writes it (`mån 16 nov. 2026`, `2026年11月16日(月)`), always in the Gregorian calendar with Latin digits. The patterns come from a table generated from Unicode CLDR data and shipped with the package (`UNICODE-LICENSE.txt` carries its license), not from the `Intl` of the running Node.js, so the output is the same on a Node.js build without full ICU data, such as a single-file binary built with `@yao-pkg/pkg`, where `Intl` only knows English. `lib/format-date` formats a date the same way on its own.

A message without a date, or with one that can not be read as a date, gets a reply line without it (`Jane Doe wrote:`); a forward keeps the text of an unreadable date in its Date header.

**Right-to-left.** Arabic and Hebrew headers are marked `dir="rtl"` in HTML, and the names, addresses and dates put into them are isolated (`<bdi>` in HTML, the Unicode isolate characters U+2068 and U+2069 in plain text) so that a Latin name does not reorder the sentence around it. The quoted message itself is left as it is.

**Changed in 3.1.** Until 3.0 the words were always English and only the date followed the locale, and only where the Node.js build had the ICU data for it. A caller that already passes a `locale` therefore gets translated headers after upgrading. A regional tag no longer changes the date format (`de-CH` and `en-AU` are formatted like `de` and `en`; `en-GB` keeps its own), and a locale without an entry gets an English date where a full-ICU Node.js used to format it in that language. Default and `en` output is unchanged.
