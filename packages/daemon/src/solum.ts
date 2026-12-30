#!/usr/bin/env node
const usage = "Usage: solum doctor [--json] [--full]\nUse SOLUM_WORKSPACE_DIR and SOLUM_PORT to choose the workspace and daemon port.";
const [command, ...flags] = process.argv.slice(2);
if (command === "--help" || command === "-h" || (command === "doctor" && flags.includes("--help"))) {
  console.log(usage);
} else if (command !== "doctor" || flags.some((flag) => !["--json", "--full"].includes(flag))) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (major < 22 || (major === 22 && minor < 13)) {
      const report = { version: 1, checks: [{ id: "node", status: "fail", message: "Install Node 22.13 or newer." }] };
      console.log(flags.includes("--json") ? JSON.stringify(report) : "FAIL node: Install Node 22.13 or newer.");
      process.exitCode = 1;
    } else {
      const { diagnose, doctorExitCode, formatDoctorReport, sharedReport } = await import("./doctor.js");
      const report = await diagnose({ full: flags.includes("--full") });
      console.log(flags.includes("--json") ? JSON.stringify(flags.includes("--full") ? report : sharedReport(report), null, 2) : formatDoctorReport(report));
      process.exitCode = doctorExitCode(report);
    }
  } catch {
    // An unhandled native/system error can carry a path or sensitive environment details.
    const report = { version: 1, checks: [{ id: "doctor", status: "fail", message: "Diagnostic could not complete. Check Node and the workspace permissions." }] };
    console.log(flags.includes("--json") ? JSON.stringify(report) : "FAIL doctor: Diagnostic could not complete. Check Node and the workspace permissions.");
    process.exitCode = 1;
  }
}
