.PHONY: dev check test-unit build

dev:
	pnpm tauri dev

check:
	pnpm check
	cargo fmt --manifest-path desktop/Cargo.toml -- --check
	cargo clippy --manifest-path desktop/Cargo.toml --all-targets -- -D warnings

test-unit:
	pnpm test
	cargo test --manifest-path desktop/Cargo.toml

build:
	pnpm tauri build --target aarch64-apple-darwin --bundles app
	mkdir -p artifacts
	rm -rf artifacts/GitTrace.app
	ditto desktop/target/aarch64-apple-darwin/release/bundle/macos/GitTrace.app artifacts/GitTrace.app
