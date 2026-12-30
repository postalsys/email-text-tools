import { parse, NodeType } from 'node-html-parser';
import type { HTMLElement, Node, TextNode } from 'node-html-parser';
import { MAX_NESTING_DEPTH, exceedsNestingDepth, fallbackText, renameObjectMemberTags } from './html-guard.js';

// Markdown from sanitized message HTML, for readers that are programs rather than people: an
// integration that stores the body, or a language model that reads it. The input is expected to be
// the output of mimeHtml(), so this module does not sanitize anything and must never be handed raw
// message HTML to make it safe. Its own promises are about the Markdown:
//
// - Text taken from the message can not become Markdown structure. Every character that could open
//   a link, an image, emphasis, code, a table cell, an HTML tag or an entity is escaped, and so is
//   every line start that could become a heading, a list item, a quote or a rule. Structure in the
//   output comes from elements in the HTML, never from the text inside them.
// - An element that hides itself (the hidden attribute, display none or zero opacity in its own
//   style) is left out with everything inside it. Text under a zero font size or hidden visibility
//   is left out unless a closer element declares its own. Text hidden in other ways stays:
//   mimeHtml() has already inlined the style sheets, and deciding visibility any further would mean
//   emulating a browser.
// - Links keep http, https and mailto targets; images keep http, https and cid sources. Anything
//   else is reduced to its text. Images of one pixel or less (tracking pixels) are dropped.
// - The result is deterministic: the same HTML always gives the same Markdown, with \n line
//   endings, no trailing spaces, no more than one blank line in a row, and Unicode NFC.
// - Input too deep to walk is converted to plain text instead (escaped the same way), so the
//   function never throws on hostile markup.
//
// The rules are listed in the README section "Markdown rendering"; keep the two in step.

/** Blockquotes deeper than this are written without further `>` markers */
const MAX_QUOTE_DEPTH = 20;
/** Lists deeper than this are written without further indentation */
const MAX_LIST_DEPTH = 20;
/** A table with more cells than this is written as blocks rather than a Markdown table */
const MAX_TABLE_CELLS = 2000;
/** A table with more columns than this is written as blocks rather than a Markdown table */
const MAX_TABLE_COLUMNS = 50;

// Elements that start a block of their own. Anything not listed is inline.
const BLOCK_TAGS = new Set(
    'address,article,aside,blockquote,body,caption,center,dd,details,dialog,dir,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hgroup,hr,html,li,main,menu,nav,ol,p,pre,section,summary,table,tbody,td,tfoot,th,thead,tr,ul'.split(
        ','
    )
);

const LIST_TAGS = new Set(['ul', 'ol', 'menu', 'dir']);

// Elements whose content is never shown as text
const SKIP_TAGS = new Set('audio,canvas,embed,head,iframe,map,math,noscript,object,script,style,svg,template,title,video'.split(','));

// Characters removed from text: zero width characters and the soft hyphen, which newsletters use to
// pad their preview text and which carry nothing a reader sees
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u206a-\u206f\u3164\ufeff\uffa0]/g;

// Whitespace an HTML renderer collapses. The no-break space is kept apart from it on purpose: a
// sender uses it to keep words together, which plain Markdown text keeps as well
const COLLAPSIBLE_SPACE = /[ \t\n\r\f]+/g;

// A zero length or number in any unit. At least one zero digit is required, so a keyword such as
// medium or inherit is never read as zero
const ZERO = /^[+]?(?:0+(?:\.0*)?|\.0+)(?:[a-z]+|%)?$/i;

// One pixel or less, in pixels or without a unit
const PIXEL_SIZE = /^\+?(?:0*1(?:\.0*)?|0+(?:\.\d*)?|0*\.\d+)\s*(?:px)?$/i;

// The style properties this module reads; a style naming none of them is not parsed at all
const READ_PROPERTIES = /display|opacity|font-size|visibility|width|height/i;
const NO_DECLARATIONS: ReadonlyMap<string, string> = new Map();

