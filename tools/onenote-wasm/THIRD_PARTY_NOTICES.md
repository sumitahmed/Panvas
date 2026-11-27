# Third-Party Notices (`tools/onenote-wasm`)

`panvas-onenote-wasm` compiles to `public/wasm/panvas-onenote.wasm` as a standalone WebAssembly module loaded dynamically at runtime when the user imports Microsoft OneNote files.

## `onenote_parser` (v2.1)
- **License:** Mozilla Public License 2.0 (MPL-2.0)
- **Repository:** https://crates.io/crates/onenote_parser
- **Notice:** The source code of this WebAssembly crate (`tools/onenote-wasm/Cargo.toml` and `tools/onenote-wasm/src/lib.rs`) is licensed under the Mozilla Public License, v. 2.0 (https://mozilla.org/MPL/2.0/). Modifications to the MPL-2.0 covered files are maintained in `tools/onenote-wasm/`.

## Other Rust Dependencies
- `serde` (MIT OR Apache-2.0)
- `serde_json` (MIT OR Apache-2.0)
- `base64` (MIT OR Apache-2.0)
