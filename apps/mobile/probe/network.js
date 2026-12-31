// Only for the probe: an Android app takes no certificate that was made here, so this one is named in the app.
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");
const fs = require("node:fs"), path = require("node:path");
module.exports = (config) => withDangerousMod(withAndroidManifest(config, (config) => { config.modResults.manifest.application[0].$["android:networkSecurityConfig"] = "@xml/probe"; return config; }), ["android", (config) => {
  const res = path.join(config.modRequest.platformProjectRoot, "app/src/main/res");
  fs.mkdirSync(path.join(res, "raw"), { recursive: true }); fs.mkdirSync(path.join(res, "xml"), { recursive: true });
  fs.copyFileSync("/tmp/home/cert.pem", path.join(res, "raw/probe.pem"));
  fs.writeFileSync(path.join(res, "xml/probe.xml"), '<network-security-config><base-config><trust-anchors><certificates src="system"/><certificates src="@raw/probe"/></trust-anchors></base-config></network-security-config>');
  return config;
}]);
