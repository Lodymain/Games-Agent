# Rust core

`rust/` is a dependency-free Rust 2021 binary used for static source metrics. It reads source text from stdin and returns only numeric JSON metrics; it does not compile or execute the submitted source.

Build and test with a Rust toolchain:

```bash
cargo test --manifest-path rust/Cargo.toml
cargo build --release --manifest-path rust/Cargo.toml
```

The Node adapter uses `XZARVON_RUST_BIN` when set, otherwise `cargo run --quiet --manifest-path rust/Cargo.toml`. If neither is available, `code.rust_metrics` returns a sanitized `RUST_UNAVAILABLE` error. Install Rust/Cargo or provide the compiled binary path; no toolchain is downloaded by the application.
