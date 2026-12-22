// html-to-text, loaded from the CommonJS bundle scripts/bundle-vendor.js builds into
// dist/vendor/html-to-text.cjs. The package itself has a CommonJS build, but it loads domutils 3, the
// last CommonJS line, whose denial of service problems are fixed only in 4.1. The bundle is built
// with that ES module release (the override in package.json), so html-to-text is a devDependency
// and only its bundle ships. This file compiles to html-to-text-vendor.cjs in dist/cjs/lib and
// dist/esm/lib alike, both two levels below dist/vendor.
//
// The literal require() path is what @yao-pkg/pkg follows to put the bundle into a binary.

import type * as HtmlToText from 'html-to-text';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const htmlToText = require('../../vendor/html-to-text.cjs') as typeof HtmlToText;

export const compile: typeof HtmlToText.compile = htmlToText.compile;
