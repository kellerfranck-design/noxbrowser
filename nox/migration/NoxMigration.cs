// NoxBrowser — assistant de migration Floorp -> NoxBrowser (local, hors ligne).
// Outil séparé et facultatif (NB-05d) : l'installation ne l'appelle jamais. Pour Opera, Chrome, Edge, un fichier
// de marque-pages ou de mots de passe : importation native depuis le navigateur (NoxHub > « Importer vos données »).
//
// Principes :
//  * le profil Floorp source n'est JAMAIS modifié (lecture seule, partage en lecture) ;
//  * le profil NoxBrowser cible est sauvegardé intégralement avant toute écriture (restaurable : /restaurer) ;
//  * les mots de passe sont migrés en copiant les fichiers chiffrés (logins.json / logins.db + key4.db) :
//    leur contenu n'est jamais lu, déchiffré, affiché, journalisé ni transmis ;
//  * aucune connexion réseau ; le journal ne contient que des noms de fichiers et des tailles ;
//  * Floorp et NoxBrowser doivent être fermés (verrou parent.lock vérifié).
//
// Usage :
//   NoxMigration.exe                                   assistant interactif
//   NoxMigration.exe /source=<profil Floorp> /cible=<profil NoxBrowser> [/categories=a,b,...] [/oui]
//   NoxMigration.exe /restaurer=<dossier de sauvegarde> /cible=<profil NoxBrowser> [/oui]
//   option /sauvegardes=<dossier> : emplacement des sauvegardes (défaut %APPDATA%\NoxLab\NoxBrowser\Sauvegardes)
//   NoxMigration.exe /lister                          liste les profils détectés, sans rien modifier
//
// NB-05c : refuse de s'exécuter dans un environnement isolé (application empaquetée MSIX, par exemple
// l'application Claude) : ses écritures dans AppData y seraient détournées vers une copie privée, invisible
// pour NoxBrowser lancé depuis le bureau (incident du 8 décembre 2026). Les tests automatiques passent
// /autoriser-isole avec des dossiers de test explicites. À lancer normalement, depuis l'Explorateur.
// Catégories : favoris, motsdepasse, cookies, extensions, formulaires, sessions, floorp, preferences (défaut : toutes)
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

[assembly: AssemblyTitle("Assistant de migration NoxBrowser")]
[assembly: AssemblyProduct("NoxBrowser")]
[assembly: AssemblyCompany("NoxLab")]
[assembly: AssemblyVersion("@VERSION4@")]
[assembly: AssemblyFileVersion("@VERSION4@")]
[assembly: AssemblyInformationalVersion("@DISPLAY@")]

static class NoxMigration
{
    class Categorie
    {
        public string Id, Libelle;
        public string[] Motifs;            // fichiers ou dossiers à la racine du profil ; « * » en fin = préfixe
        public Func<string, bool> Prefs;   // préférences de prefs.js rattachées à la catégorie
        public Categorie(string id, string libelle, string[] motifs, Func<string, bool> prefs) { Id = id; Libelle = libelle; Motifs = motifs; Prefs = prefs; }
    }

    static readonly string[] PrefsExclues = {
        "app.update.", "browser.startup.homepage_override.", "browser.migration.", "browser.laterrun.", "browser.shell.",
        "distribution.", "extensions.lastAppBuildId", "extensions.lastAppVersion", "extensions.lastPlatformVersion",
        "extensions.installedDistroAddon.", "extensions.databaseSchema", "extensions.pendingOperations",
        "marionette.", "remote.", "toolkit.startup.", "toolkit.profiles.", "toolkit.telemetry.cachedClientID",
        "toolkit.telemetry.previousBuildID", "noxbrowser.", "services.sync.", "identity.fxaccounts.",
        "intl.locale.requested", "browser.uiCustomization.state", "browser.sessionstore.privacy_level",
        "gfx.crash-guard.", "media.gmp-manager.", "browser.pagethumbnails.storage_version",
    };

