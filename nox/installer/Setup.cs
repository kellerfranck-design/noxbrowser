// SPDX-License-Identifier: MPL-2.0
// Installateur / désinstalleur de NoxBrowser (Windows, par utilisateur, sans droits administrateur).
// Compilé par scripts\package\build_installer.py avec csc.exe (.NET Framework, fourni par Windows).
//
// Installation (NoxBrowser-<version>-setup.exe, archive du programme intégrée en ressource) :
//   - dossier : %LOCALAPPDATA%\Programs\NoxBrowser par défaut (aucun droit administrateur), ou celui choisi dans la
//     fenêtre d'installation (0.8.2 : vide ou nouveau, ou une installation NoxBrowser existante ; accessible en écriture) ;
//   - remplacement atomique : la nouvelle version est extraite dans core.new, puis core devient
//     core.previous (gardée pour un retour arrière) et core.new devient core ;
//   - le profil (%APPDATA%\NoxLab\NoxBrowser) n'est jamais touché par une installation ;
//   - raccourcis menu Démarrer (+ Bureau sur demande) avec l'identifiant de barre des tâches
//     NoxBrowser ; entrée « Applications installées » ; le navigateur par défaut n'est pas changé.
// Désinstallation (Uninstall.exe, même source sans archive) : demande s'il faut conserver les
// données personnelles (oui par défaut) ; sinon le profil va dans la Corbeille.
// Options : /S (silencieux), /desktop, /keepdata (défaut) ou /removedata (NB-05c : ignoré avec /S), /rollback, /dir=<dossier>.
// NB-06 : /rollback [/profil=<dossier>] [/restaurer-profil] — voir « garde du profil lors d'un changement de moteur ».
// NB-06b : /rollback accepte aussi /attendre=<pid> et /relancer (retour arrière lancé depuis les Paramètres).
// NB-05d : l'installation ne migre aucune donnée et ne crée aucun profil ; Gecko crée le profil au premier lancement.
// NB-05e, NoxUpdate (mise à jour lancée depuis le navigateur) :
//   /maj               silencieux, un échec est expliqué au navigateur (noxupdate\echec-<version>.json) ;
//   /attendre=<pid>    attend la fermeture du navigateur (10 min au plus) avant de toucher au programme ;
//   /portable          met à jour une copie portable (portable.ini, Data\ jamais touchés ; ni registre ni raccourcis) ;
//   /relancer          relance NoxBrowser après l'installation ;
//   /profil=<dossier>  ... sur ce profil (celui qui était ouvert : la mise à jour rouvre toujours le même profil) ;
//   /verifier          attend que la nouvelle version confirme son démarrage (noxupdate\ok-<version>.json, écrit par
//                      NoxUpdate) ; sans confirmation en 3 min : arrêt de CETTE installation, retour à core.previous,
//                      relance de la version précédente ;
//   /sans-integration  tests uniquement : ni registre, ni raccourcis, ni contrôle des profils.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("@TITLE@")]
[assembly: AssemblyCompany("NoxLab")]
[assembly: AssemblyProduct("NoxBrowser")]
[assembly: AssemblyCopyright("NoxLab - MPL-2.0")]
[assembly: AssemblyVersion("@VERSION4@")]
[assembly: AssemblyFileVersion("@VERSION4@")]
[assembly: AssemblyInformationalVersion("@DISPLAY@")]

static class Setup
{
    const string Version = "@VERSION@";
    const string Display = "@DISPLAY@";
    const string Aumid = "@AUMID@";
    const string UninstKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\NoxBrowser";
    // Clé lue par le moteur (Firefox, WinTaskbar) pour l'identifiant de barre des tâches,
    // valeur nommée par le dossier du moteur. Seule la valeur de NoxBrowser y est écrite.
    const string TaskbarKey = @"Software\Mozilla\NoxBrowser\TaskBarIDs"; // WinTaskbar.cpp: Software\Mozilla\<appinfo.name>\TaskBarIDs

    static bool Silent;
    static StreamWriter Log;

