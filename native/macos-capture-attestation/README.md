# Checks for the app with a team signature

Only for a build with `--capture-identity` ([the build](../../docs/daemon-packaging.md#local-headless-macos-bundledmg-no-finder-automation)). `verify-signature.c` is compiled there and asks Security.framework, without the network, whether each signed program meets its requirement, has the hardened runtime and library validation, and has no entitlement but `allow-jit` for Node. The rules for the flags are in `code-profile-policy.h`, with their test in `code-profile-policy-test.c`. Nothing of it is in the app.
