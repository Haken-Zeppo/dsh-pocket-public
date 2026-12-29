# iroh 1.5.0 vendored patch

Source: crates.io package `iroh` 1.5.0, downloaded from the local cargo registry cache.
Upstream project: <https://github.com/n0-computer/iroh>. The project lockfile records the
crates.io checksum `40ac5d8330439176254581b6db4bc6f1d947d7cc741fda4e04b96d758addf1db`.

This copy differs from the published crate only in `Cargo.toml`: the `cdylib` library target was
removed, leaving the `lib` target. On Windows GNU targets, iroh's 73,686 exported symbols exceed
the PE format's 65,535 export limit, so building the unused DLL fails. DSH Pocket links iroh as an
rlib. No Rust source file was changed. The crate's original license files are preserved; the
upstream manifest declares `MIT OR Apache-2.0` and the packaged LICENSE-BSD3 is retained unchanged.
