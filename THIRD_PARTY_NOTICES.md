# Third-party notices

XZARVON original application code is provided under **GNU GPL version 3 only** (`GPL-3.0-only`) in `LICENSE`.
The following npm dependencies are separate third-party works and retain their own licenses.

## mespeak 2.0.2

- Package: `mespeak`
- Source: https://github.com/mikolalysenko/mespeak
- Upstream project: https://www.masswerk.at/mespeak/
- Declared license: GPL
- Copyright notice from the upstream README: Copyright (c) 2011-2013 Norbert Landsteiner.
- Use in XZARVON: local WAV speech synthesis through the npm dependency.
- License text: `licenses/mespeak-GPL-3.0.txt`.

The upstream package describes its code as GNU GPL. Confirm the upstream license version and terms before redistributing a combined package.

## @breezystack/lamejs 1.2.7

- Package: `@breezystack/lamejs`
- Source: https://github.com/shijinyu/lamejs
- Original project: https://github.com/zhuker/lamejs
- Declared license: LGPL-3.0
- Use in XZARVON: local MP3 encoding of generated PCM audio.
- License texts: `licenses/lamejs-LGPL-3.0.txt` and `licenses/lamejs-LAME-LICENSE.txt`.

## node-html-parser 9.1.0

- Package: `node-html-parser`
- Source: https://github.com/taoqf/node-html-parser
- Declared license: MIT
- Use in XZARVON: parsing HTML for compact, token-aware text, link, and form extraction in `server/web-content.js`.
- License text: `licenses/node-html-parser-MIT.txt`.
- Transitive dependencies retain their own licenses and notices; see `package-lock.json` for the installed dependency tree.

## TypeScript 5.9.3

- Package: `typescript`
- Source: https://github.com/microsoft/TypeScript
- Homepage: https://www.typescriptlang.org/
- Declared license: Apache-2.0
- Use in XZARVON: static parsing of JavaScript, JSX, TypeScript, and TSX through `server/typescript-analysis.js`; source is not executed.
- License text: `licenses/typescript-Apache-2.0.txt`.

## Database and TypeScript runtime adapters

- `pg` 8.23.1 — MIT — PostgreSQL client used by `server/postgres.ts`; license: `licenses/pg-MIT.txt`.
- `tsx` 4.23.18 — MIT — TypeScript execution for the isolated PostgreSQL adapter; license: `licenses/tsx-MIT.txt`.
- `pg-mem` 3.0.14 — MIT, development-only — PostgreSQL-compatible tests without an external server; license: `licenses/pg-mem-MIT.txt`.
- `@types/pg` 8.15.6 and `@types/node` 22.19.1 — MIT, development-only — TypeScript declarations; licenses: `licenses/types-pg-MIT.txt` and `licenses/types-node-MIT.txt`.
- Sources: https://github.com/brianc/node-postgres, https://github.com/privatenumber/tsx, https://github.com/oguimbal/pg-mem, and https://github.com/DefinitelyTyped/DefinitelyTyped.
- Transitive dependencies retain their own licenses and notices; see `package-lock.json` for the installed dependency tree.

## Optional @pedrobef/vozz 0.3.0 adapter

- Package: `@pedrobef/vozz`
- Source: https://github.com/Pedro21062014/vozz
- Author: Pedro Berbis Freire
- Declared license: Apache-2.0
- Use in XZARVON: optional local Brazilian Portuguese formant synthesis through `server/vozz-provider.js`.
- Installation is separate: `npm install --ignore-scripts --no-save --package-lock=false @pedrobef/vozz@0.3.0`.
- License text for reference: `licenses/vozz-Apache-2.0.txt`.

The optional package is not installed by the main dependency set. Its neural ONNX installer is skipped; only the pure-JavaScript formant synthesizer is used. The package and its dependencies retain their own terms.

## Compliance note

XZARVON does not relicense these dependencies. If you redistribute a combined package, you are responsible for reviewing and complying with the applicable license terms, including copyright notices, license texts, modification notices, and source-availability requirements where applicable.
