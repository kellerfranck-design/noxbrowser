// SPDX-License-Identifier: MPL-2.0
// NB-05c: shared by the migration tool and the installer (NB-05d: no longer by the launcher)
// (compiled alongside each by scripts\package\build_alpha.py).
//
// Incident of 2026-12-08: a program started from a "packaged" application (MSIX), such as the
// Claude desktop app, sees a VIRTUALIZED AppData folder. What it creates under %APPDATA% or
// %LOCALAPPDATA% really goes to %LOCALAPPDATA%\Packages\<package>\LocalCache\..., which is
// invisible to programs started normally from Windows (desktop shortcut, Explorer).
// The profile migration made there was therefore missing for the user, and NoxBrowser launched
// from the desktop created an empty profile.
// Rule: detect this context, say it, and never treat it as the user's real environment.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class NoxEnv
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern int GetCurrentPackageFullName(ref int length, StringBuilder name);

    const int APPMODEL_ERROR_NO_PACKAGE = 15700;

    // Full name of the package this process runs in, or null in the normal Windows environment.
    public static string PackageName()
    {
        try
        {
            int len = 0;
            int rc = GetCurrentPackageFullName(ref len, null);
            if (rc == APPMODEL_ERROR_NO_PACKAGE || len <= 0) return null;
            var sb = new StringBuilder(len);
            return GetCurrentPackageFullName(ref len, sb) == 0 ? sb.ToString() : "(paquet inconnu)";
        }
        catch { return null; } // API missing (old Windows): no packages
    }

    // Test made on 2026-12-08: processes started by the Claude app have NO package identity
    // (GetCurrentPackageFullName says "no package"), yet their AppData writes are still redirected.
    // Direct detection: create an empty probe file in %APPDATA% and look for it in the packages'
    // private stores. Returns the folder of the redirecting package, or null. The probe is then deleted.
    static bool probed;
    static string redirectedTo;
    public static string AppDataRedirectedTo()
    {
        if (probed) return redirectedTo;
        probed = true;
        string name = ".noxbrowser-sonde-" + Guid.NewGuid().ToString("N") + ".tmp";
        string probe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), name);
        try
        {
            File.WriteAllText(probe, "");
            string pk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Packages");
            if (Directory.Exists(pk))
                foreach (var d in Directory.GetDirectories(pk))
                    if (File.Exists(Path.Combine(d, "LocalCache", "Roaming", name))) { redirectedTo = Path.GetFileName(d); break; }
        }
        catch { }
        finally { try { File.Delete(probe); } catch { } }
        return redirectedTo;
    }

    public static bool Isolated { get { return PackageName() != null || AppDataRedirectedTo() != null; } }

    // Short name of the environment, for messages.
    public static string IsolatedBy()
    {
        string p = PackageName();
        return p != null ? PackageFamily(p) : AppDataRedirectedTo();
    }

    // Package family name without the version (e.g. "Claude_pzs8sxrjxfjjc"), for messages.
    public static string PackageFamily(string full)
    {
        if (full == null) return null;
        var p = full.Split('_');
        return p.Length >= 5 ? p[0] + "_" + p[p.Length - 1] : full;
    }

    // Path without the user's name, for logs and messages that may be shared.
    public static string Anon(string path)
    {
        if (string.IsNullOrEmpty(path)) return path;
        foreach (var kv in new[] {
            new KeyValuePair<string, string>(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "%APPDATA%"),
            new KeyValuePair<string, string>(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "%LOCALAPPDATA%"),
            new KeyValuePair<string, string>(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "%USERPROFILE%") })
        {
            if (!string.IsNullOrEmpty(kv.Key) && path.StartsWith(kv.Key, StringComparison.OrdinalIgnoreCase))
                return kv.Value + path.Substring(kv.Key.Length);
        }
        return path;
    }

    // Short description of the context, for logs.
    public static string Describe()
    {
        string p = PackageName(), r = AppDataRedirectedTo();
        if (p == null && r == null) return "Windows normal (non isolé, AppData non redirigé)";
        return "ISOLÉ — " + (p != null ? "paquet " + PackageFamily(p) : "sans identité de paquet")
            + (r != null ? ", AppData redirigé vers l'espace privé de " + r : "")
            + " : ce lancement ne vaut pas validation de l'installation réelle";
    }
}