const LINK_SCHEMES = /^(?:https?:|mailto:)/i;
const IMAGE_SCHEMES = /^(?:https?:|cid:)/i;

// The opening of a list item, which tells a nested list apart from a paragraph inside an item
const LIST_ITEM_START = /^(?:- |\d+\. )/;

// [^<>] rather than [^>], so a "<" without a ">" does not make every later match scan to the end
const LINE_ENDING_TAG = /<(?:br|\/(?:p|div|li|tr|h[1-6]|blockquote|pre|table))\b[^<>]*>/gi;

interface Context {
    quoteDepth: number;
    listDepth: number;
}

interface TextVisibility {
    fontZero: boolean;
    invisible: boolean;
}

const VISIBLE_TEXT: TextVisibility = { fontZero: false, invisible: false };

type Element = HTMLElement;

function isElement(node: Node): node is Element {
    return node.nodeType === NodeType.ELEMENT_NODE;
}

function isText(node: Node): node is TextNode {
    return node.nodeType === NodeType.TEXT_NODE;
}

function tagOf(el: Element): string {
    return (el.rawTagName || '').toLowerCase();
}

// The text is put into NFC here, before anything looks at it: U+1FEF composes to a backtick, so text
// normalized after it has been escaped or fenced could end the code it stands in
function cleanText(text: string): string {
    return text.normalize('NFC').replace(INVISIBLE, '');
}

function oneLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

// Splits text into the whitespace at its start, its content, and the whitespace at its end. Done
// with trimStart() and trimEnd() rather than a regex: a lazy middle group rescans a long run of
// whitespace from every position in it, and a message can be thousands of line breaks long
function splitPad(text: string): [string, string, string] {
    const core = text.trim();
    if (!core) {
        return [text, '', ''];
    }
    const lead = text.length - text.trimStart().length;
    const trail = text.length - text.trimEnd().length;
    return [text.slice(0, lead), core, text.slice(text.length - trail)];
}

// Removes plain spaces at both ends of a line, in linear time for the same reason
function trimSpaces(line: string): string {
    let start = 0;
    let end = line.length;
    while (start < end && line.charCodeAt(start) === 32) {
        start++;
    }
    while (end > start && line.charCodeAt(end - 1) === 32) {
        end--;
    }
    return line.slice(start, end);
}

const ESCAPABLE = /[\\`*[\]<>|~_&!]/;
// An underscore between two letters or digits never opens emphasis, and escaping it would mangle
// every snake_case word and address in the message
const OPENING_UNDERSCORE = /(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu;

/** Escapes text so it reads as text and never as Markdown structure */
function escapeMarkdownText(text: string): string {
    if (!ESCAPABLE.test(text)) {
        return text;
    }
    return (
        text
            .replace(/[\\`*[\]<>|~]/g, '\\$&')
            .replace(OPENING_UNDERSCORE, '\\_')
            // an ampersand that would read as a character reference
            .replace(/&(?=#?[a-z0-9]+;)/gi, '\\&')
            // a "!" ending the text would make a link that follows it an image
            .replace(/!$/, '\\!')
    );
}

