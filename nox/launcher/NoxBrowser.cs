// SPDX-License-Identifier: MPL-2.0
// Lanceur NoxBrowser : démarre le moteur (NB-06 : binaires officiels de Firefox, signés par Mozilla, non modifiés,
// dans core\ ; jusqu'à 0.4.0 : binaires Floorp) avec l'identité NoxBrowser (core\browser\noxbrowser.ini : nom,
// fabricant, dossier de profils %APPDATA%\NoxLab\NoxBrowser, nom d'instance). Sans cette identité, le moteur se
// comporterait comme Firefox.
//
// C'est son seul rôle (NB-05d). La gestion des profils est celle de Gecko, sans intervention :
//   - premier lancement d'une installation neuve : Gecko crée un profil NoxBrowser propre ;
//   - lancements suivants : Gecko rouvre le profil dédié à cette installation (installs.ini / profiles.ini) ;
//   - choix ou création d'un autre profil : gestionnaire de profils natif (-ProfileManager, raccourci
//     « Gestionnaire de profils NoxBrowser » du menu Démarrer) ou about:profiles.
//
// - L'identité est transmise par la variable XUL_APP_FILE (équivalent de -app), héritée par les redémarrages
//   du navigateur (mise à jour d'extension, « Redémarrer »).
// - Mode portable : si portable.ini existe à côté du lanceur, le profil est Data\profile (option -profile native).
// - Les arguments (adresses, fichiers, options du moteur) sont transmis tels quels.
// - 0.8.2 : dossier d'installation avec accents : XUL_APP_FILE relatif au dossier du moteur (voir plus bas).
// Compilé par scripts\package\build_alpha.py avec csc.exe (.NET Framework, fourni par Windows).
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("NoxBrowser")]
[assembly: AssemblyDescription("NoxBrowser")]
[assembly: AssemblyCompany("NoxLab")]
[assembly: AssemblyProduct("NoxBrowser")]
[assembly: AssemblyCopyright("NoxLab - MPL-2.0 - basé sur Firefox (Mozilla) et Floorp")]
[assembly: AssemblyVersion("@VERSION4@")]
[assembly: AssemblyFileVersion("@VERSION4@")]
[assembly: AssemblyInformationalVersion("@DISPLAY@")]

static class NoxLauncher
{
    const string Title = "NoxBrowser";

    // Ligne de commande d'origine, sans le chemin du lanceur (transmise sans reformatage).
    static string RestOfCommandLine()
    {
        string cl = Environment.CommandLine;
        int i = 0;
        if (cl.Length > 0 && cl[0] == '"') { i = cl.IndexOf('"', 1); i = i < 0 ? cl.Length : i + 1; }
        else { while (i < cl.Length && cl[i] != ' ' && cl[i] != '\t') i++; }
        return cl.Substring(i).TrimStart();
    }

    static bool HasProfileArg(string args)
    {
        foreach (var t in args.Split(' ', '\t'))
        {
            var s = t.ToLowerInvariant();
            if (s == "-profile" || s == "--profile" || s == "-p" || s == "--p" || s == "-profilemanager" || s == "--profilemanager") return true;
        }
        return false;
    }

    [STAThread]
    static int Main()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string core = Path.Combine(root, "core");
        // Moteur renommé noxbrowser.exe depuis 0.2.0 ; floorp.exe pour une version ≤ 0.1.1 restaurée par retour arrière.
        string exe = Path.Combine(core, "noxbrowser.exe");
        if (!File.Exists(exe) && File.Exists(Path.Combine(core, "floorp.exe"))) exe = Path.Combine(core, "floorp.exe");
        string ini = Path.Combine(core, "browser", "noxbrowser.ini");
        if (!File.Exists(exe) || !File.Exists(ini))
        {
            MessageBox.Show("Fichiers de NoxBrowser introuvables :\n" + exe + "\n\nRéinstallez NoxBrowser.", Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        string args = RestOfCommandLine();
        if (File.Exists(Path.Combine(root, "portable.ini")) && !HasProfileArg(args))
        {
            string prof = Path.Combine(root, "Data", "profile");
            Directory.CreateDirectory(prof);
            args = "-profile \"" + prof + "\" " + args;
        }
        var psi = new ProcessStartInfo(exe, args);
        psi.UseShellExecute = false;
        psi.WorkingDirectory = core;
        // 0.8.2 : le moteur lit XUL_APP_FILE dans le jeu de caractères ANSI de Windows puis le traite comme de l'UTF-8 ;
        // un dossier avec accents (D:\Jeux vidéo\…, compte Windows « Gérard »…) donnait « Couldn't read application.ini ».
        // Dans ce cas, chemin relatif au dossier du moteur (dossier courant, hérité aussi par les redémarrages).
        bool ascii = true;
        foreach (char c in ini) if (c > 127) { ascii = false; break; }
        psi.EnvironmentVariables["XUL_APP_FILE"] = ascii ? ini : Path.Combine("browser", Path.GetFileName(ini));
        try { Process.Start(psi); }
        catch (Exception e)
        {
            MessageBox.Show("Impossible de démarrer NoxBrowser :\n" + e.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }
        return 0;
    }
}