    // NB-05b : protections de sécurité de NoxBrowser, jamais remplacées par une préférence importée
    static readonly string[] PrefsSecurite = {
        "security.", "browser.safebrowsing.", "xpinstall.", "extensions.blocklist.", "dom.security.",
        "extensions.autoDisableScopes", "extensions.enabledScopes", "extensions.startupScanScopes", "extensions.langpacks.",
        "devtools.chrome.enabled", "devtools.debugger.remote-enabled", "devtools.debugger.prompt-connection",
        "privacy.trackingprotection.", "browser.contentblocking.", "network.cookie.cookieBehavior", "general.config.",
        "toolkit.legacyUserProfileCustomizations.stylesheets", "browser.sessionstore.privacy_level",
    };
    // NB-05b : identité graphique et fonctions propres à NoxBrowser (thème, accueil NoxHub, barre latérale)
    static readonly string[] PrefsIdentite = {
        "extensions.activeThemeID", "browser.theme.", "layout.css.prefers-color-scheme.content-override",
        "browser.startup.homepage", "browser.startup.page", "browser.newtabpage.enabled", "floorp.newtab.overrides.",
        "floorp.panelSidebar.config", "floorp.panelSidebar.data", "floorp.experiments.", "floorp.notifications.",
        "floorp.releaseNotes.", "floorp.startup.", "floorp.browser.welcome.",
    };
    // Panneaux par défaut de NoxBrowser (copiés de noxbrowser.js à la construction)
    const string PanneauxNox = @"@NOXPANELS@";

    static bool EstExtension(string p) { return p == "extensions.webextensions.uuids" || p.StartsWith("extensions.webextensions.ExtensionStorageIDB.migrated."); }
    static bool EstFloorp(string p) { return p.StartsWith("floorp.") || p.StartsWith("noraneko."); }

    static readonly Categorie[] Categories = {
        new Categorie("favoris", "Favoris et historique", new[] { "places.sqlite*", "favicons.sqlite*", "bookmarkbackups" }, null),
        new Categorie("motsdepasse", "Mots de passe et certificats (fichiers chiffrés, jamais lus)", new[] { "logins.json", "logins-backup.json", "logins.db*", "key4.db", "cert9.db", "pkcs11.txt", "breach-alerts.db" }, null),
        new Categorie("cookies", "Cookies, connexions et données des sites", new[] { "cookies.sqlite*", "storage", "storage.sqlite", "webappsstore.sqlite*", "permissions.sqlite", "content-prefs.sqlite*", "SiteSecurityServiceState.bin", "serviceworker.txt", "containers.json" }, null),
        new Categorie("extensions", "Extensions et leurs réglages", new[] { "extensions", "extension-settings.json", "extension-preferences.json", "extension-store*", "browser-extension-data", "addons.json" }, EstExtension),
        new Categorie("formulaires", "Historique des formulaires", new[] { "formhistory.sqlite*" }, null),
        new Categorie("sessions", "Session (onglets et fenêtres ouverts)", new[] { "sessionstore.jsonlz4", "sessionstore-backups" }, null),
        new Categorie("floorp", "Données Floorp : panneaux latéraux, espaces de travail, notes, PWA (CSS personnel conservé à part, inactif)", new[] { "workspaces", "floorp-workspace*", "floorp-workspaces-sync.json", "tabnotes.sqlite*", "chat-store.sqlite*", "ssb" }, EstFloorp),
        new Categorie("preferences", "Préférences, moteurs de recherche, gestion des types de fichiers", new[] { "search.json.mozlz4", "handlers.json" },
            p => !EstFloorp(p) && !EstExtension(p)),
    };

    // Jamais copiés (verrous, caches, état propre au moteur ou à l'installation, mise en page de l'interface NoxBrowser)
    static readonly string[] Ignores = { "parent.lock", "lock", ".parentlock", "compatibility.ini", "addonStartup.json.lz4", "extensions.json",
        "startupCache", "cache2", "shader-cache", "datareporting", "crashes", "minidumps", "saved-telemetry-pings", "safebrowsing",
        "times.json", "sessionCheckpoints.json", "xulstore.json", "prefs.js", "user.js", "gmp-gmpopenh264", "gmp-widevinecdm",
        "security_state", "settings", "targeting.snapshot.json", "Telemetry.FailedProfileLocks.txt", "noxsession", "noxwatch", "noxguard", "chrome" };

