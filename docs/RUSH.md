# Rush investigation (24 Dec 2026)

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

Conclusion: Aegis is built on the real Stellar stack — @stellar/stellar-sdk
17.4.0, Horizon, Gatecheck, and SettleBack engines. If Zul meant Rust, that
is a possible future port; the current engine is JavaScript on the official
Stellar JS SDK. No Rush claim is made anywhere in this repo.
