// For tests on Windows. See stoppable.mjs.
if (process.send) {
  process.on("message", (name) => { if (name === "SIGTERM") process.emit(name); });
  // Being ready to be asked is no reason to go on.
  process.channel.unref();
}
