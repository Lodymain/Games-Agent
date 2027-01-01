# License policy and review status

## Current distribution status

XZARVON's original application code is licensed under **GNU GPL version 3 only** (`GPL-3.0-only`) in `LICENSE`. This does **not** relicense third-party dependencies or make the complete dependency tree permissive.

| Component | Current status | Consequence |
| --- | --- | --- |
| `mespeak` 2.0.2 | GPL-3.0 notice in the upstream package | The default local speech engine remains copyleft; retain its notices and review redistribution obligations. |
| `@breezystack/lamejs` 1.2.7 | LGPL-3.0, with LAME notices | MP3 encoding remains subject to LGPL/LAME terms; it is not a permissive-only encoder. |
| `node-html-parser` 9.1.0 | MIT, with transitive dependencies under their own licenses | Used only for compact HTML extraction; retain its notice and review transitive dependency notices. |
| `typescript` 5.9.3 | Apache-2.0 | Used for static JavaScript/TypeScript parsing; retain its license and review the complete dependency tree before redistribution. |
| `pg` 8.23.1 and `tsx` 4.23.18 | MIT | Used by the PostgreSQL/TypeScript adapter; retain their notices and review transitive dependencies. |
| `pg-mem` 3.0.14, `@types/pg` 8.15.6, `@types/node` 22.19.1 | MIT, development-only | Used for local tests and declarations; they are not runtime database servers. |
| Vozz `@pedrobef/vozz` 0.3.0 | Apache-2.0 package; optional adapter | The pure-JavaScript formant path can be installed separately for Brazilian Portuguese. It is not bundled by the main install. |

The original code has been migrated to GPL-3.0-only. This is not a claim that every component is GPL-licensed, nor a permissive-only migration. GPL dependencies do not automatically relicense the original code, but combined distribution can trigger copyleft and source-availability obligations. A strict non-GPL redistribution requires a separate review and likely removal or replacement of the affected dependencies and encoder.

## Decision for this PR

For this distribution, the original code is GPL-3.0-only while the current GPL/LGPL dependencies and their notices are retained. Vozz remains an optional, separately installed Apache-2.0 provider. Any non-GPL redistribution requires a separate dependency and asset review; the original-code license does not change third-party terms.

## Optional Vozz adapter

- Package: `@pedrobef/vozz` 0.3.0
- Source: https://github.com/Pedro21062014/vozz
- Package license: Apache-2.0
- Adapter: `server/vozz-provider.js`
- Supported path: local formant synthesis for Brazilian Portuguese with `clara`, `bruno`, and `grave`.
- Not included: neural Piper/Kokoro models, voice cloning, or multilingual coverage.

Setup is deliberately separate so a normal install is not broken by the package's neural ONNX dependency:

```bash
npm install --ignore-scripts --no-save --package-lock=false @pedrobef/vozz@0.3.0
```

The flag skips the unrelated neural runtime installer. The formant synthesizer itself was tested locally and produced valid WAV; the existing MP3 pipeline also produced MP3. The optional package's Apache license text is included in `licenses/vozz-Apache-2.0.txt` for convenience when installing it. Attribution and the upstream source remain required.

## Evaluated but not adopted

These are research notes, not claims that a candidate is safe for every use:

- **Kokoro JS / `kokoro-local-runtime`:** packages declare Apache-2.0 or MIT AND Apache-2.0 terms, but model assets, phonemization, and native runtime installation need separate review. The normal install attempted a GPU runtime download and failed in this environment.
- **Phonon TTS:** runtime is offered under MIT OR Apache-2.0, while model weights have separate terms. The English Phonon 31M model is described as Apache-2.0, but the browser package and remote model download were not validated here.
- **Piper Web / `piper-plus`:** package code is described as MIT and avoids eSpeak in one variant, but browser-oriented runtime and remotely downloaded voice models require model-specific license review. Package inspection found voice metadata/WASM rather than a complete bundled model, so it is not a drop-in offline replacement.
- **Rocket.Chat MP3 encoder:** the npm package declares MIT and has no dependencies, but the Rocket.Chat monorepo license reserves third-party components under their original licenses. The LAME port's provenance was not sufficiently clear to replace the current LGPL encoder without further review.
- **Edge TTS:** online service, not a local/offline replacement, and the network test failed in this environment.

## Compliance checklist for redistribution

1. Identify every bundled dependency and any separately installed optional provider.
2. Keep upstream copyright, license, and attribution notices with the distributed files.
3. Record modifications and do not imply that third-party works are relicensed by XZARVON.
4. Review source-offer and relinking obligations for GPL/LGPL components before combining or redistributing them.
5. Review model-weight and dataset licenses separately from software licenses.
6. If strict permissive licensing is a requirement, remove or replace the GPL/LGPL path and validate the replacement's complete dependency and asset notices.

See `THIRD_PARTY_NOTICES.md` for the notices that ship with the current project.