    static StreamWriter journal;
    static bool oui;
    static string dossierSauvegardes;

    static void Log(string m) { Console.WriteLine(m); if (journal != null) { journal.WriteLine(DateTime.Now.ToString("HH:mm:ss") + " " + m); journal.Flush(); } }

    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        var opt = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var a in args)
        {
            var s = a.TrimStart('/', '-'); int i = s.IndexOf('=');
            if (i < 0) opt[s] = ""; else opt[s.Substring(0, i)] = s.Substring(i + 1).Trim('"');
        }
        oui = opt.ContainsKey("oui");
        dossierSauvegardes = opt.ContainsKey("sauvegardes") ? opt["sauvegardes"] : Path.Combine(NoxRoot(), "Sauvegardes");
        var logDir = Path.Combine(Path.GetTempPath(), "NoxBrowser-migration");
        Directory.CreateDirectory(logDir);
        var logPath = Path.Combine(logDir, "migration-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".log");
        journal = new StreamWriter(logPath, false, new UTF8Encoding(false));
        try
        {
            Log("Assistant de migration NoxBrowser @DISPLAY@ — Floorp vers NoxBrowser, entièrement local.");
            Log("Contexte : " + NoxEnv.Describe());
            if (NoxEnv.Isolated && !opt.ContainsKey("lister"))
            {
                if (!opt.ContainsKey("autoriser-isole"))
                {
                    Log("REFUS : cet outil est lancé depuis l'environnement isolé d'une autre application (" + NoxEnv.IsolatedBy() + ").");
                    Log("Ses écritures dans AppData iraient dans une copie privée, invisible pour NoxBrowser lancé depuis le bureau.");
                    Log("Lancez NoxMigration.exe vous-même, depuis l'Explorateur (dossier d'installation de NoxBrowser).");
                    return 5;
                }
                Log("ATTENTION : environnement isolé accepté (/autoriser-isole, réservé aux tests sur dossiers explicites) : résultat sans valeur pour le vrai profil.");
            }
            if (opt.ContainsKey("lister")) { Lister(); return 0; }
            string cible = opt.ContainsKey("cible") ? opt["cible"] : ChoisirProfil("NoxBrowser", NoxRoot());
            if (cible == null) return 2;
            if (opt.ContainsKey("restaurer")) return Restaurer(opt["restaurer"], cible);
            string source = opt.ContainsKey("source") ? opt["source"] : ChoisirProfil("Floorp", FloorpRoot());
            if (source == null) return 2;
            var cats = opt.ContainsKey("categories")
                ? Categories.Where(c => opt["categories"].Split(',').Select(x => x.Trim()).Contains(c.Id, StringComparer.OrdinalIgnoreCase)).ToList()
                : ChoisirCategories();
            if (cats.Count == 0) { Log("Aucune catégorie choisie : rien à faire."); return 0; }
            return Migrer(source, cible, cats);
        }
        catch (Exception e) { Log("ERREUR : " + e.Message); return 1; }
        finally { Log("Journal : " + logPath); journal.Close(); if (!oui && Environment.UserInteractive && !Console.IsInputRedirected) { Console.WriteLine("Appuyez sur Entrée pour fermer."); Console.ReadLine(); } }
    }

    static string FloorpRoot() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Floorp"); }
    static string NoxRoot() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "NoxLab", "NoxBrowser"); }

    static List<string> Profils(string root)
    {
        var res = new List<string>(); var ini = Path.Combine(root, "profiles.ini");
        if (!File.Exists(ini)) return res;
        string path = null; bool rel = true;
        foreach (var raw in File.ReadAllLines(ini).Concat(new[] { "[fin]" }))
        {
            var l = raw.Trim();
            if (l.StartsWith("[")) { if (path != null) { var p = rel ? Path.Combine(root, path.Replace('/', '\\')) : path; if (Directory.Exists(p) && File.Exists(Path.Combine(p, "prefs.js"))) res.Add(Path.GetFullPath(p)); } path = null; rel = true; }
            else if (l.StartsWith("Path=")) path = l.Substring(5);
            else if (l.StartsWith("IsRelative=")) rel = l.EndsWith("1");
        }
        return res;
    }

    static void Lister()
    {
        foreach (var kv in new[] { Tuple.Create("Floorp", FloorpRoot()), Tuple.Create("NoxBrowser", NoxRoot()) })
        {
            Log(kv.Item1 + " :");
            foreach (var p in Profils(kv.Item2)) Log("  " + p + (EstVerrouille(p) ? "  [en cours d'utilisation]" : "") + "  (" + Taille(p) / 1048576 + " Mo)");
        }
    }

    static string ChoisirProfil(string nom, string root)
    {
        var ps = Profils(root);
        if (ps.Count == 0) { Log("Aucun profil " + nom + " trouvé dans " + root + (nom == "NoxBrowser" ? ". Lancez NoxBrowser une fois puis fermez-le." : ".")); return null; }
        if (ps.Count == 1 && oui) return ps[0];
        if (oui) { Log("Plusieurs profils " + nom + " : précisez-le avec /" + (nom == "Floorp" ? "source" : "cible") + "=<dossier>."); return null; }
        Console.WriteLine(); Console.WriteLine("Profils " + nom + " :");
        for (int i = 0; i < ps.Count; i++) Console.WriteLine("  " + (i + 1) + ". " + ps[i] + "  (" + Taille(ps[i]) / 1048576 + " Mo, modifié le " + File.GetLastWriteTime(Path.Combine(ps[i], "prefs.js")).ToString("dd/MM/yyyy HH:mm") + ")");
        Console.Write("Numéro du profil " + nom + " à utiliser (Entrée = annuler) : ");
        int n; return int.TryParse(Console.ReadLine(), out n) && n >= 1 && n <= ps.Count ? ps[n - 1] : null;
    }

    static List<Categorie> ChoisirCategories()
    {
        if (oui) return Categories.ToList();
        Console.WriteLine(); Console.WriteLine("Données à migrer :");
        for (int i = 0; i < Categories.Length; i++) Console.WriteLine("  " + (i + 1) + ". " + Categories[i].Libelle);
        Console.Write("Numéros séparés par des virgules (Entrée = tout) : ");
        var r = (Console.ReadLine() ?? "").Trim();
        if (r == "") return Categories.ToList();
        var res = new List<Categorie>(); int n;
        foreach (var x in r.Split(',')) if (int.TryParse(x.Trim(), out n) && n >= 1 && n <= Categories.Length) res.Add(Categories[n - 1]);
        return res;
    }

    static bool Confirmer(string q)
    {
        if (oui) return true;
        Console.Write(q + " [o/N] "); var r = (Console.ReadLine() ?? "").Trim().ToLowerInvariant();
        return r == "o" || r == "oui" || r == "y";
    }

    static bool EstVerrouille(string profil)
    {
        var lk = Path.Combine(profil, "parent.lock");
        if (!File.Exists(lk)) return false;
        try { using (new FileStream(lk, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) return false; }
        catch (IOException) { return true; }
        catch (UnauthorizedAccessException) { return true; }
    }

    static long Taille(string d)
    {
        try { return new DirectoryInfo(d).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length); } catch { return 0; }
    }

    static bool Correspond(string nom, string motif)
    {
        return motif.EndsWith("*") ? nom.StartsWith(motif.TrimEnd('*'), StringComparison.OrdinalIgnoreCase) : string.Equals(nom, motif, StringComparison.OrdinalIgnoreCase);
    }

    static int Migrer(string source, string cible, List<Categorie> cats)
    {
        source = Path.GetFullPath(source).TrimEnd('\\'); cible = Path.GetFullPath(cible).TrimEnd('\\');
        if (string.Equals(source, cible, StringComparison.OrdinalIgnoreCase)) { Log("La source et la cible sont le même dossier : refusé."); return 2; }
        foreach (var p in new[] { source, cible })
            if (!File.Exists(Path.Combine(p, "prefs.js"))) { Log("Ce dossier n'est pas un profil de navigateur : " + p); return 2; }
        if (EstVerrouille(source)) { Log("Floorp utilise encore ce profil : fermez Floorp puis relancez l'assistant."); return 3; }
        if (EstVerrouille(cible)) { Log("NoxBrowser utilise encore ce profil : fermez NoxBrowser puis relancez l'assistant."); return 3; }

        Log("Source (Floorp, lecture seule) : " + source);
        Log("Cible (NoxBrowser)             : " + cible);
        Log("Catégories : " + string.Join(", ", cats.Select(c => c.Id)));
        Log("Le profil Floorp ne sera pas modifié. Le profil NoxBrowser sera sauvegardé entièrement avant la copie.");
        if (!Confirmer("Lancer la migration ?")) { Log("Annulé, rien n'a été modifié."); return 0; }

        // 1. Sauvegarde intégrale de la cible
        var sauvegardes = dossierSauvegardes;
        var sauvegarde = Path.Combine(sauvegardes, "profil-avant-migration-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"));
        CopierDossier(cible, sauvegarde, null);
        long tc = Taille(cible), ts = Taille(sauvegarde);
        if (tc != ts) { Log("Sauvegarde incomplète (" + ts + " octets sur " + tc + ") : migration annulée, rien n'a été modifié."); return 1; }
        File.WriteAllText(Path.Combine(sauvegarde, "SAUVEGARDE-NOXBROWSER.txt"), "Sauvegarde du profil " + cible + " le " + DateTime.Now.ToString("s") + Environment.NewLine + "Restaurer : NoxMigration.exe /restaurer=\"" + sauvegarde + "\" /cible=\"" + cible + "\"" + Environment.NewLine);
        Log("Sauvegarde : " + sauvegarde + " (" + ts / 1048576 + " Mo, vérifiée)");

        // 2. Copie par catégorie
        var entrees = new DirectoryInfo(source).GetFileSystemInfos();
        var traites = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        bool reinstallerDistribution = false;
        foreach (var c in cats)
        {
            int nb = 0; long octets = 0;
            foreach (var e in entrees)
            {
                if (Ignores.Contains(e.Name, StringComparer.OrdinalIgnoreCase) || !c.Motifs.Any(m => Correspond(e.Name, m))) continue;
                var dest = Path.Combine(cible, e.Name);
                if (e is DirectoryInfo)
                {
                    if (Directory.Exists(dest)) Directory.Delete(dest, true);
                    CopierDossier(e.FullName, dest, null); octets += Taille(dest);
                }
                else { CopierFichier(e.FullName, dest); octets += ((FileInfo)e).Length; }
                traites.Add(e.Name); nb++;
            }
            // Bases SQLite : ne pas laisser dans la cible un journal -wal/-shm qui ne correspond plus à la base copiée
            foreach (var m in c.Motifs.Where(x => x.EndsWith(".sqlite*")))
            {
                var bas = m.TrimEnd('*');
                foreach (var suf in new[] { "-wal", "-shm" })
                    if (!File.Exists(Path.Combine(source, bas + suf)) && File.Exists(Path.Combine(cible, bas + suf)) && traites.Contains(bas))
                        File.Delete(Path.Combine(cible, bas + suf));
            }
            if (c.Id == "extensions")
            {
                // Base des modules de Floorp reprise telle quelle (comme lors d'une copie de profil) : sans elle, les
                // extensions retrouvées dans le dossier seraient traitées comme « installées par un tiers » et désactivées.
                foreach (var f in new[] { "extensions.json", "addonStartup.json.lz4" })
                {
                    if (File.Exists(Path.Combine(source, f))) CopierFichier(Path.Combine(source, f), Path.Combine(cible, f));
                    else if (File.Exists(Path.Combine(cible, f))) File.Delete(Path.Combine(cible, f));
                }
                // Modules fournis par NoxBrowser (paquet de langue français…) : réinstallés au prochain démarrage
                // (compatibility.ini absent = vérification complète ; marqueurs installedDistroAddon retirés plus bas).
                if (File.Exists(Path.Combine(cible, "compatibility.ini"))) File.Delete(Path.Combine(cible, "compatibility.ini"));
                reinstallerDistribution = true;
            }
            Log(string.Format("  {0} : {1} élément(s), {2:0.0} Mo", c.Libelle, nb, octets / 1048576.0));
        }

        // CSS personnel de Floorp (userChrome/userContent) : conservé à part, jamais appliqué automatiquement,
        // pour ne pas modifier l'identité graphique de NoxBrowser.
        if (cats.Any(c => c.Id == "floorp") && Directory.Exists(Path.Combine(source, "chrome")))
        {
            var dc = Path.Combine(cible, "chrome-floorp-importe");
            if (Directory.Exists(dc)) Directory.Delete(dc, true);
            CopierDossier(Path.Combine(source, "chrome"), dc, null);
            Log("  CSS personnel de Floorp : conservé dans « chrome-floorp-importe », inactif (" + (CssPersonnalise(dc) ? "contient des règles personnelles, à reprendre manuellement si souhaité" : "modèle vide de Floorp, rien à reprendre") + ")");
        }

        // 3. Préférences (fusion : les préférences propres à NoxBrowser et à l'installation sont conservées)
        var filtres = cats.Where(c => c.Prefs != null).ToList();
        if (filtres.Count > 0)
        {
            var protegees = new List<string>();
            int n = FusionnerPrefs(Path.Combine(source, "prefs.js"), Path.Combine(cible, "prefs.js"), p => filtres.Any(c => c.Prefs(p)), protegees);
            Log("  Préférences fusionnées : " + n);
            if (protegees.Count > 0)
                Log("  Préférences non importées pour préserver les protections et l'identité de NoxBrowser : " + protegees.Count + " (" + string.Join(", ", protegees.Select(Famille).Distinct().OrderBy(x => x)) + ")");
        }
        if (cats.Any(c => c.Id == "floorp")) FusionnerPanneaux(Path.Combine(source, "prefs.js"), Path.Combine(cible, "prefs.js"));
        if (cats.Any(c => c.Id == "extensions")) RapportExtensions(Path.Combine(cible, "extensions.json"));
        if (reinstallerDistribution)
        {
            var pj = Path.Combine(cible, "prefs.js");
            var lignes = File.ReadAllLines(pj, Encoding.UTF8).Where(l => !l.StartsWith("user_pref(\"extensions.installedDistroAddon.")).ToArray();
            File.WriteAllText(pj, string.Join("\n", lignes) + "\n", new UTF8Encoding(false));
            Log("  Modules fournis par NoxBrowser (paquet de langue) : réinstallés au prochain démarrage");
        }

        var nonMigres = entrees.Where(e => !traites.Contains(e.Name) && !Ignores.Contains(e.Name, StringComparer.OrdinalIgnoreCase)
            && !Categories.Any(c => c.Motifs.Any(m => Correspond(e.Name, m)))).Select(e => e.Name).ToList();
        if (nonMigres.Count > 0) Log("  Non migrés (caches ou données sans équivalent connu) : " + string.Join(", ", nonMigres));
        Log("Migration terminée. Lancez NoxBrowser pour vérifier. En cas de problème : NoxMigration.exe /restaurer=\"" + sauvegarde + "\" /cible=\"" + cible + "\"");
        return 0;
    }

    static readonly Regex PrefLigne = new Regex("^user_pref\\(\"((?:[^\"\\\\]|\\\\.)*)\",\\s*(.*)\\);\\s*$");

    static string Famille(string nom)
    {
        var x = PrefsSecurite.Concat(PrefsIdentite).FirstOrDefault(nom.StartsWith);
        return x == null ? nom : x.TrimEnd('.');
    }

    static int FusionnerPrefs(string src, string dst, Func<string, bool> garder, List<string> protegees)
    {
        var ordre = new List<string>(); var val = new Dictionary<string, string>();
        foreach (var l in File.ReadAllLines(dst, Encoding.UTF8))
        { var m = PrefLigne.Match(l); if (m.Success) { if (!val.ContainsKey(m.Groups[1].Value)) ordre.Add(m.Groups[1].Value); val[m.Groups[1].Value] = l; } }
        int n = 0;
        foreach (var l in File.ReadAllLines(src, Encoding.UTF8))
        {
            var m = PrefLigne.Match(l); if (!m.Success) continue;
            var nom = m.Groups[1].Value;
            if (PrefsExclues.Any(x => nom.StartsWith(x)) || !garder(nom)) continue;
            if (PrefsSecurite.Any(x => nom.StartsWith(x)) || PrefsIdentite.Any(x => nom.StartsWith(x))) { protegees.Add(nom); continue; }
            if (!val.ContainsKey(nom)) ordre.Add(nom);
            val[nom] = l; n++;
        }
        var sb = new StringBuilder();
        sb.Append("// Mozilla User Preferences\n\n// Fusionné par l'assistant de migration NoxBrowser le " + DateTime.Now.ToString("s") + "\n\n");
        foreach (var k in ordre) sb.Append(val[k]).Append('\n');
        var tmp = dst + ".nox-tmp";
        File.WriteAllText(tmp, sb.ToString(), new UTF8Encoding(false));
        File.Copy(tmp, dst, true); File.Delete(tmp);
        return n;
    }

    static bool CssPersonnalise(string dossier)
    {
        foreach (var f in Directory.GetFiles(dossier, "*.css", SearchOption.AllDirectories))
        {
            var t = Regex.Replace(File.ReadAllText(f), @"/\*[\s\S]*?\*/", "");
            t = Regex.Replace(t, @"@charset[^;]*;|@-moz-document[^{]*\{|[\s{}]", "");
            if (t.Length > 0) return true;
        }
        return false;
    }

    // Valeur d'une préférence chaîne de prefs.js (null si absente)
    static string LirePrefChaine(string prefs, string nom)
    {
        var js = new JavaScriptSerializer();
        foreach (var l in File.ReadAllLines(prefs, Encoding.UTF8))
        {
            var m = PrefLigne.Match(l);
            if (m.Success && m.Groups[1].Value == nom) { try { return js.Deserialize<string>(m.Groups[2].Value); } catch { return null; } }
        }
        return null;
    }

    static string CleUrl(object u)
    {
        var s = (u as string ?? "").Trim().ToLowerInvariant();
        s = Regex.Replace(s, "^https?://(www\\.)?", "");
        return s.TrimEnd('/');
    }

    /// Panneaux latéraux : ceux de Floorp (dans leur ordre) + les panneaux IA de NoxBrowser absents, sans doublon.
    /// La disposition de NoxBrowser (barre à gauche, panneaux conservés quand ils sont masqués) est gardée.
    static void FusionnerPanneaux(string src, string dst)
    {
        var js = new JavaScriptSerializer();
        var fl = LirePrefChaine(src, "floorp.panelSidebar.data");
        var nox = LirePrefChaine(dst, "floorp.panelSidebar.data") ?? PanneauxNox;
        if (fl == null) { Log("  Panneaux latéraux : aucun dans Floorp, panneaux de NoxBrowser conservés"); return; }
        List<object> lf, ln;
        try
        {
            lf = ((System.Collections.ArrayList)js.Deserialize<Dictionary<string, object>>(fl)["data"]).Cast<object>().ToList();
            ln = ((System.Collections.ArrayList)js.Deserialize<Dictionary<string, object>>(nox)["data"]).Cast<object>().ToList();
        }
        catch (Exception e) { Log("  Panneaux latéraux : format inattendu (" + e.GetType().Name + "), panneaux de NoxBrowser conservés"); return; }
        var res = new List<object>(); var vus = new HashSet<string>(); var ids = new HashSet<string>();
        int deFloorp = 0, ajoutes = 0;
        foreach (var o in lf.Concat(ln))
        {
            var d = o as Dictionary<string, object>; if (d == null) continue;
            object u, id; d.TryGetValue("url", out u); d.TryGetValue("id", out id);
            var k = CleUrl(u);
            if (k == "" || vus.Contains(k) || (id != null && ids.Contains(id.ToString()))) continue;
            vus.Add(k); if (id != null) ids.Add(id.ToString());
            res.Add(d);
            if (lf.Contains(o)) deFloorp++; else ajoutes++;
        }
        var valeur = js.Serialize(new Dictionary<string, object> { { "data", res } });
        EcrirePref(dst, "floorp.panelSidebar.data", js.Serialize(valeur));
        Log("  Panneaux latéraux : " + res.Count + " (" + deFloorp + " de Floorp, " + ajoutes + " panneaux IA de NoxBrowser ajoutés) ; barre à gauche, panneaux conservés quand ils sont masqués");
    }

    static void EcrirePref(string prefs, string nom, string valeurJs)
    {
        var lignes = File.ReadAllLines(prefs, Encoding.UTF8).ToList();
        var nl = "user_pref(\"" + nom + "\", " + valeurJs + ");";
        int i = lignes.FindIndex(l => { var m = PrefLigne.Match(l); return m.Success && m.Groups[1].Value == nom; });
        if (i >= 0) lignes[i] = nl; else lignes.Add(nl);
        var tmp = prefs + ".nox-tmp";
        File.WriteAllText(tmp, string.Join("\n", lignes) + "\n", new UTF8Encoding(false));
        File.Copy(tmp, prefs, true); File.Delete(tmp);
    }

    /// Rapport des extensions migrées : noms et état uniquement (aucune donnée d'extension n'est lue).
    static void RapportExtensions(string extJson)
    {
        if (!File.Exists(extJson)) { Log("  Extensions : aucune"); return; }
        try
        {
            var js = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            var d = js.Deserialize<Dictionary<string, object>>(File.ReadAllText(extJson, Encoding.UTF8));
            var addons = ((System.Collections.ArrayList)d["addons"]).Cast<Dictionary<string, object>>()
                .Where(a => (a["location"] as string) == "app-profile" && (a["type"] as string) == "extension").ToList();
            Log("  Extensions migrées : " + addons.Count);
            foreach (var a in addons)
            {
                object loc, name = null, signed, active;
                if (a.TryGetValue("defaultLocale", out loc) && loc is Dictionary<string, object>) ((Dictionary<string, object>)loc).TryGetValue("name", out name);
                a.TryGetValue("signedState", out signed); a.TryGetValue("active", out active);
                int sg = signed is int ? (int)signed : -99;
                string etatSig = sg >= 2 ? "signée" : sg == 0 ? "NON signée : sera désactivée par NoxBrowser" : sg == -2 ? "signature invalide : sera désactivée" : "signature non vérifiée";
                Log("    - " + (name ?? a["id"]) + " : " + etatSig + ((active is bool && (bool)active) ? "" : ", inactive dans Floorp"));
            }
        }
        catch (Exception e) { Log("  Extensions : rapport impossible (" + e.GetType().Name + ")"); }
    }

    static void CopierFichier(string a, string b)
    {
        // Lecture en partage : la source n'est jamais ouverte en écriture
        using (var i = new FileStream(a, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        using (var o = new FileStream(b, FileMode.Create, FileAccess.Write, FileShare.None)) i.CopyTo(o);
        File.SetLastWriteTimeUtc(b, File.GetLastWriteTimeUtc(a));
    }

    static void CopierDossier(string a, string b, Func<string, bool> filtre)
    {
        Directory.CreateDirectory(b);
        foreach (var f in Directory.GetFiles(a))
        {
            var n = Path.GetFileName(f);
            if (n.Equals("parent.lock", StringComparison.OrdinalIgnoreCase) || (filtre != null && !filtre(n))) continue;
            CopierFichier(f, Path.Combine(b, n));
        }
        foreach (var d in Directory.GetDirectories(a)) CopierDossier(d, Path.Combine(b, Path.GetFileName(d)), filtre);
    }

    static int Restaurer(string sauvegarde, string cible)
    {
        cible = Path.GetFullPath(cible).TrimEnd('\\');
        if (!File.Exists(Path.Combine(sauvegarde, "SAUVEGARDE-NOXBROWSER.txt"))) { Log("Ce dossier n'est pas une sauvegarde de l'assistant : " + sauvegarde); return 2; }
        if (EstVerrouille(cible)) { Log("NoxBrowser utilise encore ce profil : fermez-le d'abord."); return 3; }
        if (!Confirmer("Remplacer le profil " + cible + " par la sauvegarde " + sauvegarde + " ? (le profil actuel est conservé à côté)")) return 0;
        var cote = cible + ".apres-migration-" + DateTime.Now.ToString("yyyyMMdd-HHmmss");
        Directory.Move(cible, cote);
        CopierDossier(sauvegarde, cible, n => n != "SAUVEGARDE-NOXBROWSER.txt");
        Log("Profil restauré. L'état migré est conservé dans " + cote + " (à supprimer manuellement une fois vérifié).");
        return 0;
    }
}
