# Rush investigation (24 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 2480274
timestamp: 2026-12-24
reproduction: investigation recorded in body; no run to reproduce
result: no framework/SDK/official tool named Rush found in Stellar ecosystem (body)
validation: operator-run
historical-reason: dated report (2026-12-24); kept as evidence, superseded by later reports where applicable
-->

Zul asked to use Rush as the main engine. Verified findings:

- No framework, SDK, or official tool named "Rush" exists in the Stellar
  ecosystem or Stellar Hacks Full Orbit. Stellar developer docs list SDKs
  (JavaScript, Rust crates, Python, Go, Java, PHP, Flutter, iOS, Kotlin),
  Stellar CLI, Lab, Quickstart, OpenZeppelin Relayer/Contracts, Stellar
  Scaffold, Anchor Platform, and SDP — no Rush.
  Source: https://developers.stellar.org/docs/tools
- "Rush ECS" is a real framework, but it belongs to Sonic SVM (Solana gaming
  L2), not Stellar. It cannot be the engine of a Stellar product.
  Source: https://www.gate.com/learn/articles/all-you-need-to-know-about-sonic/5875
- In Full Orbit, "Rush69" is a participant (IntentLock entry), not a tool.

Conclusion: Praesidium is built on the real Stellar stack — @stellar/stellar-sdk
17.4.0, Horizon, Gatecheck, and SettleBack engines. If Zul meant Rust, that
is a possible future port; the current engine is JavaScript on the official
Stellar JS SDK. No Rush claim is made anywhere in this repo.

## Rush as a programming language (checked 24 Dec 2026)

Zul clarified: Rush the programming language. Real languages named Rush exist,
none can be Praesidium's main engine:

1. **rush (rush-rs/rush)** — a real research language (CFG Wuppertal school
   project, Mik Müller & Silas Groh): lexer/parser, tree-walking + VM
   interpreters, Wasm/LLVM/RISC-V/x86-64 compilers, rush CLI.
   https://github.com/rush-rs/rush — 35 stars, last push 1 Oct 2024,
   GPL-3.0, README states verbatim it "cannot be considered
   production-ready". Verified limits from its own samples
   (samples/main.rush): types are only int (i64), float (f64), bool, and
   ASCII char (u8); strings and arrays exist only in a commented-out
   "PART TWO" future sketch. No string type, no arrays/structs, no file or
   network I/O, no JSON, no HTTP client. Praesidium's engine must call Horizon
   over HTTPS, parse JSON, build/parse Stellar XDR, and handle account IDs,
   asset codes, and memos as strings — none of that is expressible in rush
   today. Porting the main engine to rush is therefore not possible without
   first writing a string/IO/HTTP layer for the language itself.
2. **Rush (1993/1994, Sah & Blow)** — Tcl-like compiled scripting language
   from the Tcl'93/'94 workshops. Its source code is lost, confirmed by the
   authors (Tcl wiki, 2014). Nothing to install or run.
   https://wiki.tcl-lang.org/page/Rush
3. **Rush (natiiix, since 2018)** — WIP C++-based language, basic VS Code
   syntax highlighting only; no maintained compiler release suitable as a
   production engine.

Conclusion: no Rush claim is made. Zul confirmed he meant **Rust**
(24 Dec 2026) — Stellar's own Soroban contracts and several official SDKs
are Rust. Rust is now the main engine of Praesidium: the decision kernel in
`rust/` (crate `aegis-kernel`) owns verdict, anti-duplicate reservation,
final gate, diagnosis/recovery decision and fee-bump pricing, with the
JavaScript layer as Horizon/XDR transport on @stellar/stellar-sdk 17.4.0.
