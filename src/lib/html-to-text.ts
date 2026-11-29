import { compile } from 'html-to-text';

// Post-process function to clean up excessive newlines
function cleanupNewlines(text: string): string {
    // Replace 3 or more consecutive newlines with just 2
    // This handles cases where HTML has many nested empty divs
    return text.replace(/\n{3,}/g, '\n\n');
}

const htmlToTextCompiled = compile({
    wordwrap: 160,
    selectors: [
        // Block elements that should preserve line breaks
        { selector: 'p', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
        // Divs get minimal breaks - many HTML emails wrap each line in a div
        { selector: 'div', options: { leadingLineBreaks: 1, trailingLineBreaks: 0 } },
        { selector: 'pre', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
        { selector: 'blockquote', options: { leadingLineBreaks: 1, trailingLineBreaks: 1, trimEmptyLines: true } },

        // Headers should have spacing
        { selector: 'h1', options: { leadingLineBreaks: 2, trailingLineBreaks: 1, uppercase: false } },
        { selector: 'h2', options: { leadingLineBreaks: 2, trailingLineBreaks: 1, uppercase: false } },
        { selector: 'h3', options: { leadingLineBreaks: 2, trailingLineBreaks: 1, uppercase: false } },
        { selector: 'h4', options: { leadingLineBreaks: 2, trailingLineBreaks: 1, uppercase: false } },
        { selector: 'h5', options: { leadingLineBreaks: 2, trailingLineBreaks: 1, uppercase: false } },
        { selector: 'h6', options: { leadingLineBreaks: 2, trailingLineBreaks: 1, uppercase: false } },

        // Line breaks
        { selector: 'br', options: { leadingLineBreaks: 1, trailingLineBreaks: 0 } },
        { selector: 'hr', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },

        // Lists should preserve structure
        { selector: 'ul', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
        { selector: 'ol', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },

        // Tables
        { selector: 'table', format: 'dataTable' },

        // Ignore images
        { selector: 'img', format: 'skip' }
    ],
    // Preserve whitespace better for content
    preserveNewlines: true,
    // The DOM walk is recursive, so hostile nesting would overflow the stack. Content below this
    // depth is dropped; real email nests a few dozen levels.
    limits: { maxDepth: 500, ellipsis: '' }
});

// The converter's selector picker looks a tag name up in a plain object, so an element named after a
// member of every object ("constructor", "valueOf") finds that member there and the conversion
// throws. A sender can put one in any message, so such a tag is renamed to a span first, which the
// converter reads as the inline element an unknown one is anyway
const OBJECT_MEMBER_TAG = new RegExp(`<(/?)(?:${Object.getOwnPropertyNames(Object.prototype).join('|')})(?=[\\s/>]|$)`, 'gi');

// The converter lays a table out recursively, one call per spanned cell, so a colspan or rowspan
// in the thousands overflows the stack. A span of four digits or more in a cell's start tag
// becomes 1, which lays the cell out as one column or row (a browser caps a colspan at 1000)
const CELL_START_TAG = /<t[dh](?=[\s/>])[^>]*>/gi;
const LARGE_SPAN = /\b((?:col|row)span\s*=\s*)(["']?)\s*\d{4,}/gi;

// Wrapper function that applies post-processing
export default function htmlToText(html: string): string {
    const source = String(html ?? '')
        .replace(OBJECT_MEMBER_TAG, '<$1span')
        .replace(CELL_START_TAG, tag => tag.replace(LARGE_SPAN, '$1$21'));
    return cleanupNewlines(htmlToTextCompiled(source));
}