    static string DefaultDir() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "NoxBrowser"); }
    static string ProfileRoot() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "NoxLab", "NoxBrowser"); }
    static string StartMenuLink() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "NoxBrowser.lnk"); }
    static string DesktopLink() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "NoxBrowser.lnk"); }
    // Outils facultatifs, dans un dossier à part du menu Démarrer
    static string ToolsFolder() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "NoxBrowser - outils"); }
    static string ProfileManagerLink() { return Path.Combine(ToolsFolder(), "Gestionnaire de profils NoxBrowser.lnk"); }
    static string FloorpImportLink() { return Path.Combine(ToolsFolder(), "Importer depuis Floorp (NoxMigration).lnk"); }

    static void Say(string m) { if (Log != null) { Log.WriteLine(DateTime.Now.ToString("HH:mm:ss ") + m); Log.Flush(); } }
    static void Info(string m) { Say(m); if (!Silent) MessageBox.Show(m, "NoxBrowser " + Display, MessageBoxButtons.OK, MessageBoxIcon.Information); }
    static int Fail(string m) { Say("ERREUR " + m); if (!Silent) MessageBox.Show(m, "NoxBrowser " + Display, MessageBoxButtons.OK, MessageBoxIcon.Error); return 1; }

    static string Arg(string[] args, string name)
    {
        foreach (var a in args) if (a.StartsWith("/" + name + "=", StringComparison.OrdinalIgnoreCase)) return a.Substring(name.Length + 2).Trim('"');
        return null;
    }
    static bool Flag(string[] args, string name)
    {
        foreach (var a in args) if (string.Equals(a, "/" + name, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    // Processus NoxBrowser en cours (moteur lancé depuis ce dossier)
    static List<Process> Running(string dir)
    {
        var list = new List<Process>();
        // NB-05c : moteur renommé noxbrowser.exe (floorp.exe dans les versions ≤ 0.1.1 et dans core.previous).
        // Seuls les processus du moteur (dossier core) comptent : le lanceur NoxBrowser.exe se ferme seul.
        // NB-05e : chemin lu par QueryFullProcessImageName (droit minimal) : MainModule échoue sur les processus de
        // contenu du bac à sable, qui n'étaient donc pas vus alors qu'ils gardent des fichiers du moteur ouverts.
        string coreDir = Path.Combine(dir, "core") + "\\";
        foreach (var name in new[] { "noxbrowser", "floorp" })
            foreach (var p in Process.GetProcessesByName(name))
            {
                string path = ImagePath(p.Id);
                if (path != null && path.StartsWith(coreDir, StringComparison.OrdinalIgnoreCase)) list.Add(p);
            }
        return list;
    }

    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    static string ImagePath(int pid)
    {
        IntPtr h = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
        if (h == IntPtr.Zero) return null;
        try { var sb = new StringBuilder(1024); int n = sb.Capacity; return QueryFullProcessImageName(h, 0, sb, ref n) ? sb.ToString(0, n) : null; }
        finally { CloseHandle(h); }
    }

    // Déplacement d'un dossier du moteur : nouvelles tentatives pendant 30 s (processus qui finissent de se fermer,
    // antivirus qui lit un fichier) ; rien n'est forcé.
    static void MoveDir(string from, string to)
    {
        for (int i = 0; ; i++)
        {
            try { Directory.Move(from, to); return; }
            catch (IOException) { if (i >= 60) throw; }
            catch (UnauthorizedAccessException) { if (i >= 60) throw; }
            if (i == 0) Say("dossier encore utilisé (" + Path.GetFileName(from) + ") : nouvelles tentatives");
            System.Threading.Thread.Sleep(500);
        }
    }
    static bool EnsureClosed(string dir)
    {
        while (Running(dir).Count > 0)
        {
            if (Silent) return false;
            var r = MessageBox.Show("NoxBrowser est ouvert. Fermez-le, puis cliquez sur Réessayer.", "NoxBrowser",
                MessageBoxButtons.RetryCancel, MessageBoxIcon.Warning);
            if (r != DialogResult.Retry) return false;
        }
        return true;
    }

    // ---------------- 0.8.2 : fenêtre d'installation ----------------

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    sealed class Choix { public string Dir; public bool Desktop; public bool Default; }

    static bool IsNoxInstall(string d)
    {
        try { return File.Exists(Path.Combine(d, "NoxBrowser.exe")) && Directory.Exists(Path.Combine(d, "core")); } catch { return false; }
    }

    /** Dossier de l'installation inscrite dans « Applications installées », s'il contient bien NoxBrowser. */
    static string RegisteredDir()
    {
        try
        {
            using (var k = Registry.CurrentUser.OpenSubKey(UninstKey))
            {
                string v = k == null ? null : k.GetValue("InstallLocation") as string;
                return v != null && IsNoxInstall(v) ? v.TrimEnd('\\') : null;
            }
        }
        catch { return null; }
    }

    /** Contrôle du dossier choisi : null si utilisable (chemin complet dans full), sinon l'explication. */
    static string CheckDir(string input, out string full)
    {
        full = null;
        input = (input ?? "").Trim().Trim('"');
        if (input.Length == 0) return "Indiquez un dossier d'installation.";
        if (input.Length < 3 || input[1] != ':' || (input[2] != '\\' && input[2] != '/')) return "Indiquez un chemin complet sur un disque de ce PC, par exemple D:\\Jeux\\NoxBrowser.";
        try { full = Path.GetFullPath(input).TrimEnd('\\'); } catch { return "Ce chemin n'est pas valide."; }
        if (full.Length <= 3) return "Choisissez un dossier, pas la racine d'un disque.";
        string win = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        if (full.StartsWith(win, StringComparison.OrdinalIgnoreCase)) return "Le dossier de Windows ne peut pas accueillir NoxBrowser.";
        if ((full + "\\").StartsWith(ProfileRoot() + "\\", StringComparison.OrdinalIgnoreCase) || (ProfileRoot() + "\\").StartsWith(full + "\\", StringComparison.OrdinalIgnoreCase))
            return "Ce dossier contient votre profil NoxBrowser (favoris, mots de passe) : choisissez-en un autre.";
        bool existe = Directory.Exists(full);
        if (existe && !IsNoxInstall(full) && Directory.EnumerateFileSystemEntries(full).Any())
            return "Ce dossier contient déjà d'autres fichiers.\n\nChoisissez un dossier vide ou nouveau, par exemple :\n" + Path.Combine(full, "NoxBrowser") +
                "\n\nÀ la désinstallation, le dossier de NoxBrowser est supprimé en entier : il ne doit rien contenir d'autre.";
        // premier dossier qui n'existe pas encore : retiré après l'essai d'écriture (recréé par l'installation)
        string premier = full;
        while (!existe) { string parent = Path.GetDirectoryName(premier); if (parent == null || Directory.Exists(parent)) break; premier = parent; }
        try
        {
            Directory.CreateDirectory(full);
            string t = Path.Combine(full, ".noxbrowser-essai");
            File.WriteAllText(t, "ok");
            File.Delete(t);
            if (!existe) Directory.Delete(premier, true);
        }
        catch (UnauthorizedAccessException)
        {
            return "Windows refuse l'écriture dans ce dossier : il demande des droits administrateur (comme « Program Files »).\n\n" +
                "NoxBrowser s'installe sans droits administrateur : choisissez un dossier de votre compte ou d'un autre disque.";
        }
        catch (Exception e) { return "Dossier inaccessible : " + e.Message; }
        return null;
    }

    static Choix InstallDialog(string dir, string apercu = null)
    {
        try { SetProcessDPIAware(); } catch { }
        Application.EnableVisualStyles();
        var ui = new System.Drawing.Font("Segoe UI", 9.75f);
        var gris = System.Drawing.Color.FromArgb(96, 93, 88);
        var f = new Form
        {
            Text = "Installation de NoxBrowser", FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
            StartPosition = FormStartPosition.CenterScreen, Font = ui, BackColor = System.Drawing.Color.White, ShowInTaskbar = true,
        };
        f.SuspendLayout();
        // Échelle calculée ici (écrans à 125 %, 150 %…) : positions données pour 96 ppp, polices en points
        f.AutoScaleMode = AutoScaleMode.None;
        float k = 1f;
        try { using (var g = f.CreateGraphics()) k = g.DpiX / 96f; } catch { }
        Func<int, int, System.Drawing.Point> P = (x, y) => new System.Drawing.Point((int)Math.Round(x * k), (int)Math.Round(y * k));
        Func<int, int, System.Drawing.Size> Z = (w, h) => new System.Drawing.Size((int)Math.Round(w * k), (int)Math.Round(h * k));
        f.ClientSize = Z(580, 430);
        try { f.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        var tete = new Panel { Location = P(0, 0), Size = Z(580, 76), BackColor = System.Drawing.Color.FromArgb(14, 14, 13) };
        var logo = new PictureBox { Location = P(22, 18), Size = Z(40, 40), SizeMode = PictureBoxSizeMode.Zoom };
        try { logo.Image = f.Icon.ToBitmap(); } catch { }
        var titre = new Label { Text = "Installer NoxBrowser", AutoSize = true, Location = P(74, 14),
            Font = new System.Drawing.Font("Segoe UI", 14f, System.Drawing.FontStyle.Bold), ForeColor = System.Drawing.Color.FromArgb(236, 231, 220) };
        var sous = new Label { Text = "Version " + Display + "  ·  La passion du jeu. La liberté du Web.", AutoSize = true, Location = P(76, 46),
            ForeColor = System.Drawing.Color.FromArgb(201, 197, 188) };
        tete.Controls.AddRange(new Control[] { logo, titre, sous });

        var intro = new Label { Location = P(22, 92), Size = Z(536, 40),
            Text = "NoxBrowser s'installe pour votre compte Windows, sans droits administrateur. Il ne modifie aucun autre navigateur." };
        var lDir = new Label { Text = "Dossier d'installation", AutoSize = true, Location = P(22, 146),
            Font = new System.Drawing.Font("Segoe UI", 9.75f, System.Drawing.FontStyle.Bold) };
        var txt = new TextBox { Text = dir, Location = P(22, 170), Size = Z(426, 26) };
        var parcourir = new Button { Text = "Parcourir…", Location = P(456, 168), Size = Z(102, 30) };
        var etat = new Label { Location = P(22, 204), Size = Z(536, 38), ForeColor = gris };
        var bureau = new CheckBox { Text = "Créer un raccourci sur le Bureau", Checked = true, AutoSize = true, Location = P(24, 246) };
        // 0.8.6 : navigateur par défaut proposé à l'installation, par la page officielle des Paramètres Windows
        var defaut = new CheckBox { Text = "Faire de NoxBrowser mon navigateur par défaut (à confirmer dans Windows)", Checked = true, AutoSize = true, Location = P(24, 272) };
        var profil = new Label { Location = P(22, 306), Size = Z(536, 56), ForeColor = gris,
            Text = "Vos favoris, mots de passe et sessions restent dans votre profil, séparé du programme :\n" + ProfileRoot() +
                "\nVous pourrez importer les données d'un autre navigateur depuis NoxHub." };
        var trait = new Label { Location = P(0, 372), Size = Z(580, 1), BackColor = System.Drawing.Color.FromArgb(222, 218, 210) };
        var installer = new Button { Text = "Installer", Location = P(352, 384), Size = Z(100, 32),
            FlatStyle = FlatStyle.Flat, BackColor = System.Drawing.Color.FromArgb(224, 57, 43), ForeColor = System.Drawing.Color.White,
            Font = new System.Drawing.Font("Segoe UI", 9.75f, System.Drawing.FontStyle.Bold) };
        installer.FlatAppearance.BorderSize = 0;
        var annuler = new Button { Text = "Annuler", Location = P(460, 384), Size = Z(98, 32), DialogResult = DialogResult.Cancel };
        f.Controls.AddRange(new Control[] { tete, intro, lDir, txt, parcourir, etat, bureau, defaut, profil, trait, installer, annuler });
        f.AcceptButton = installer;
        f.CancelButton = annuler;

        Action majEtat = () =>
        {
            string d = txt.Text.Trim().Trim('"');
            etat.Text = d.Length > 0 && IsNoxInstall(d)
                ? "NoxBrowser est déjà installé ici : cette version le remplace, et l'ancienne est gardée pour un retour arrière."
                : "Nouvelle installation. Le dossier doit être vide ou nouveau ; il est supprimé en entier à la désinstallation.";
        };
        txt.TextChanged += (s, e) => majEtat();
        majEtat();
        parcourir.Click += (s, e) =>
        {
            using (var fb = new FolderBrowserDialog { Description = "Choisissez l'emplacement de NoxBrowser. Un dossier « NoxBrowser » y est créé si besoin.", ShowNewFolderButton = true })
            {
                try
                {
                    string cur = txt.Text.Trim().Trim('"');
                    while (cur.Length > 3 && !Directory.Exists(cur)) cur = Path.GetDirectoryName(cur) ?? "";
                    if (Directory.Exists(cur)) fb.SelectedPath = cur;
                }
                catch { }
                if (fb.ShowDialog(f) != DialogResult.OK) return;
                string p = fb.SelectedPath.TrimEnd('\\');
                if (!IsNoxInstall(p) && !string.Equals(Path.GetFileName(p), "NoxBrowser", StringComparison.OrdinalIgnoreCase)) p = Path.Combine(p, "NoxBrowser");
                txt.Text = p;
            }
        };
        Choix res = null;
        installer.Click += (s, e) =>
        {
            string full, err = CheckDir(txt.Text, out full);
            if (err != null) { MessageBox.Show(f, err, "NoxBrowser " + Display, MessageBoxButtons.OK, MessageBoxIcon.Warning); txt.Focus(); return; }
            string reg = RegisteredDir();
            if (reg != null && !string.Equals(reg, full, StringComparison.OrdinalIgnoreCase) &&
                MessageBox.Show(f, "NoxBrowser est déjà installé dans :\n" + reg + "\n\nUne seconde copie sera installée dans :\n" + full +
                    "\n\nLe menu Démarrer et « Applications installées » désigneront la nouvelle. Pour déplacer NoxBrowser, désinstallez plutôt l'ancienne copie d'abord (votre profil est conservé).\n\nInstaller quand même une seconde copie ?",
                    "NoxBrowser " + Display, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            res = new Choix { Dir = full, Desktop = bureau.Checked, Default = defaut.Checked };
            f.DialogResult = DialogResult.OK;
        };
        f.ResumeLayout(false);
        if (apercu != null)
        {
            // Tests : image de la fenêtre, hors écran, sans rien installer
            f.StartPosition = FormStartPosition.Manual;
            f.Location = new System.Drawing.Point(-5000, -5000);
            f.Shown += (s, e) =>
            {
                using (var b = new System.Drawing.Bitmap(f.Width, f.Height)) { f.DrawToBitmap(b, new System.Drawing.Rectangle(0, 0, f.Width, f.Height)); b.Save(apercu, System.Drawing.Imaging.ImageFormat.Png); }
                f.Close();
            };
        }
        f.ShowDialog();
        f.Dispose();
        return res;
    }

    [STAThread]
    static int Main(string[] args)
    {
        Silent = Flag(args, "S") || Flag(args, "maj");
        bool hasPayload = Assembly.GetExecutingAssembly().GetManifestResourceInfo("payload.zip") != null;
        // 0.8.2 : sans /dir, une installation existante est mise à jour là où elle se trouve
        string dir = Arg(args, "dir") ?? (hasPayload ? (RegisteredDir() ?? DefaultDir()) : AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'));
        // NB-05e : lancé par NoxUpdate, le programme hérite du dossier courant du navigateur (core) ; un dossier
        // courant ouvert empêche Windows de renommer core. On se place donc hors de l'installation.
        try { Directory.SetCurrentDirectory(Path.GetTempPath()); } catch { }
        try
        {
            Directory.CreateDirectory(Path.Combine(Path.GetTempPath(), "NoxBrowser-setup"));
            Log = new StreamWriter(Path.Combine(Path.GetTempPath(), "NoxBrowser-setup", (hasPayload ? "install-" : "uninstall-") + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".log"), false, Encoding.UTF8);
        }
        catch { }
        Say("NoxBrowser " + Display + " ; dossier " + dir + " ; arguments " + string.Join(" ", args));
        Say("contexte : " + NoxEnv.Describe());
        try
        {
            if (Flag(args, "rollback")) return Rollback(dir, args);
            // NB-06c : réparation de l'inscription Windows, lancée par le navigateur (NoxDefault) pour l'installation inscrite
            if (Flag(args, "reparer-integration")) return RepairIntegration(dir);
            // Tests uniquement : inscription sous un nom de test (jamais « NoxBrowser »), vérification, puis retrait
            string testName = Arg(args, "test-inscription") ?? Arg(args, "test-desinscription");
            if (testName != null)
            {
                if (!testName.StartsWith("NoxBrowserTest") || testName.Length > 40) { Say("nom de test refusé"); return 1; }
                RegName = testName;
                if (Arg(args, "test-desinscription") != null) { UnregisterCapabilities(); Say("inscription de test retirée : " + testName); return 0; }
                return RepairIntegration(dir);
            }
            // Tests uniquement : vérifie l'état des profils d'un dossier explicite (jamais le vrai dossier par défaut).
            string testRoot = Arg(args, "test-etat-profils");
            if (testRoot != null) { CheckProfileState(testRoot, true); return 0; }
            // Tests uniquement (0.8.2) : image de la fenêtre d'installation ; contrôle d'un dossier. Rien n'est installé.
            string apercu = Arg(args, "test-apercu");
            if (apercu != null) { InstallDialog(dir, apercu); return 0; }
            string testDir = Arg(args, "test-dossier");
            if (testDir != null)
            {
                string full, err = CheckDir(testDir, out full);
                File.WriteAllText(Arg(args, "sortie") ?? Path.Combine(Path.GetTempPath(), "NoxBrowser-setup", "test-dossier.txt"), err == null ? "OK " + full : "REFUS " + err, Encoding.UTF8);
                return err == null ? 0 : 3;
            }
            if (hasPayload) return Install(dir, args);
            if (Flag(args, "uninstall-step2")) return UninstallStep2(dir, args);
            return Uninstall(dir, args);
        }
        catch (Exception e) { return UpdateFail(dir, Flag(args, "maj") && hasPayload, "Erreur inattendue : " + e.Message, args); }
        finally { if (Log != null) Log.Dispose(); }
    }

    // ---------------- installation ----------------

    static int Install(string dir, string[] args)
    {
        bool desktop = Flag(args, "desktop");
        bool askDefault = false;
        bool update = Flag(args, "maj"), portable = Flag(args, "portable");
        bool integration = !portable && !Flag(args, "sans-integration");
        if (portable && !File.Exists(Path.Combine(dir, "portable.ini"))) return UpdateFail(dir, update, "dossier portable attendu (portable.ini absent) : " + dir);
        if (update && !File.Exists(Path.Combine(dir, "NoxBrowser.exe"))) return UpdateFail(dir, update, "aucune installation NoxBrowser dans " + dir);
        string waitPid = Arg(args, "attendre");
        int pid;
        if (waitPid != null && int.TryParse(waitPid, out pid))
        {
            Say("attente de la fermeture du navigateur (processus " + pid + ")");
            try { if (!Process.GetProcessById(pid).WaitForExit(600000)) return UpdateFail(dir, update, "le navigateur ne s'est pas fermé en 10 minutes"); }
            catch (ArgumentException) { /* déjà fermé */ }
            // Processus de contenu : ils se ferment avec le processus principal
            for (int i = 0; i < 60 && Running(dir).Count > 0; i++) System.Threading.Thread.Sleep(500);
            if (Running(dir).Count > 0) return UpdateFail(dir, update, "des processus NoxBrowser restent ouverts après 30 s", args);
        }
        if (!Silent)
        {
            // 0.8.2 : fenêtre d'installation (dossier au choix, raccourci Bureau)
            var choix = InstallDialog(dir);
            if (choix == null) { Say("installation annulée par l'utilisateur"); return 2; }
            dir = choix.Dir;
            desktop = choix.Desktop;
            askDefault = choix.Default;
            Say("dossier choisi : " + dir + (desktop ? " ; raccourci Bureau" : "") + (askDefault ? " ; navigateur par défaut demandé" : ""));
        }
        if (!EnsureClosed(dir)) return UpdateFail(dir, update, "NoxBrowser est ouvert : installation annulée.", update ? args : null);
        Directory.CreateDirectory(dir);
        string core = Path.Combine(dir, "core"), fresh = Path.Combine(dir, "core.new"), previous = Path.Combine(dir, "core.previous");
        if (Directory.Exists(fresh)) Directory.Delete(fresh, true);

        // 1. Extraction complète à côté de la version en place
        string root = Path.Combine(dir, "payload.tmp");
        if (Directory.Exists(root)) Directory.Delete(root, true);
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
        {
            int n = 0;
            foreach (var e in zip.Entries)
            {
                string target = Path.GetFullPath(Path.Combine(root, e.FullName));
                if (!target.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)) throw new Exception("chemin invalide dans l'archive : " + e.FullName);
                if (e.FullName.EndsWith("/")) { Directory.CreateDirectory(target); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                e.ExtractToFile(target, true);
                n++;
            }
            Say(n + " fichiers extraits");
        }
        // Contrôle : les fichiers indispensables sont là
        foreach (var f in new[] { @"core\noxbrowser.exe", @"core\xul.dll", @"core\omni.ja", @"core\browser\omni.ja", @"core\browser\noxbrowser.ini", "NoxBrowser.exe" })
            if (!File.Exists(Path.Combine(root, f))) throw new Exception("archive incomplète : " + f);

        // NB-06 : copie du profil avant un changement de version majeure du moteur (sans copie : version en place gardée)
        if (Directory.Exists(core))
        {
            try { GuardBeforeEngineChange(dir, core, Path.Combine(root, "core"), args); }
            catch (Exception e)
            {
                try { Directory.Delete(root, true); } catch { }
                return UpdateFail(dir, update, "copie de sécurité du profil impossible avant le changement de moteur (" + e.Message + ") : version actuelle conservée", update ? args : null);
            }
        }

        // 2. Bascule : core -> core.previous, nouvelle version -> core (retour arrière possible)
        Directory.Move(Path.Combine(root, "core"), fresh);
        bool hadCore = Directory.Exists(core);
        if (hadCore)
        {
            if (Directory.Exists(previous)) Directory.Delete(previous, true);
            try { MoveDir(core, previous); }
            catch (Exception e)
            {
                try { Directory.Delete(fresh, true); } catch { }
                return UpdateFail(dir, update, "le moteur en place est encore utilisé (" + e.Message + ") : version actuelle conservée", args);
            }
            Say("version précédente gardée dans core.previous");
        }
        try { MoveDir(fresh, core); }
        catch (Exception e)
        {
            // Jamais de programme sans moteur : la version précédente reprend sa place
            if (hadCore && !Directory.Exists(core)) MoveDir(previous, core);
            return UpdateFail(dir, update, "remplacement du moteur impossible (" + e.Message + ") : version précédente conservée", args);
        }
        foreach (var f in Directory.GetFiles(root)) File.Copy(f, Path.Combine(dir, Path.GetFileName(f)), true);
        Directory.Delete(root, true);
        // Désinstalleur : fourni dans l'archive (même programme, sans archive intégrée)
        if (!File.Exists(Path.Combine(dir, "Uninstall.exe"))) throw new Exception("Uninstall.exe absent de l'archive");

        // 3. Intégration Windows (installation uniquement : pas en mode portable)
        string exe = Path.Combine(dir, "NoxBrowser.exe");
        if (!integration)
        {
            Say(portable ? "copie portable mise à jour (Data et portable.ini non touchés)" : "sans intégration Windows (test)");
            return update || Flag(args, "relancer") ? Relaunch(dir, args) : 0;
        }
        using (var k = Registry.CurrentUser.CreateSubKey(TaskbarKey)) k.SetValue(core, Aumid);
        ShellLink.Create(StartMenuLink(), exe, "", dir, "Navigateur NoxBrowser", Aumid);
        if (desktop) ShellLink.Create(DesktopLink(), exe, "", dir, "Navigateur NoxBrowser", Aumid);
        // Gestionnaire de profils natif de Gecko (choisir, créer, renommer un profil) et outil de migration Floorp facultatif
        ShellLink.Create(ProfileManagerLink(), exe, "-ProfileManager", dir, "Choisir ou créer un profil NoxBrowser", Aumid);
        if (File.Exists(Path.Combine(dir, "NoxMigration.exe")))
            ShellLink.Create(FloorpImportLink(), Path.Combine(dir, "NoxMigration.exe"), "", dir, "Copier un profil Floorp dans NoxBrowser (navigateurs fermés)", null);
        CheckProfileState();
        long kb = 0; foreach (var f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)) if (!f.StartsWith(previous)) kb += new FileInfo(f).Length / 1024;
        using (var k = Registry.CurrentUser.CreateSubKey(UninstKey))
        {
            k.SetValue("DisplayName", "NoxBrowser " + Display);
            k.SetValue("DisplayVersion", Version);
            k.SetValue("Publisher", "NoxLab");
            k.SetValue("DisplayIcon", exe + ",0");
            k.SetValue("InstallLocation", dir);
            k.SetValue("UninstallString", "\"" + Path.Combine(dir, "Uninstall.exe") + "\"");
            k.SetValue("QuietUninstallString", "\"" + Path.Combine(dir, "Uninstall.exe") + "\" /S");
            k.SetValue("EstimatedSize", (int)kb, RegistryValueKind.DWord);
            k.SetValue("NoModify", 1, RegistryValueKind.DWord);
            k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            k.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"));
            k.SetValue("Comments", "Navigateur NoxLab — moteur Firefox (Mozilla) et interface Floorp, logiciels libres (MPL-2.0)");
            k.SetValue("URLInfoAbout", "about:license");
        }
        RegisterCapabilities(exe, dir);
        Say("installation terminée");
        if (Flag(args, "relancer")) return Relaunch(dir, args);
        Info("NoxBrowser " + Display + " est installé.\n\nLancez-le depuis le menu Démarrer" + (desktop ? " ou le Bureau" : "") + "." +
            (askDefault ? "\n\nWindows va ouvrir la page « Applications par défaut » de NoxBrowser : cliquez sur « Définir par défaut » pour confirmer." : ""));
        if (askDefault) OpenDefaultApps();
        return 0;
    }

    // 0.8.6 : page de NoxBrowser dans Paramètres Windows → Applications par défaut. Le choix reste celui de l'utilisateur :
    // rien n'est écrit dans les clés UserChoice (protégées par Windows). Ouverture par ShellExecute, comme NoxDefault.
    static void OpenDefaultApps()
    {
        try { Process.Start(new ProcessStartInfo("ms-settings:defaultapps?registeredAppUser=NoxBrowser") { UseShellExecute = true }); Say("page Applications par défaut ouverte"); }
        catch (Exception e) { Say("page Applications par défaut non ouverte : " + e.Message); }
    }

    // ---------------- NoxUpdate : relance, confirmation, retour arrière ----------------

    static string UpdateDir(string dir) { return Path.Combine(dir, "noxupdate"); }

    static int UpdateFail(string dir, bool update, string reason) { return UpdateFail(dir, update, reason, null); }

    static int UpdateFail(string dir, bool update, string reason, string[] args)
    {
        if (update)
        {
            try
            {
                Directory.CreateDirectory(UpdateDir(dir));
                File.WriteAllText(Path.Combine(UpdateDir(dir), "echec-" + Version + ".json"),
                    "{\"date\":\"" + DateTime.UtcNow.ToString("o") + "\",\"raison\":\"" + reason.Replace("\\", "\\\\").Replace("\"", "'") + "\"}", new UTF8Encoding(false));
            }
            catch { }
            // Le navigateur avait été fermé pour la mise à jour : il est relancé tel qu'il était
            if (args != null && Flag(args, "relancer") && File.Exists(Path.Combine(dir, "core", "browser", "noxbrowser.ini")))
            {
                RelaunchProfile = Arg(args, "profil"); RelaunchLocal = Arg(args, "profil-local");
                try { Launch(dir); } catch (Exception e) { Say("relance impossible : " + e.Message); }
            }
        }
        return Fail(reason);
    }

    static string RelaunchProfile, RelaunchLocal;

    // NB-06d : dossier LOCAL du profil (caches, bases Safe Browsing, cache de démarrage), comme Gecko le calcule
    // (nsToolkitProfileService::GetLocalDirFromRootDir) : un profil sous %APPDATA% a son pendant sous %LOCALAPPDATA% ;
    // ailleurs (profil choisi à la main, portable), le dossier local est le profil lui-même.
    static string LocalDirFor(string prof)
    {
        string roaming = (Environment.GetEnvironmentVariable("APPDATA") ?? "").TrimEnd('\\');
        string local = (Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? "").TrimEnd('\\');
        string p = prof.TrimEnd('\\');
        if (roaming.Length > 0 && local.Length > 0 && p.StartsWith(roaming + "\\", StringComparison.OrdinalIgnoreCase))
            return local + p.Substring(roaming.Length);
        return p;
    }

    static void Launch(string dir)
    {
        var psi = new ProcessStartInfo(Path.Combine(dir, "NoxBrowser.exe")) { UseShellExecute = false, WorkingDirectory = dir };
        if (RelaunchProfile != null && Directory.Exists(RelaunchProfile))
        {
            // NB-06d : « -profile » fait du profil principal le dossier local (règle de Gecko) : caches et bases Safe
            // Browsing écrits dans Roaming, et cache de démarrage du vrai dossier local jamais purgé (ancien code
            // exécuté aux lancements suivants). Relance comme Gecko le fait lui-même après une mise à jour :
            // XRE_PROFILE_PATH et XRE_PROFILE_LOCAL_PATH (lus puis effacés par le moteur au démarrage).
            string prof = RelaunchProfile.TrimEnd('\\');
            string loc = string.IsNullOrEmpty(RelaunchLocal) ? LocalDirFor(prof) : RelaunchLocal.TrimEnd('\\');
            if (!string.Equals(loc, prof, StringComparison.OrdinalIgnoreCase))
            {
                psi.EnvironmentVariables["XRE_PROFILE_PATH"] = prof;
                psi.EnvironmentVariables["XRE_PROFILE_LOCAL_PATH"] = loc;
                Process.Start(psi);
                Say("NoxBrowser relancé sur le profil ouvert avant la mise à jour (dossier local : " + loc + ")");
                return;
            }
            psi.Arguments = "-profile \"" + prof + "\"";
        }
        Process.Start(psi);
        Say("NoxBrowser relancé" + (psi.Arguments.Length > 0 ? " sur le profil ouvert avant la mise à jour" : ""));
    }

    static int Relaunch(string dir, string[] args)
    {
        RelaunchProfile = Arg(args, "profil"); RelaunchLocal = Arg(args, "profil-local");
        string ok = Path.Combine(UpdateDir(dir), "ok-" + Version + ".json");
        try { if (File.Exists(ok)) File.Delete(ok); } catch { }
        Launch(dir);
        if (!Flag(args, "verifier")) return 0;
        var sw = Stopwatch.StartNew();
        while (sw.Elapsed.TotalSeconds < 180)
        {
            if (File.Exists(ok)) { Say("démarrage de la version " + Version + " confirmé en " + (int)sw.Elapsed.TotalSeconds + " s"); return 0; }
            System.Threading.Thread.Sleep(1000);
        }
        // Pas de confirmation : la nouvelle version est arrêtée (seulement ses processus, dans ce dossier) et
        // la version précédente reprend sa place.
        Say("aucune confirmation de démarrage en 180 s : retour à la version précédente");
        foreach (var p in Running(dir)) { try { p.Kill(); } catch { } }
        for (int i = 0; i < 60 && Running(dir).Count > 0; i++) System.Threading.Thread.Sleep(500);
        string core = Path.Combine(dir, "core"), previous = Path.Combine(dir, "core.previous"), swap = Path.Combine(dir, "core.rollback");
        if (!Directory.Exists(previous)) return UpdateFail(dir, true, "la version " + Version + " n'a pas démarré et aucune version précédente n'est disponible");
        string why;
        if (!GuardDowngrade(dir, core, previous, true, args, out why))
            return UpdateFail(dir, true, "la version " + Version + " n'a pas confirmé son démarrage ; " + why);
        if (Directory.Exists(swap)) Directory.Delete(swap, true);
        MoveDir(core, swap);
        MoveDir(previous, core);
        MoveDir(swap, previous);
        UpdateFail(dir, true, "la version " + Version + " n'a pas confirmé son démarrage en 3 minutes");
        Launch(dir);
        return 3;
    }

    // NB-05d : état des profils à l'installation. La gestion des profils est celle de Gecko : sans profiles.ini, il
    // crée un profil NoxBrowser propre au premier lancement ; sinon il rouvre le profil de cette installation.
    // Un seul cas est corrigé ici, sans rien supprimer : une liste de profils dont AUCUN dossier n'existe plus (profils
    // effacés ou déplacés). Gecko afficherait « Profile Missing » à chaque lancement ; la liste est renommée
    // (profiles.ini.orphelin-<date>, installs.ini.orphelin-<date>, conservés) et Gecko crée un profil propre.
    // Dès qu'un profil de la liste existe, rien n'est touché. Ignoré dans un environnement isolé (AppData virtualisé :
    // ce qu'on y verrait ne serait pas l'état réel de l'utilisateur).
    static void CheckProfileState() { CheckProfileState(ProfileRoot(), false); }

    static void CheckProfileState(string root, bool explicitRoot)
    {
        string pini = Path.Combine(root, "profiles.ini");
        if (!explicitRoot && NoxEnv.Isolated) { Say("environnement isolé : état des profils non examiné (" + NoxEnv.Describe() + ")"); return; }
        if (!File.Exists(pini)) { Say("aucun profil NoxBrowser : Gecko créera un profil propre au premier lancement"); return; }
        string[] lines;
        try { lines = File.ReadAllLines(pini); }
        catch (Exception e) { Say("profiles.ini illisible, laissé tel quel : " + e.Message); return; }
        var listed = new List<string>();
        string path = null; bool rel = true;
        foreach (var raw in lines.Concat(new[] { "[fin]" }))
        {
            var l = raw.Trim();
            if (l.StartsWith("["))
            {
                if (path != null) listed.Add(rel && !Path.IsPathRooted(path) ? Path.Combine(root, path.Replace('/', '\\')) : path);
                path = null; rel = true;
            }
            else if (l.StartsWith("Path=", StringComparison.OrdinalIgnoreCase)) path = l.Substring(5);
            else if (l.StartsWith("Default=", StringComparison.OrdinalIgnoreCase) && l.Length > 8 && !l.EndsWith("=1") && !l.EndsWith("=0")) path = l.Substring(8); // section [Install…]
            else if (l.StartsWith("IsRelative=", StringComparison.OrdinalIgnoreCase)) rel = l.EndsWith("1");
        }
        int present = listed.Count(Directory.Exists);
        Say("profils listés : " + listed.Count + ", présents : " + present);
        if (listed.Count == 0 || present > 0) { Say("profil existant conservé tel quel"); return; }
        string stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
        foreach (var f in new[] { pini, Path.Combine(root, "installs.ini") })
            if (File.Exists(f)) { File.Move(f, f + ".orphelin-" + stamp); Say("liste de profils sans dossier existant mise de côté : " + NoxEnv.Anon(f) + ".orphelin-" + stamp); }
    }

    // NB-05c : NoxBrowser s'enregistre auprès de Windows comme navigateur disponible (Paramètres > Applications par défaut),
    // avec ses propres identifiants (ProgID NoxBrowserHTML / NoxBrowserURL, entrée StartMenuInternet « NoxBrowser »).
    // Rien n'est choisi par défaut : seul l'utilisateur peut faire de NoxBrowser son navigateur par défaut dans Windows.
    // Toutes les commandes passent par le lanceur (identité NoxBrowser), jamais directement par le moteur.
    // NB-06c : réécrite à chaque installation et mise à jour NoxUpdate (réparation automatique), sans toucher au choix
    // de l'utilisateur (clés UserChoice) : comme les ProgID gardent leur nom, un choix existant reste valide.
    //  - Capabilities ne propose en bloc que http, https, .html et .htm : le bouton « Définir par défaut » de Windows
    //    ne peut donc pas prendre les PDF ou les images (0.5.1 y déclarait aussi .pdf, .svg, .webp, .avif…) ;
    //    ces types restent seulement dans « Ouvrir avec » (OpenWithProgids), au choix de l'utilisateur ;
    //  - références héritées retirées : inscriptions Firefox-/Floorp- créées par le moteur pour CE dossier uniquement
    //    (jamais celles d'une vraie installation de Firefox ou de Floorp) ;
    //  - Windows est prévenu du changement (SHChangeNotify), et l'inscription relue est vérifiée dans le journal.
    // Nom d'inscription : « NoxBrowser » ; tests seulement : « NoxBrowserTest… » (/test-inscription), pour ne jamais
    // remplacer l'inscription de l'installation réelle depuis une copie de test.
    static string RegName = "NoxBrowser";
    static string ClientsKey { get { return @"Software\Clients\StartMenuInternet\" + RegName; } }
    static string HtmlProgId { get { return RegName + "HTML"; } }
    static string UrlProgId { get { return RegName + "URL"; } }
    static string AppPathsKey { get { return @"Software\Microsoft\Windows\CurrentVersion\App Paths\" + RegName + ".exe"; } }
    static readonly string[] DefaultFileTypes = { ".htm", ".html" };
    static readonly string[] OpenWithTypes = { ".htm", ".html", ".shtml", ".xht", ".xhtml", ".svg", ".webp", ".avif", ".pdf" };
    static readonly string[] Protocols = { "http", "https" };

    [DllImport("shell32.dll")] static extern void SHChangeNotify(int eventId, uint flags, IntPtr item1, IntPtr item2);

    static string OpenCommand(string exe) { return "\"" + exe + "\" -osint -url \"%1\""; }

    static void RegisterCapabilities(string exe, string dir)
    {
        string icon = exe + ",0";
        string open = OpenCommand(exe);
        foreach (var pid in new[] { new[] { HtmlProgId, "Document NoxBrowser" }, new[] { UrlProgId, "Adresse web NoxBrowser" } })
            using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + pid[0]))
            {
                k.SetValue("", pid[1]);
                k.SetValue("FriendlyTypeName", pid[1]);
                if (pid[0] == UrlProgId) { k.SetValue("URL Protocol", ""); k.SetValue("EditFlags", 2, RegistryValueKind.DWord); }
                using (var a = k.CreateSubKey("Application"))
                {
                    a.SetValue("ApplicationName", "NoxBrowser");
                    a.SetValue("ApplicationIcon", icon);
                    a.SetValue("ApplicationCompany", "NoxLab");
                    a.SetValue("ApplicationDescription", "Navigateur NoxLab");
                    a.SetValue("AppUserModelID", Aumid);
                }
                using (var i = k.CreateSubKey("DefaultIcon")) i.SetValue("", icon);
                // DelegateExecute d'un autre navigateur éventuellement laissé : la commande doit seule s'appliquer
                using (var c = k.CreateSubKey(@"shell\open\command")) { c.SetValue("", open); c.DeleteValue("DelegateExecute", false); }
            }
        using (var k = Registry.CurrentUser.CreateSubKey(ClientsKey))
        {
            k.SetValue("", RegName);
            k.SetValue("LocalizedString", RegName);
            using (var i = k.CreateSubKey("DefaultIcon")) i.SetValue("", icon);
            using (var c = k.CreateSubKey(@"shell\open\command")) c.SetValue("", "\"" + exe + "\"");
            // Capabilities recréé entièrement : aucune association périmée ne subsiste d'une version précédente
            k.DeleteSubKeyTree("Capabilities", false);
            using (var cap = k.CreateSubKey("Capabilities"))
            {
                cap.SetValue("ApplicationName", RegName);
                cap.SetValue("ApplicationIcon", icon);
                cap.SetValue("ApplicationDescription", "Navigateur NoxLab");
                using (var fa = cap.CreateSubKey("FileAssociations")) foreach (var t in DefaultFileTypes) fa.SetValue(t, HtmlProgId);
                using (var ua = cap.CreateSubKey("URLAssociations")) foreach (var p in Protocols) ua.SetValue(p, UrlProgId);
                using (var sm = cap.CreateSubKey("StartMenu")) sm.SetValue("StartMenuInternet", RegName);
            }
        }
        using (var k = Registry.CurrentUser.CreateSubKey(@"Software\RegisteredApplications"))
            k.SetValue(RegName, ClientsKey + @"\Capabilities");
        // « Ouvrir avec » : NoxBrowser proposé pour ces types, sans en devenir le programme par défaut
        foreach (var t in OpenWithTypes)
            using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + t + @"\OpenWithProgids")) k.SetValue(HtmlProgId, new byte[0], RegistryValueKind.None);
        using (var k = Registry.CurrentUser.CreateSubKey(AppPathsKey))
        {
            k.SetValue("", exe);
            k.SetValue("Path", dir);
        }
        RemoveLegacyRegistrations(dir);
        SHChangeNotify(0x08000000 /* SHCNE_ASSOCCHANGED */, 0 /* SHCNF_IDLIST */, IntPtr.Zero, IntPtr.Zero);
        var problems = CheckRegistration(exe);
        Say(problems.Count == 0 ? "inscrit comme navigateur disponible dans Windows (http, https, .html, .htm), inscription vérifiée, navigateur par défaut inchangé"
            : "inscription Windows incomplète : " + string.Join(" ; ", problems));
        Say("navigateur par défaut actuel : http=" + (UserChoice("http") ?? "?") + ", https=" + (UserChoice("https") ?? "?"));
    }

    // Relecture de l'inscription (les mêmes contrôles que NoxDefault.sys.mjs, côté navigateur)
    static List<string> CheckRegistration(string exe)
    {
        var pb = new List<string>();
        Func<string, string, string> read = (path, name) => { using (var k = Registry.CurrentUser.OpenSubKey(path)) return k == null ? null : k.GetValue(name) as string; };
        if (read(@"Software\RegisteredApplications", RegName) != ClientsKey + @"\Capabilities") pb.Add("absent de RegisteredApplications");
        foreach (var p in Protocols) if (read(ClientsKey + @"\Capabilities\URLAssociations", p) != UrlProgId) pb.Add("URLAssociations " + p);
        foreach (var t in DefaultFileTypes) if (read(ClientsKey + @"\Capabilities\FileAssociations", t) != HtmlProgId) pb.Add("FileAssociations " + t);
        foreach (var id in new[] { UrlProgId, HtmlProgId })
            if (!string.Equals(read(@"Software\Classes\" + id + @"\shell\open\command", ""), OpenCommand(exe), StringComparison.OrdinalIgnoreCase)) pb.Add("commande " + id);
        if (!string.Equals(read(ClientsKey + @"\shell\open\command", ""), "\"" + exe + "\"", StringComparison.OrdinalIgnoreCase)) pb.Add("commande StartMenuInternet");
        if (!File.Exists(exe)) pb.Add("lanceur absent");
        return pb;
    }

    static string UserChoice(string proto)
    {
        string b = @"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\" + proto;
        foreach (var sub in new[] { @"\UserChoiceLatest\ProgId", @"\UserChoiceLatest", @"\UserChoice" })
            using (var k = Registry.CurrentUser.OpenSubKey(b + sub)) { var v = k == null ? null : k.GetValue("ProgId") as string; if (!string.IsNullOrEmpty(v)) return v; }
        return null;
    }

    // Inscriptions héritées du moteur (Firefox) ou de Floorp qui visent CE dossier : retirées. Celles d'une autre
    // installation (vraie installation de Firefox ou de Floorp) ne sont jamais touchées.
    static void RemoveLegacyRegistrations(string dir)
    {
        string mine = dir.TrimEnd('\\').ToLowerInvariant() + "\\";
        Func<RegistryKey, string, bool> pointsHere = (root, path) =>
        {
            using (var c = root.OpenSubKey(path + @"\shell\open\command"))
            {
                var v = c == null ? null : c.GetValue("") as string;
                return v != null && v.Trim('"', ' ').ToLowerInvariant().Replace("\"", "").StartsWith(mine);
            }
        };
        using (var classes = Registry.CurrentUser.OpenSubKey(@"Software\Classes", true))
            if (classes != null)
                foreach (var name in classes.GetSubKeyNames())
                    if ((name.StartsWith("Firefox", StringComparison.OrdinalIgnoreCase) || name.StartsWith("Floorp", StringComparison.OrdinalIgnoreCase)) && pointsHere(classes, name))
                    { classes.DeleteSubKeyTree(name, false); Say("inscription héritée retirée : Classes\\" + name); }
        using (var clients = Registry.CurrentUser.OpenSubKey(@"Software\Clients\StartMenuInternet", true))
            if (clients != null)
                foreach (var name in clients.GetSubKeyNames())
                    if (!name.StartsWith("NoxBrowser", StringComparison.OrdinalIgnoreCase) && pointsHere(clients, name))
                    {
                        clients.DeleteSubKeyTree(name, false);
                        using (var ra = Registry.CurrentUser.OpenSubKey(@"Software\RegisteredApplications", true)) if (ra != null) ra.DeleteValue(name, false);
                        Say("inscription héritée retirée : StartMenuInternet\\" + name);
                    }
    }

    // NB-06c : réparation seule de l'inscription (navigateur fermé ou ouvert : seules des clés de registre sont écrites)
    static int RepairIntegration(string dir)
    {
        string exe = Path.Combine(dir, "NoxBrowser.exe");
        if (!File.Exists(exe)) { Say("réparation impossible : " + exe + " absent"); return 1; }
        if (File.Exists(Path.Combine(dir, "portable.ini"))) { Say("copie portable : aucune inscription Windows"); return 1; }
        RegisterCapabilities(exe, dir);
        return CheckRegistration(exe).Count == 0 ? 0 : 3;
    }

    static void UnregisterCapabilities()
    {
        foreach (var key in new[] { @"Software\Classes\" + HtmlProgId, @"Software\Classes\" + UrlProgId, ClientsKey, AppPathsKey })
            Registry.CurrentUser.DeleteSubKeyTree(key, false);
        using (var k = Registry.CurrentUser.OpenSubKey(@"Software\RegisteredApplications", true)) if (k != null) k.DeleteValue(RegName, false);
        foreach (var t in OpenWithTypes)
            using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Classes\" + t + @"\OpenWithProgids", true)) if (k != null) k.DeleteValue(HtmlProgId, false);
    }

    // NB-06b : lancé depuis Paramètres → À propos de NoxBrowser (NoxUpdate), avec /attendre=<pid> /relancer /profil=… :
    // attend la fermeture du navigateur, restaure la version précédente (avec la garde du profil : accord demandé si
    // le moteur change de version majeure) puis rouvre NoxBrowser sur le même profil, restauré ou non.
    static int Rollback(string dir, string[] args)
    {
        string core = Path.Combine(dir, "core"), previous = Path.Combine(dir, "core.previous"), swap = Path.Combine(dir, "core.rollback");
        bool relaunch = Flag(args, "relancer");
        RelaunchProfile = Arg(args, "profil"); RelaunchLocal = Arg(args, "profil-local");
        Func<string, int> fail = (msg) =>
        {
            if (relaunch && File.Exists(Path.Combine(core, "browser", "noxbrowser.ini")))
                try { Launch(dir); } catch (Exception e) { Say("relance impossible : " + e.Message); }
            return Fail(msg);
        };
        if (!Directory.Exists(previous)) return fail("Aucune version précédente à restaurer.");
        string waitPid = Arg(args, "attendre");
        int pid;
        if (waitPid != null && int.TryParse(waitPid, out pid))
        {
            Say("attente de la fermeture du navigateur (processus " + pid + ")");
            try { if (!Process.GetProcessById(pid).WaitForExit(600000)) return Fail("le navigateur ne s'est pas fermé en 10 minutes : retour arrière annulé."); }
            catch (ArgumentException) { /* déjà fermé */ }
            for (int i = 0; i < 60 && Running(dir).Count > 0; i++) System.Threading.Thread.Sleep(500);
        }
        if (!EnsureClosed(dir)) return fail("NoxBrowser est ouvert : retour arrière annulé.");
        // NB-06 : jamais un profil ouvert par un moteur plus récent rouvert avec un moteur plus ancien
        string why;
        if (!GuardDowngrade(dir, core, previous, false, args, out why)) return fail(why);
        if (Directory.Exists(swap)) Directory.Delete(swap, true);
        MoveDir(core, swap);
        MoveDir(previous, core);
        MoveDir(swap, previous);
        Say("version précédente restaurée");
        // Version remplacée : celle qui est maintenant dans core.previous (pas celle de cet outil, qui peut différer)
        string replaced = Version;
        try { replaced = ReadField(File.ReadAllText(Path.Combine(previous, "browser", "noxbrowser-release.json")), "version") ?? Version; } catch { }
        try
        {
            Directory.CreateDirectory(UpdateDir(dir));
            File.WriteAllText(Path.Combine(UpdateDir(dir), "retour-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".json"),
                "{\"date\":\"" + DateTime.UtcNow.ToString("o") + "\",\"de\":\"" + replaced + "\"}", new UTF8Encoding(false));
        }
        catch { }
        if (relaunch) { try { Launch(dir); } catch (Exception e) { Say("relance impossible : " + e.Message); } return 0; }
        Info("Version précédente restaurée (la version remplacée est gardée dans core.previous).");
        return 0;
    }

    // ---------------- NB-06 : garde du profil lors d'un changement de moteur ----------------
    // Un profil ouvert par un moteur Gecko d'une version majeure donnée peut être modifié de façon incompatible
    // (bases de données, formats). Le rouvrir avec un moteur plus ANCIEN (retour arrière de 162 vers 161…) n'est
    // pas pris en charge par Mozilla et peut l'abîmer. Donc :
    //   - avant d'installer une version dont le moteur change de version majeure, chaque profil concerné est copié
    //     à côté de lui (<profil>.sauvegarde-<date>, avec noxbrowser-sauvegarde.json) ; sans copie réussie, la
    //     mise à jour est annulée et la version en place est gardée ;
    //   - un retour arrière vers un moteur plus ancien n'ouvre JAMAIS le profil actuel avec ce moteur : la copie
    //     faite avant la mise à jour est restaurée (le profil actuel est gardé à côté, <profil>.remplace-<date>),
    //     après accord dans la fenêtre (ou automatiquement quand NoxUpdate annule une version qui n'a pas démarré) ;
    //     sans copie, le retour arrière est refusé.
    // Au sein d'une même version majeure (162.0 -> 162.0.1, ou nouvelle construction NoxBrowser sur le même moteur),
    // rien n'est copié : Gecko accepte ce profil dans les deux sens (seule la version majeure compte pour lui).
    // Les moteurs de Mozilla bloquent en plus eux-mêmes l'ouverture d'un profil d'une version majeure plus récente.

    // Version majeure de Gecko d'un dossier moteur (noxbrowser.ini : « 162.0 » ou, moteur Floorp, « 12.21.4@161.0 »)
    static int EngineMajor(string coreDir)
    {
        try
        {
            foreach (var l in File.ReadAllLines(Path.Combine(coreDir, "browser", "noxbrowser.ini")))
                if (l.StartsWith("Version=", StringComparison.OrdinalIgnoreCase))
                {
                    string v = l.Substring(8).Trim();
                    int at = v.IndexOf('@'); if (at >= 0) v = v.Substring(at + 1);
                    int dot = v.IndexOf('.'); int m;
                    return int.TryParse(dot < 0 ? v : v.Substring(0, dot), out m) ? m : 0;
                }
        }
        catch { }
        return 0;
    }

    // Profils à protéger : celui qui était ouvert (NoxUpdate le transmet), celui d'une copie portable, sinon les
    // profils par défaut des installations NoxBrowser (installs.ini). Jamais le vrai dossier depuis un environnement
    // isolé ou un test sans intégration.
    static List<string> ProfilesToProtect(string dir, string[] args)
    {
        var list = new List<string>();
        string p = Arg(args, "profil");
        if (p != null) { p = p.TrimEnd('\\'); if (Directory.Exists(p)) list.Add(p); return list; }
        if (File.Exists(Path.Combine(dir, "portable.ini")))
        {
            string d = Path.Combine(dir, "Data", "profile");
            if (Directory.Exists(d)) list.Add(d);
            return list;
        }
        if (NoxEnv.Isolated || Flag(args, "sans-integration")) { Say("profils non examinés (environnement isolé ou test)"); return list; }
        string root = ProfileRoot(), ii = Path.Combine(root, "installs.ini");
        if (!File.Exists(ii)) return list;
        foreach (var raw in File.ReadAllLines(ii))
        {
            var l = raw.Trim();
            if (!l.StartsWith("Default=", StringComparison.OrdinalIgnoreCase)) continue;
            string rel = l.Substring(8).Replace('/', '\\');
            string full = Path.IsPathRooted(rel) ? rel : Path.Combine(root, rel);
            if (Directory.Exists(full) && !list.Any(x => string.Equals(x, full, StringComparison.OrdinalIgnoreCase))) list.Add(full);
        }
        return list;
    }

    static long DirSize(string d)
    {
        long n = 0;
        foreach (var f in Directory.GetFiles(d, "*", SearchOption.AllDirectories)) { try { n += new FileInfo(f).Length; } catch { } }
        return n;
    }

    // Copie d'un dossier (le verrou de profil de Gecko n'est pas copié)
    static void CopyDir(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (var f in Directory.GetFiles(from))
        {
            string n = Path.GetFileName(f);
            if (n == "parent.lock" || n == "lock") continue;
            File.Copy(f, Path.Combine(to, n), true);
        }
        foreach (var d in Directory.GetDirectories(from)) CopyDir(d, Path.Combine(to, Path.GetFileName(d)));
    }

    static string Json(string s) { return "\"" + (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"") + "\""; }

    // Copie de sécurité d'un profil avant un changement de moteur ; les deux plus récentes sont gardées.
    static void SnapshotProfile(string profile, int fromMajor, int toMajor, string fromVersion)
    {
        long size = DirSize(profile);
        var drive = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(profile)));
        if (drive.AvailableFreeSpace < size + size / 10 + 200L * 1024 * 1024)
            throw new Exception("espace disque insuffisant pour copier le profil (" + (size / 1048576) + " Mo nécessaires)");
        string stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
        string dst = profile + ".sauvegarde-" + stamp, tmp = dst + ".partielle";
        if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
        CopyDir(profile, tmp);
        File.WriteAllText(Path.Combine(tmp, "noxbrowser-sauvegarde.json"),
            "{\"profil\":" + Json(profile) + ",\"date\":" + Json(DateTime.Now.ToString("o")) + ",\"moteurAvant\":" + fromMajor +
            ",\"moteurApres\":" + toMajor + ",\"versionAvant\":" + Json(fromVersion) + ",\"versionApres\":" + Json(Version) + "}", new UTF8Encoding(false));
        Directory.Move(tmp, dst);
        Say("profil copié avant le changement de moteur " + fromMajor + " -> " + toMajor + " : " + NoxEnv.Anon(dst) + " (" + (size / 1048576) + " Mo)");
        // Copies plus anciennes de ce profil, faites par NoxBrowser : seules les deux plus récentes restent
        string parent = Path.GetDirectoryName(profile), name = Path.GetFileName(profile) + ".sauvegarde-";
        var old = Directory.GetDirectories(parent, name + "*")
            .Where(d => !d.EndsWith(".partielle") && File.Exists(Path.Combine(d, "noxbrowser-sauvegarde.json")))
            .OrderByDescending(d => d, StringComparer.Ordinal).Skip(2).ToList();
        foreach (var d in old) { try { Directory.Delete(d, true); Say("ancienne copie de profil retirée : " + NoxEnv.Anon(d)); } catch { } }
    }

    static string ReadField(string json, string key)
    {
        int i = json.IndexOf("\"" + key + "\":", StringComparison.Ordinal);
        if (i < 0) return null;
        i += key.Length + 3;
        if (json[i] == '"') { int j = json.IndexOf('"', i + 1); return json.Substring(i + 1, j - i - 1); }
        int k = i; while (k < json.Length && (char.IsDigit(json[k]) || json[k] == '-')) k++;
        return json.Substring(i, k - i);
    }

    // Copie la plus récente d'un profil faite avant un passage DEPUIS le moteur « major »
    static string FindSnapshot(string profile, int major)
    {
        string parent = Path.GetDirectoryName(profile), name = Path.GetFileName(profile) + ".sauvegarde-";
        if (!Directory.Exists(parent)) return null;
        foreach (var d in Directory.GetDirectories(parent, name + "*").OrderByDescending(x => x, StringComparer.Ordinal))
        {
            string meta = Path.Combine(d, "noxbrowser-sauvegarde.json");
            if (d.EndsWith(".partielle") || !File.Exists(meta)) continue;
            if (ReadField(File.ReadAllText(meta), "moteurAvant") == major.ToString()) return d;
        }
        return null;
    }

    // Avant de remplacer « fromCore » par « toCore » : true si le profil ne risque rien (copie faite au besoin).
    static void GuardBeforeEngineChange(string dir, string fromCore, string toCore, string[] args)
    {
        int from = EngineMajor(fromCore), to = EngineMajor(toCore);
        if (from == 0 || to == 0 || from == to) return;
        string fromVersion = "";
        try { fromVersion = ReadField(File.ReadAllText(Path.Combine(fromCore, "browser", "noxbrowser-release.json")), "version") ?? ""; } catch { }
        Say("changement de moteur : Gecko " + from + " -> " + to);
        foreach (var p in ProfilesToProtect(dir, args)) SnapshotProfile(p, from, to, fromVersion);
    }

    // Retour vers un moteur plus ancien : restauration de la copie d'avant la mise à jour. false = retour arrière refusé.
    static bool GuardDowngrade(string dir, string currentCore, string olderCore, bool automatic, string[] args, out string reason)
    {
        reason = null;
        int cur = EngineMajor(currentCore), old = EngineMajor(olderCore);
        if (cur == 0 || old == 0 || old >= cur) return true;
        var profiles = ProfilesToProtect(dir, args);
        if (profiles.Count == 0) { Say("retour vers le moteur " + old + " : aucun profil à protéger"); return true; }
        var plan = new List<string[]>();
        foreach (var p in profiles)
        {
            string snap = FindSnapshot(p, old);
            if (snap == null)
            {
                reason = "La version précédente utilise un moteur plus ancien (Gecko " + old + ") que celui qui a ouvert votre profil (Gecko " + cur +
                         "). Aucune copie du profil faite avant la mise à jour n'a été trouvée : le rouvrir avec l'ancien moteur pourrait l'abîmer. Retour arrière refusé.";
                return false;
            }
            plan.Add(new[] { p, snap });
        }
        if (!automatic)
        {
            string when = "";
            try { when = DateTime.Parse(ReadField(File.ReadAllText(Path.Combine(plan[0][1], "noxbrowser-sauvegarde.json")), "date")).ToString("g"); } catch { }
            if (Silent && !Flag(args, "restaurer-profil")) { reason = "retour vers un moteur plus ancien : accord requis (option /restaurer-profil)"; return false; }
            if (!Silent && MessageBox.Show("La version précédente utilise un moteur plus ancien (Gecko " + old + ") que celui qui a ouvert votre profil (Gecko " + cur + ").\n\n" +
                    "Pour ne pas l'abîmer, NoxBrowser va restaurer la copie de votre profil faite avant la mise à jour" + (when != "" ? " (" + when + ")" : "") + ".\n" +
                    "Ce qui a changé depuis (favoris, mots de passe, historique) n'est pas dans cette copie. Votre profil actuel n'est pas supprimé : il est gardé à côté.\n\n" +
                    "Continuer le retour arrière ?", "NoxBrowser " + Display, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes)
            { reason = "retour arrière annulé"; return false; }
        }
        string stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
        foreach (var pr in plan)
        {
            string kept = pr[0] + ".remplace-" + stamp;
            MoveDir(pr[0], kept);
            try { CopyDir(pr[1], pr[0]); File.Delete(Path.Combine(pr[0], "noxbrowser-sauvegarde.json")); }
            catch { if (Directory.Exists(pr[0])) Directory.Delete(pr[0], true); MoveDir(kept, pr[0]); throw; }
            Say("profil restauré depuis la copie d'avant la mise à jour ; profil remplacé gardé : " + NoxEnv.Anon(kept));
        }
        return true;
    }

    // ---------------- désinstallation ----------------

    static int Uninstall(string dir, string[] args)
    {
        bool removeData = Flag(args, "removedata");
        // NB-05c : jamais de suppression de profil sans accord donné dans la fenêtre (pas en mode silencieux)
        if (Silent && removeData) { Say("/removedata ignoré en mode silencieux : aucune suppression automatique de profil"); removeData = false; }
        if (!Silent)
        {
            var r = MessageBox.Show("Désinstaller NoxBrowser ?\n\nConserver vos données personnelles (favoris, mots de passe, historique, sessions) ?\n\n" +
                "Oui : les données restent dans " + ProfileRoot() + " (réinstallation sans perte).\n" +
                "Non : elles sont placées dans la Corbeille.", "Désinstaller NoxBrowser", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
            if (r == DialogResult.Cancel) return 2;
            removeData = r == DialogResult.No;
        }
        if (!EnsureClosed(dir)) return Fail("NoxBrowser est ouvert : désinstallation annulée.");
        // Le désinstalleur ne peut pas supprimer son propre dossier : copie temporaire qui finit le travail
        string tmp = Path.Combine(Path.GetTempPath(), "NoxBrowser-uninstall-" + Guid.NewGuid().ToString("N") + ".exe");
        File.Copy(Assembly.GetExecutingAssembly().Location, tmp, true);
        // L'étape 2 attend la fin de ce processus (PID) avant de toucher au dossier : pas d'attente croisée.
        var psi = new ProcessStartInfo(tmp, "/uninstall-step2 /parent=" + Process.GetCurrentProcess().Id + " /dir=\"" + dir + "\"" + (Silent ? " /S" : "") + (removeData ? " /removedata" : " /keepdata"));
        psi.UseShellExecute = false;
        Process.Start(psi);
        Say("étape 2 lancée (" + tmp + ")");
        return 0;
    }

    static int UninstallStep2(string dir, string[] args)
    {
        bool removeData = Flag(args, "removedata");
        // Attendre la fin du désinstalleur d'origine
        string parent = Arg(args, "parent");
        int ppid;
        if (parent != null && int.TryParse(parent, out ppid))
        {
            try { Process.GetProcessById(ppid).WaitForExit(60000); } catch (ArgumentException) { /* déjà terminé */ }
        }
        // Seuls les fichiers installés par NoxBrowser sont retirés (dossier dédié, contrôlé)
        if (!File.Exists(Path.Combine(dir, "NoxBrowser.exe")) || !File.Exists(Path.Combine(dir, "core", "browser", "noxbrowser.ini")))
            return Fail("Ce dossier ne ressemble pas à une installation NoxBrowser : rien n'est supprimé.\n" + dir);
        // Renommage d'abord (opération unique) : si un fichier est encore utilisé, rien n'est modifié.
        string removing = dir.TrimEnd('\\') + ".suppression";
        bool moved = false;
        for (int i = 0; i < 20 && !moved; i++)
        {
            try { if (Directory.Exists(removing)) Directory.Delete(removing, true); Directory.Move(dir, removing); moved = true; }
            catch (IOException) { System.Threading.Thread.Sleep(500); }
            catch (UnauthorizedAccessException) { System.Threading.Thread.Sleep(500); }
        }
        if (!moved) return Fail("Des fichiers de NoxBrowser sont encore utilisés : rien n'a été modifié. Fermez NoxBrowser puis recommencez.");
        foreach (var l in new[] { StartMenuLink(), DesktopLink(), ProfileManagerLink(), FloorpImportLink() }) if (File.Exists(l)) File.Delete(l);
        try { if (Directory.Exists(ToolsFolder()) && Directory.GetFileSystemEntries(ToolsFolder()).Length == 0) Directory.Delete(ToolsFolder()); } catch { }
        using (var k = Registry.CurrentUser.OpenSubKey(TaskbarKey, true)) if (k != null) { k.DeleteValue(Path.Combine(dir, "core"), false); k.DeleteValue(Path.Combine(dir, "core.previous"), false); }
        Registry.CurrentUser.DeleteSubKeyTree(UninstKey, false);
        UnregisterCapabilities();
        Directory.Delete(removing, true);
        Say("programme retiré : " + dir);
        string prof = ProfileRoot();
        if (removeData && Directory.Exists(prof))
        {
            Microsoft.VisualBasic.FileIO.FileSystem.DeleteDirectory(prof, Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs, Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
            Say("données placées dans la Corbeille : " + prof);
        }
        else Say("données conservées : " + prof);
        Info("NoxBrowser est désinstallé." + (removeData ? "\nVos données sont dans la Corbeille." : "\nVos données sont conservées dans :\n" + prof));
        return 0;
    }
}

// Raccourci Windows avec l'identifiant de barre des tâches (System.AppUserModel.ID) : une fenêtre
// NoxBrowser épinglée relance ce raccourci, donc le lanceur, et jamais le moteur sans identité.
static class ShellLink
{
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class CShellLink { }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder f, int c, IntPtr fd, uint fl);
        void GetIDList(out IntPtr p);
        void SetIDList(IntPtr p);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder n, int c);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string n);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder d, int c);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string d);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder a, int c);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string a);
        void GetHotkey(out short h);
        void SetHotkey(short h);
        void GetShowCmd(out int s);
        void SetShowCmd(int s);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder p, int c, out int i);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string p, int i);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string p, uint r);
        void Resolve(IntPtr h, uint f);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string f);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    interface IPropertyStore
    {
        void GetCount(out uint c);
        void GetAt(uint i, out PropertyKey k);
        void GetValue(ref PropertyKey k, [Out] PropVariant v);
        void SetValue(ref PropertyKey k, [In] PropVariant v);
        void Commit();
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PropertyKey { public Guid fmtid; public uint pid; }

    [StructLayout(LayoutKind.Explicit)]
    sealed class PropVariant : IDisposable
    {
        [FieldOffset(0)] ushort vt;
        [FieldOffset(8)] IntPtr p;
        public PropVariant(string s) { vt = 31; p = Marshal.StringToCoTaskMemUni(s); }  // VT_LPWSTR
        public void Dispose() { if (p != IntPtr.Zero) { Marshal.FreeCoTaskMem(p); p = IntPtr.Zero; } }
    }

    public static void Create(string lnk, string target, string arguments, string workdir, string description, string aumid)
    {
        var link = (IShellLinkW)new CShellLink();
        link.SetPath(target);
        if (!string.IsNullOrEmpty(arguments)) link.SetArguments(arguments);
        link.SetWorkingDirectory(workdir);
        link.SetDescription(description);
        link.SetIconLocation(target, 0);
        if (aumid != null)
        {
            var key = new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
            using (var v = new PropVariant(aumid))
            {
                var store = (IPropertyStore)link;
                store.SetValue(ref key, v);
                store.Commit();
            }
        }
        Directory.CreateDirectory(Path.GetDirectoryName(lnk));
        ((IPersistFile)link).Save(lnk, true);
    }
}