// What a line may not start with unescaped, because Markdown would read it as a heading, a list
// item, a quote, a rule or a setext underline. Applied to each line of a paragraph after it has
// been put together, when the start of a line is known
function escapeLineStart(line: string): string {
    return line
        .replace(/^(\s*)(#{1,6})(?=\s|$)/, '$1\\$2')
        .replace(/^(\s*)([-+])(?=\s|$)/, '$1\\$2')
        .replace(/^(\s*)(\d{1,9})([.)])(?=\s|$)/, '$1$2\\$3')
        .replace(/^(\s*)([=-]+)(\s*)$/, (_m, lead: string, run: string, trail: string) => lead + run.replace(/[=-]/g, '\\$&') + trail);
}

// A destination written so that nothing in it can end the link early or start a new construct. A
// backtick would pair with one in a later code span, and GFM splits table cells on a pipe first
function encodeUrl(url: string): string {
    return url.normalize('NFC').replace(/[\s()<>\\`|]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

// Wraps inline content in a delimiter pair, keeping the whitespace around it outside the pair, as
// Markdown requires
function wrapInline(content: string, mark: string): string {
    const [lead, core, trail] = splitPad(content);
    return core ? `${lead}${mark}${core}${mark}${trail}` : content;
}

// A fence for a code block: at least three backticks and longer than any run inside the code, so
// no line of the code can close it
function codeFence(code: string): string {
    let longest = 0;
    for (const run of code.match(/`+/g) || []) {
        longest = Math.max(longest, run.length);
    }
    return '`'.repeat(Math.max(3, longest + 1));
}

// Inline code. Code text is written unescaped between the backticks, so it may hold nothing that
// could end the span early: a backtick (the closing backtick of a neighbouring span joins the next
// fence into a longer run, which re-pairs the delimiters and turns the code text into live
// Markdown) or a pipe (GFM splits table cells on it before it reads code spans). Code holding
// either is written as escaped text instead, which reads the same and can not become structure
function codeSpan(text: string): string {
    const code = text.replace(/\s+/g, ' ');
    if (!code.trim()) {
        return '';
    }
    return /[`|]/.test(code) ? escapeMarkdownText(code) : `\`${code}\``;
}

function span(cell: Element): number {
    const value = Number.parseInt(cell.getAttribute('colspan') || '1', 10);
    return Number.isFinite(value) && value > 1 ? Math.min(value, MAX_TABLE_COLUMNS) : 1;
}

function indent(text: string, pad: string): string {
    return text
        .split('\n')
        .map(line => (line ? pad + line : line))
        .join('\n');
}

// The blocks of a list item. A list nested in the item follows the item's text on the next line,
// which keeps the list tight; anything else is a paragraph of the item
function joinItemBlocks(blocks: string[]): string {
    let out = '';
    for (const block of blocks) {
        out += out ? (LIST_ITEM_START.test(block) ? '\n' : '\n\n') + block : block;
    }
    return out;
}

// Inline content gathered between blocks, as a paragraph: each line trimmed and escaped at its
// start, runs of blank lines (from consecutive line breaks) reduced to one
function paragraphText(content: string): string {
    return content
        .split('\n')
        .map(line => escapeLineStart(trimSpaces(line)))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

// The last pass over the whole document: trailing whitespace goes (outside code blocks, whose
// content is kept as it came), blank lines are reduced to one in a row, and the text is NFC (its parts
// already are, see cleanText(), so this only joins what stands next to each other)
function normalize(markdown: string): string {
    const out: string[] = [];
    let fence: string | null = null;
    for (const line of markdown.split('\n')) {
        // a fence is found by its line content behind any quote or list prefix
        const marker = /^(?:\s*>)*\s*(`{3,})\s*$/.exec(line);
        if (fence) {
            if (marker && marker[1] === fence) {
                fence = null;
            }
            out.push(fence === null ? line.trimEnd() : line);
            continue;
        }
        if (marker) {
            fence = marker[1];
        }
        out.push(line.trimEnd());
    }
    return out
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .normalize('NFC');
}

// Plain text, escaped like any other text, for input that can not be walked: a parser is what this
// input is too deep for, so the shared parser-free fallback reads it
function fallbackMarkdown(html: string): string {
    return normalize(
        cleanText(fallbackText(html.replace(LINE_ENDING_TAG, '\n')))
            .split('\n')
            .map(line => escapeLineStart(escapeMarkdownText(oneLine(line))))
            .join('\n')
    );
}

// One conversion. Every cache lives on the instance, so a message's tree goes with it when the call
// returns
class Converter {
    private styles = new Map<Element, ReadonlyMap<string, string>>();
    private textVisibilities = new Map<Element, TextVisibility>();
    private blockInside = new Map<Element, boolean>();

    // Declarations of an inline style, last one of a property winning, comments and !important
    // removed. mimeHtml() has already inlined the style sheets, so an element's own style is all
    // there is to read
    style(el: Element): ReadonlyMap<string, string> {
        let out = this.styles.get(el);
        if (out) {
            return out;
        }
        const style = el.getAttribute('style');
        if (!style) {
            // most elements carry no style; the parser caches its attributes, so nothing is stored
            return NO_DECLARATIONS;
        }
        if (!READ_PROPERTIES.test(style)) {
            out = NO_DECLARATIONS;
        } else {
            const parsed = new Map<string, string>();
            for (const declaration of style.replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
                const colon = declaration.indexOf(':');
                if (colon > 0) {
                    const value = declaration
                        .slice(colon + 1)
                        .replace(/!\s*important\s*$/i, '')
                        .trim()
                        .toLowerCase();
                    parsed.set(declaration.slice(0, colon).trim().toLowerCase(), value);
                }
            }
            out = parsed;
        }
        this.styles.set(el, out);
        return out;
    }

    // An element hidden with everything inside it: nothing a descendant declares can show it again
    isHidden(el: Element): boolean {
        if (el.hasAttribute('hidden')) {
            return true;
        }
        const style = this.style(el);
        return style.get('display') === 'none' || ZERO.test(style.get('opacity') ?? '');
    }

    // Removes, once, everything that is never shown: elements that hide themselves and elements
    // whose content is not text. Every walker below therefore only meets rendered nodes
    prune(el: Element): void {
        for (const child of [...el.childNodes]) {
            if (!isElement(child)) {
                continue;
            }
            if (SKIP_TAGS.has(tagOf(child)) || this.isHidden(child)) {
                el.removeChild(child);
            } else {
                this.prune(child);
            }
        }
    }

    // Whether text directly inside an element is hidden by a zero font size or by visibility. Both
    // are inherited and a descendant can undo them (layout tables set font-size: 0 on a cell to
    // remove the gaps between inline blocks and give the content inside its own size), so the
    // answer comes from the nearest element that declares each property. The parent's answer is
    // cached in turn, so each element is resolved once however deep it sits
    textVisibility(el: Element | null): TextVisibility {
        if (!el) {
            return VISIBLE_TEXT;
        }
        let known = this.textVisibilities.get(el);
        if (known) {
            return known;
        }
        const style = this.style(el);
        const size = style.get('font-size');
        const visibility = style.get('visibility');
        const sizeSet = size !== undefined && size !== 'inherit';
        const visibilitySet = visibility !== undefined && visibility !== 'inherit';
        const inherited = this.textVisibility(el.parentNode);
        // an element that declares neither shares its parent's answer instead of a copy of it
        known =
            sizeSet || visibilitySet
                ? {
                      fontZero: sizeSet ? ZERO.test(size) : inherited.fontZero,
                      invisible: visibilitySet ? visibility === 'hidden' || visibility === 'collapse' : inherited.invisible
                  }
                : inherited;
        this.textVisibilities.set(el, known);
        return known;
    }

    visibleText(node: TextNode): string {
        const state = this.textVisibility(node.parentNode);
        return state.fontZero || state.invisible ? '' : cleanText(node.text);
    }

    // Text with its line breaks, for code
    preText(node: Node): string {
        if (isText(node)) {
            return this.visibleText(node);
        }
        if (!isElement(node)) {
            return '';
        }
        if (tagOf(node) === 'br') {
            return '\n';
        }
        return node.childNodes.map(child => this.preText(child)).join('');
    }

    codeBlock(el: Element, ctx: Context): string {
        const text = this.preText(el).replace(/^\n/, '').trimEnd();
        if (!text.trim()) {
            return '';
        }
        if (ctx.listDepth > MAX_LIST_DEPTH) {
            // No indentation is written past the cap, so the item would end inside the fence and the
            // rest of the code would be read as Markdown
            return paragraphText(escapeMarkdownText(text));
        }
        const fence = codeFence(text);
        return `${fence}\n${text}\n${fence}`;
    }

    isTrackingPixel(el: Element): boolean {
        const style = this.style(el);
        return ['width', 'height'].some(name => {
            const attribute = el.getAttribute(name);
            const declared = style.get(name);
            return (!!attribute && PIXEL_SIZE.test(attribute.trim())) || (!!declared && PIXEL_SIZE.test(declared));
        });
    }

    image(el: Element): string {
        if (this.isTrackingPixel(el)) {
            return '';
        }
        const alt = escapeMarkdownText(oneLine(cleanText(el.getAttribute('alt') || '')));
        const src = (el.getAttribute('src') || '').trim();
        return IMAGE_SCHEMES.test(src) ? `![${alt}](${encodeUrl(src)})` : alt;
    }

    // Whether an element has a block element anywhere inside it, worked out once per element
    hasBlockInside(el: Element): boolean {
        let known = this.blockInside.get(el);
        if (known === undefined) {
            known = el.childNodes.some(child => isElement(child) && (BLOCK_TAGS.has(tagOf(child)) || this.hasBlockInside(child)));
            this.blockInside.set(el, known);
        }
        return known;
    }

    // Inline content of a node. Block elements met here (inside a link, a heading or a table cell)
    // are reduced to their inline content with a space on either side.
    inline(node: Node): string {
        if (isText(node)) {
            return escapeMarkdownText(this.visibleText(node).replace(COLLAPSIBLE_SPACE, ' '));
        }
        if (!isElement(node)) {
            return '';
        }
        const tag = tagOf(node);
        switch (tag) {
            case 'br':
                return '\n';
            case 'img':
                return this.image(node);
            case 'code':
            case 'kbd':
            case 'samp':
            case 'tt':
                return codeSpan(this.preText(node));
            case 'strong':
            case 'b':
                return wrapInline(this.inlineChildren(node), '**');
            case 'em':
            case 'i':
            case 'cite':
            case 'dfn':
                return wrapInline(this.inlineChildren(node), '*');
            case 's':
            case 'strike':
            case 'del':
                return wrapInline(this.inlineChildren(node), '~~');
            case 'a':
                return this.link(node);
        }
        const content = this.inlineChildren(node);
        return BLOCK_TAGS.has(tag) ? ` ${content} ` : content;
    }

    inlineChildren(el: Element): string {
        let out = '';
        for (const child of el.childNodes) {
            out += this.inline(child);
        }
        return out;
    }

    link(el: Element): string {
        const content = this.inlineChildren(el).replace(/\s*\n\s*/g, ' ');
        const href = (el.getAttribute('href') || '').trim();
        if (!LINK_SCHEMES.test(href)) {
            return content;
        }
        const url = encodeUrl(href);
        const [lead, text, trail] = splitPad(content);
        if (!text) {
            return `<${url}>`;
        }
        // An autolink is a link whose only content is its own address. Only a single text child can
        // be that, so the subtree is not read a second time for every link
        const only = el.childNodes.length === 1 ? el.childNodes[0] : null;
        const plain = only && isText(only) ? oneLine(cleanText(only.text)) : null;
        if (plain !== null && (plain === href || `mailto:${plain}` === href)) {
            return `<${url}>`;
        }
        return `${lead}[${text}](${url})${trail}`;
    }

    // The blocks of an element's children, each a string with no blank line at either end, appended
    // to `out`. Inline content between blocks is gathered into paragraphs. One array is passed down
    // the recursion rather than each level returning its own: spreading a child's blocks into the
    // parent's array copies them at every level, and a spread of over a hundred thousand items throws
    blocks(el: Element, ctx: Context, out: string[] = []): string[] {
        let paragraph = '';
        const flush = (): void => {
            const text = paragraphText(paragraph);
            if (text) {
                out.push(text);
            }
            paragraph = '';
        };
        for (const child of el.childNodes) {
            if (!isElement(child)) {
                paragraph += this.inline(child);
                continue;
            }
            const tag = tagOf(child);
            if (tag === 'div' && !this.hasBlockInside(child)) {
                // A div holding only inline content is a line: mail editors (Gmail, Outlook on the
                // web) write each line of a message as one, and an empty one (<div><br></div>) as a
                // blank line. Reading each as a paragraph would put a blank line after every line
                if (paragraph && !paragraph.endsWith('\n')) {
                    paragraph += '\n';
                }
                paragraph += `${this.inlineChildren(child)}\n`;
            } else if (BLOCK_TAGS.has(tag)) {
                flush();
                this.block(child, ctx, out);
            } else if (tag !== 'a' && this.hasBlockInside(child)) {
                // An inline element wrapped around blocks (a <font> or <span> around a whole
                // section, common in mail) is read as if it were not there
                flush();
                this.blocks(child, ctx, out);
            } else {
                paragraph += this.inline(child);
            }
        }
        flush();
        return out;
    }

    // A block element. Anything without a rule of its own (a details widget, the collapsed thread
    // marker EmailEngine puts around quoted history, a caption) is read as the blocks inside it,
    // which shows a disclosure widget open: a reader of Markdown can not click to expand it
    block(el: Element, ctx: Context, out: string[] = []): string[] {
        const tag = tagOf(el);
        let single = '';
        if (LIST_TAGS.has(tag)) {
            single = this.list(el, ctx);
        } else if (/^h[1-6]$/.test(tag)) {
            const text = oneLine(this.inlineChildren(el));
            single = text && `${'#'.repeat(Number(tag.charAt(1)))} ${text}`;
        } else if (tag === 'hr') {
            single = '---';
        } else if (tag === 'pre') {
            single = this.codeBlock(el, ctx);
        } else if (tag === 'blockquote') {
            single = this.quote(el, ctx);
        } else if (tag === 'li') {
            // a list item outside a list
            single = this.listItems([el], false, 1, ctx);
        } else if (tag === 'table') {
            return this.table(el, ctx, out);
        } else {
            return this.blocks(el, ctx, out);
        }
        if (single) {
            out.push(single);
        }
        return out;
    }

    quote(el: Element, ctx: Context): string {
        const text = this.blocks(el, { ...ctx, quoteDepth: ctx.quoteDepth + 1 }).join('\n\n');
        if (!text || ctx.quoteDepth >= MAX_QUOTE_DEPTH) {
            return text;
        }
        return text
            .split('\n')
            .map(line => (line ? `> ${line}` : '>'))
            .join('\n');
    }

    list(el: Element, ctx: Context): string {
        const items = el.childNodes.filter(isElement);
        const startAttr = Number.parseInt(el.getAttribute('start') || '', 10);
        const start = Number.isFinite(startAttr) && startAttr >= 0 && startAttr < 1e9 ? startAttr : 1;
        return this.listItems(items, tagOf(el) === 'ol', start, ctx);
    }

    // The items of a list, as one block
    listItems(items: Element[], ordered: boolean, start: number, ctx: Context): string {
        const lines: string[] = [];
        const capped = ctx.listDepth >= MAX_LIST_DEPTH;
        const nested = { ...ctx, listDepth: ctx.listDepth + 1 };
        let number = start;
        for (const item of items) {
            const tag = tagOf(item);
            if (LIST_TAGS.has(tag)) {
                // a list nested directly in a list, without an item around it
                const inner = this.list(item, nested);
                if (inner) {
                    lines.push(indent(inner, capped ? '' : '  '));
                }
                continue;
            }
            const content = joinItemBlocks(tag === 'li' ? this.blocks(item, nested) : this.block(item, nested));
            if (!content) {
                continue;
            }
            const marker = ordered ? `${number++}. ` : '- ';
            const newline = content.indexOf('\n');
            lines.push(
                newline < 0
                    ? marker + content
                    : marker + content.slice(0, newline + 1) + indent(content.slice(newline + 1), capped ? '' : ' '.repeat(marker.length))
            );
        }
        return lines.join('\n');
    }

    tableRows(table: Element): Element[] {
        const rows: Element[] = [];
        const visit = (el: Element): void => {
            for (const child of el.childNodes) {
                if (!isElement(child)) {
                    continue;
                }
                const tag = tagOf(child);
                if (tag === 'tr') {
                    rows.push(child);
                } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
                    visit(child);
                }
            }
        };
        visit(table);
        return rows;
    }

    // A table of data becomes a Markdown table; a table used for layout, which is most tables in
    // mail, is read as the blocks inside its cells
    table(el: Element, ctx: Context, out: string[]): string[] {
        const grid = this.tableRows(el).map(row =>
            row.childNodes.filter((child): child is Element => isElement(child) && (tagOf(child) === 'td' || tagOf(child) === 'th'))
        );
        const caption = el.childNodes.find((child): child is Element => isElement(child) && tagOf(child) === 'caption');
        if (caption) {
            this.blocks(caption, ctx, out);
        }

        const columns = this.dataTableColumns(el, grid);
        if (!columns) {
            for (const cells of grid) {
                for (const cell of cells) {
                    this.blocks(cell, ctx, out);
                }
            }
            return out;
        }

        const lines = grid.map(cells => {
            const values: string[] = [];
            for (const cell of cells) {
                values.push(oneLine(this.inlineChildren(cell)));
                for (let i = 1; i < span(cell); i++) {
                    values.push('');
                }
            }
            while (values.length < columns) {
                values.push('');
            }
            return `| ${values.join(' | ')} |`;
        });
        lines.splice(1, 0, `|${' --- |'.repeat(columns)}`);
        out.push(lines.join('\n'));
        return out;
    }

    // The column count of a table that holds data, or 0 for a table used for layout
    dataTableColumns(el: Element, grid: Element[][]): number {
        const role = (el.getAttribute('role') || '').toLowerCase();
        if (role === 'presentation' || role === 'none' || grid.length < 2) {
            return 0;
        }
        let cells = 0;
        let columns = 0;
        for (const row of grid) {
            let width = 0;
            for (const cell of row) {
                if (this.hasBlockInside(cell)) {
                    return 0;
                }
                width += span(cell);
                cells++;
            }
            columns = Math.max(columns, width);
        }
        return columns >= 2 && columns <= MAX_TABLE_COLUMNS && cells <= MAX_TABLE_CELLS ? columns : 0;
    }
}

/**
 * Converts sanitized HTML (the output of mimeHtml()) to Markdown. The input is not sanitized here.
 *
 * @param html - Sanitized HTML
 * @returns Markdown, an empty string for empty input
 */
export default function htmlToMarkdown(html: string | Buffer | null | undefined): string {
    const source = renameObjectMemberTags(String(html ?? '').replace(/\r\n?/g, '\n'));
    if (!source.trim()) {
        return '';
    }
    if (exceedsNestingDepth(source, MAX_NESTING_DEPTH)) {
        return fallbackMarkdown(source);
    }
    try {
        const root = parse(source, {
            comment: false,
            parseNoneClosedTags: true,
            // pre is parsed as elements, so line breaks and entities inside it are read like
            // anywhere else; the elements that are skipped keep their content as raw text
            blockTextElements: { script: true, noscript: true, style: true }
        });
        const converter = new Converter();
        converter.prune(root);
        return normalize(converter.blocks(root, { quoteDepth: 0, listDepth: 0 }).join('\n\n'));
    } catch (err) {
        if (err instanceof RangeError) {
            return fallbackMarkdown(source);
        }
        throw err;
    }
}
