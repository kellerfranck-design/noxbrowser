// SPDX-License-Identifier: MPL-2.0
// Launch diagnostic (%APPDATA%\NoxLab\NoxBrowser-lancement.log): on every start, the profile Gecko REALLY
// opened (path, name, new profile or not, other existing profiles). NB-05d: this is the only launch trace;
// the launcher no longer handles profiles (native Gecko profile management).
// Never any address, browsing data or user name: paths are written as %APPDATA%\...

const MAX_LOG = 512 * 1024;

function anon(path) {
  for (const [key, label] of [["AppData", "%APPDATA%"], ["LocalAppData", "%LOCALAPPDATA%"], ["Home", "%USERPROFILE%"]]) {
    try {
      const base = Services.dirsvc.get(key, Ci.nsIFile).path;
      if (path.toLowerCase().startsWith(base.toLowerCase())) return label + path.slice(base.length);
    } catch {}
  }
  return path;
}

export async function record() {
  const prof = Services.dirsvc.get("ProfD", Ci.nsIFile).path;
  const appData = Services.dirsvc.get("AppData", Ci.nsIFile).path;
  const noxlab = PathUtils.join(appData, "NoxLab");
  const logPath = PathUtils.join(noxlab, "NoxBrowser-lancement.log");
  const launchId = "processus " + Services.appinfo.processID;

  let name = "?";
  try {
    const ps = Cc["@mozilla.org/toolkit/profile-service;1"].getService(Ci.nsIToolkitProfileService);
    name = ps.currentProfile?.name ?? "hors liste (profil imposé)";
  } catch {}

  // First start of this profile: the marker pref is not there yet (written just below, saved in prefs.js).
  const MARK = "noxbrowser.launchlog.firstStart";
  const isNew = !Services.prefs.prefHasUserValue(MARK);
  if (isNew) Services.prefs.setStringPref(MARK, new Date().toISOString());

  // Other profiles (with a prefs.js) next to this one: a new profile created while some exist = alert
  const others = [];
  try {
    const parent = PathUtils.parent(prof);
    for (const child of await IOUtils.getChildren(parent)) {
      if (child.toLowerCase() === prof.toLowerCase()) continue;
      if (await IOUtils.exists(PathUtils.join(child, "prefs.js"))) others.push(PathUtils.filename(child));
    }
  } catch {}

  const lines = [`profil utilisé : ${anon(prof)} (nom « ${name} »)` + (isNew ? " — NOUVEAU profil créé à ce lancement" : "")];
  if (isNew && others.length) {
    lines.push(`ALERTE nouveau profil alors que d'autres profils existent : ${others.join(", ")}`);
  }

  const stamp = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const ts = `${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}:${pad(stamp.getMinutes())}:${pad(stamp.getSeconds())}`;
  const text = lines.map((l) => `${ts} [navigateur ${launchId}] ${l}\r\n`).join("");
  await IOUtils.makeDirectory(noxlab, { ignoreExisting: true });
  try {
    const info = await IOUtils.stat(logPath);
    if (info.size > MAX_LOG) await IOUtils.move(logPath, logPath + ".1");
  } catch {}
  await IOUtils.writeUTF8(logPath, text, { mode: "append" });
  return { prof, name, isNew, others };
}
