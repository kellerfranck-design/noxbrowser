// SPDX-License-Identifier: MPL-2.0
// NoxSign (NB-05e) : clés et signatures des manifestes NoxUpdate (ECDSA P-256, SHA-256, signature IEEE P1363
// encodée en base64, le format de WebCrypto qui la vérifie dans le navigateur).
//   NoxSign genkey <clé-privée.json> <clé-publique.jwk.json>   crée la paire (refuse d'écraser une clé existante)
//   NoxSign sign   <clé-privée.json> <fichier>                 écrit <fichier>.sig
//   NoxSign verify <clé-publique.jwk.json> <fichier>           vérifie <fichier>.sig (code 0 si valide)
// NB-09, clé protégée : magasin de clés de Windows (CNG, fournisseur logiciel, profil de l'utilisateur), clé marquée
// NON EXPORTABLE : on peut signer avec, personne ne peut la relire (ni un script, ni une IA, ni un journal).
//   NoxSign cng-existe  <nom>                                   code 0 si la clé existe
//   NoxSign cng-publique <nom>                                  affiche la clé publique (JWK) de la clé protégée
//   NoxSign cng-sign    <nom> <fichier>                         écrit <fichier>.sig avec la clé protégée
//   NoxSign proteger    <clé-privée.json> <clé-publique.jwk.json> <nom> <secours.bin>
//        importe la clé dans le magasin (non exportable), vérifie une signature, puis écrit une copie de secours
//        CHIFFRÉE par un mot de passe demandé à l'utilisateur (AES-256 + HMAC-SHA256, PBKDF2-SHA256 600 000 tours),
//        relue et vérifiée. Le fichier en clair est ensuite effacé par scripts/proteger-cle-signature.ps1.
//   NoxSign restaurer   <secours.bin> <clé-publique.jwk.json> <nom>   réimporte la copie de secours (nouveau PC…)
//   NoxSign cng-supprimer <nom>                                 tests seulement (nom finissant par -Test)
// La clé privée ne doit jamais entrer dans le dépôt. Compilé avec le csc.exe de Windows (.NET Framework 4.8).
using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

static class NoxSign
{
    const int ITER = 600000;
    static readonly byte[] MAGIC = Encoding.ASCII.GetBytes("NOXSECOURS1");

    static CngKey OpenKey(string name)
    {
        if (!CngKey.Exists(name, CngProvider.MicrosoftSoftwareKeyStorageProvider)) throw new Exception("clé protégée absente : " + name);
        return CngKey.Open(name, CngProvider.MicrosoftSoftwareKeyStorageProvider);
    }
    static string PublicJwk(CngKey k)
    {
        byte[] b = k.Export(CngKeyBlobFormat.EccPublicBlob); // en-tête 8 octets, X, Y
        var x = new byte[32]; var y = new byte[32];
        Buffer.BlockCopy(b, 8, x, 0, 32); Buffer.BlockCopy(b, 40, y, 0, 32);
        return "{\"kty\":\"EC\",\"crv\":\"P-256\",\"x\":\"" + B64u(x) + "\",\"y\":\"" + B64u(y) + "\"}";
    }
    static bool SamePublic(string jwkA, string jwkB) { return Field(jwkA, "x") == Field(jwkB, "x") && Field(jwkA, "y") == Field(jwkB, "y"); }

    // Clé privée JWK -> clé CNG persistante, NON EXPORTABLE (le bloc privé est posé avant la finalisation de la clé)
    static void Import(string privJson, string name)
    {
        byte[] x = FromB64u(Field(privJson, "x")), y = FromB64u(Field(privJson, "y")), d = FromB64u(Field(privJson, "d"));
        var blob = new byte[8 + 96];
        BitConverter.GetBytes(0x32534345).CopyTo(blob, 0); // BCRYPT_ECDSA_PRIVATE_P256_MAGIC
        BitConverter.GetBytes(32).CopyTo(blob, 4);
        Buffer.BlockCopy(x, 0, blob, 8, 32); Buffer.BlockCopy(y, 0, blob, 40, 32); Buffer.BlockCopy(d, 0, blob, 72, 32);
        var p = new CngKeyCreationParameters
        {
            Provider = CngProvider.MicrosoftSoftwareKeyStorageProvider,
            ExportPolicy = CngExportPolicies.None,
            KeyUsage = CngKeyUsages.Signing,
            KeyCreationOptions = CngKeyCreationOptions.None,
        };
        p.Parameters.Add(new CngProperty(CngKeyBlobFormat.EccPrivateBlob.Format, blob, CngPropertyOptions.None));
        using (CngKey.Create(CngAlgorithm.ECDsaP256, name, p)) { }
        Array.Clear(blob, 0, blob.Length); Array.Clear(d, 0, d.Length);
    }
    static byte[] SignCng(string name, byte[] data)
    {
        using (var k = OpenKey(name))
        using (var e = new ECDsaCng(k)) return e.SignData(data, HashAlgorithmName.SHA256);
    }
    static bool CheckRoundTrip(string name, string pubJwk)
    {
        byte[] probe = Encoding.UTF8.GetBytes("NoxSign test " + DateTime.UtcNow.Ticks);
        byte[] sig = SignCng(name, probe);
        using (var v = Load(pubJwk, false)) return v.VerifyData(probe, sig, HashAlgorithmName.SHA256);
    }

    static string ReadPassword(string prompt)
    {
        string env = Environment.GetEnvironmentVariable("NOXSIGN_MOTDEPASSE_TEST");
        if (!string.IsNullOrEmpty(env)) return env;
        Console.Write(prompt);
        var sb = new StringBuilder();
        while (true)
        {
            var k = Console.ReadKey(true);
            if (k.Key == ConsoleKey.Enter) break;
            if (k.Key == ConsoleKey.Backspace) { if (sb.Length > 0) sb.Length--; continue; }
            sb.Append(k.KeyChar);
        }
        Console.WriteLine();
        return sb.ToString();
    }
    static void Derive(string pw, byte[] salt, int iter, out byte[] enc, out byte[] mac)
    {
        using (var kdf = new Rfc2898DeriveBytes(pw, salt, iter, HashAlgorithmName.SHA256))
        {
            byte[] k = kdf.GetBytes(64);
            enc = new byte[32]; mac = new byte[32];
            Buffer.BlockCopy(k, 0, enc, 0, 32); Buffer.BlockCopy(k, 32, mac, 0, 32);
        }
    }
    static byte[] Seal(byte[] plain, string pw)
    {
        var rng = RandomNumberGenerator.Create();
        byte[] salt = new byte[16], iv = new byte[16]; rng.GetBytes(salt); rng.GetBytes(iv);
        byte[] ek, mk; Derive(pw, salt, ITER, out ek, out mk);
        byte[] ct;
        using (var aes = Aes.Create()) { aes.Key = ek; aes.IV = iv; aes.Mode = CipherMode.CBC; aes.Padding = PaddingMode.PKCS7; using (var t = aes.CreateEncryptor()) ct = t.TransformFinalBlock(plain, 0, plain.Length); }
        var ms = new MemoryStream();
        ms.Write(MAGIC, 0, MAGIC.Length); ms.Write(salt, 0, 16); ms.Write(BitConverter.GetBytes(ITER), 0, 4); ms.Write(iv, 0, 16); ms.Write(ct, 0, ct.Length);
        byte[] body = ms.ToArray();
        byte[] tag; using (var h = new HMACSHA256(mk)) tag = h.ComputeHash(body);
        var all = new byte[body.Length + 32]; Buffer.BlockCopy(body, 0, all, 0, body.Length); Buffer.BlockCopy(tag, 0, all, body.Length, 32);
        return all;
    }
    static byte[] Open(byte[] all, string pw)
    {
        int m = MAGIC.Length;
        if (all.Length < m + 36 + 32 + 16) throw new Exception("copie de secours tronquée");
        for (int i = 0; i < m; i++) if (all[i] != MAGIC[i]) throw new Exception("ce fichier n'est pas une copie de secours NoxSign");
        byte[] salt = new byte[16]; Buffer.BlockCopy(all, m, salt, 0, 16);
        int iter = BitConverter.ToInt32(all, m + 16);
        byte[] iv = new byte[16]; Buffer.BlockCopy(all, m + 20, iv, 0, 16);
        int bodyLen = all.Length - 32;
        byte[] ek, mk; Derive(pw, salt, iter, out ek, out mk);
        byte[] tag; using (var h = new HMACSHA256(mk)) tag = h.ComputeHash(all, 0, bodyLen);
        int diff = 0; for (int i = 0; i < 32; i++) diff |= tag[i] ^ all[bodyLen + i];
        if (diff != 0) throw new Exception("mot de passe incorrect ou copie de secours altérée");
        int ctStart = m + 36;
        using (var aes = Aes.Create()) { aes.Key = ek; aes.IV = iv; aes.Mode = CipherMode.CBC; aes.Padding = PaddingMode.PKCS7; using (var t = aes.CreateDecryptor()) return t.TransformFinalBlock(all, ctStart, bodyLen - ctStart); }
    }

    static string B64u(byte[] b) { return Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_'); }
    static byte[] FromB64u(string s)
    {
        s = s.Replace('-', '+').Replace('_', '/');
        while (s.Length % 4 != 0) s += "=";
        return Convert.FromBase64String(s);
    }
    static string Field(string json, string name)
    {
        var m = Regex.Match(json, "\"" + name + "\"\\s*:\\s*\"([^\"]+)\"");
        if (!m.Success) throw new Exception("champ absent : " + name);
        return m.Groups[1].Value;
    }
    static ECDsa Load(string path, bool priv)
    {
        string j = File.ReadAllText(path);
        var p = new ECParameters { Curve = ECCurve.NamedCurves.nistP256, Q = new ECPoint { X = FromB64u(Field(j, "x")), Y = FromB64u(Field(j, "y")) } };
        if (priv) p.D = FromB64u(Field(j, "d"));
        return ECDsa.Create(p);
    }

    static int Main(string[] a)
    {
        try
        {
            if (a.Length == 3 && a[0] == "genkey")
            {
                if (File.Exists(a[1])) { Console.Error.WriteLine("clé privée déjà présente : rien n'est écrasé"); return 2; }
                using (var k = ECDsa.Create(ECCurve.NamedCurves.nistP256))
                {
                    var p = k.ExportParameters(true);
                    string x = B64u(p.Q.X), y = B64u(p.Q.Y);
                    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(a[1])));
                    File.WriteAllText(a[1], "{\"kty\":\"EC\",\"crv\":\"P-256\",\"x\":\"" + x + "\",\"y\":\"" + y + "\",\"d\":\"" + B64u(p.D) + "\"}", new UTF8Encoding(false));
                    File.WriteAllText(a[2], "{\"kty\":\"EC\",\"crv\":\"P-256\",\"x\":\"" + x + "\",\"y\":\"" + y + "\"}\n", new UTF8Encoding(false));
                }
                Console.WriteLine("paire de clés créée");
                return 0;
            }
            if (a.Length == 3 && a[0] == "sign")
            {
                using (var k = Load(a[1], true))
                {
                    byte[] sig = k.SignData(File.ReadAllBytes(a[2]), HashAlgorithmName.SHA256);
                    File.WriteAllText(a[2] + ".sig", Convert.ToBase64String(sig) + "\n", new UTF8Encoding(false));
                }
                Console.WriteLine("signé : " + a[2] + ".sig");
                return 0;
            }
            if (a.Length == 2 && a[0] == "cng-existe")
                return CngKey.Exists(a[1], CngProvider.MicrosoftSoftwareKeyStorageProvider) ? 0 : 1;
            if (a.Length == 2 && a[0] == "cng-publique")
            {
                using (var k = OpenKey(a[1])) Console.WriteLine(PublicJwk(k));
                return 0;
            }
            if (a.Length == 3 && a[0] == "cng-sign")
            {
                byte[] sig = SignCng(a[1], File.ReadAllBytes(a[2]));
                File.WriteAllText(a[2] + ".sig", Convert.ToBase64String(sig) + "\n", new UTF8Encoding(false));
                Console.WriteLine("signé (clé protégée) : " + a[2] + ".sig");
                return 0;
            }
            if (a.Length == 2 && a[0] == "cng-supprimer")
            {
                if (!a[1].EndsWith("-Test")) { Console.Error.WriteLine("refusé : seules les clés de test (-Test) se suppriment ici"); return 2; }
                if (CngKey.Exists(a[1], CngProvider.MicrosoftSoftwareKeyStorageProvider)) using (var k = OpenKey(a[1])) k.Delete();
                return 0;
            }
            if (a.Length == 5 && a[0] == "proteger")
            {
                string priv = File.ReadAllText(a[1]), pub = File.ReadAllText(a[2]);
                if (!SamePublic(priv, pub)) { Console.Error.WriteLine("la clé privée ne correspond pas à la clé publique intégrée au navigateur : rien n'est fait"); return 2; }
                if (CngKey.Exists(a[3], CngProvider.MicrosoftSoftwareKeyStorageProvider))
                {
                    using (var k = OpenKey(a[3])) if (!SamePublic(PublicJwk(k), pub)) { Console.Error.WriteLine("une AUTRE clé porte déjà ce nom dans le magasin : rien n'est fait"); return 2; }
                    Console.WriteLine("clé déjà présente dans le magasin protégé");
                }
                else { Import(priv, a[3]); Console.WriteLine("clé importée dans le magasin de Windows (non exportable)"); }
                using (var k = OpenKey(a[3]))
                {
                    if (k.ExportPolicy != CngExportPolicies.None) { Console.Error.WriteLine("la clé du magasin est exportable : refusé"); return 2; }
                }
                if (!CheckRoundTrip(a[3], a[2])) { Console.Error.WriteLine("signature d'essai INVALIDE : rien n'est effacé"); return 2; }
                Console.WriteLine("signature d'essai valide avec la clé publique du navigateur");
                if (File.Exists(a[4])) { Console.Error.WriteLine("copie de secours déjà présente (" + a[4] + ") : rien n'est écrasé"); return 2; }
                string pw = ReadPassword("Mot de passe de la copie de secours (12 caractères au moins) : ");
                if (pw.Length < 12) { Console.Error.WriteLine("mot de passe trop court"); return 2; }
                if (Environment.GetEnvironmentVariable("NOXSIGN_MOTDEPASSE_TEST") == null && ReadPassword("Confirmez le mot de passe : ") != pw) { Console.Error.WriteLine("les deux saisies diffèrent"); return 2; }
                byte[] plain = Encoding.UTF8.GetBytes(priv);
                byte[] sealedBytes = Seal(plain, pw);
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(a[4])));
                File.WriteAllBytes(a[4], sealedBytes);
                byte[] back = Open(File.ReadAllBytes(a[4]), pw);
                bool same = back.Length == plain.Length; for (int i = 0; same && i < back.Length; i++) same = back[i] == plain[i];
                Array.Clear(plain, 0, plain.Length); Array.Clear(back, 0, back.Length);
                if (!same) { Console.Error.WriteLine("copie de secours illisible à la relecture"); return 2; }
                Console.WriteLine("copie de secours chiffrée écrite et relue : " + a[4]);
                return 0;
            }
            if (a.Length == 4 && a[0] == "restaurer")
            {
                string pub = File.ReadAllText(a[2]);
                if (CngKey.Exists(a[3], CngProvider.MicrosoftSoftwareKeyStorageProvider)) { Console.Error.WriteLine("une clé porte déjà ce nom : rien n'est fait"); return 2; }
                string pw = ReadPassword("Mot de passe de la copie de secours : ");
                byte[] plain = Open(File.ReadAllBytes(a[1]), pw);
                string priv = Encoding.UTF8.GetString(plain);
                Array.Clear(plain, 0, plain.Length);
                if (!SamePublic(priv, pub)) { Console.Error.WriteLine("cette copie ne correspond pas à la clé publique du navigateur"); return 2; }
                Import(priv, a[3]);
                priv = null;
                if (!CheckRoundTrip(a[3], a[2])) { Console.Error.WriteLine("signature d'essai INVALIDE"); return 2; }
                Console.WriteLine("clé restaurée dans le magasin de Windows (non exportable), signature d'essai valide");
                return 0;
            }
            if (a.Length == 3 && a[0] == "verify")
            {
                using (var k = Load(a[1], false))
                {
                    bool ok = k.VerifyData(File.ReadAllBytes(a[2]), Convert.FromBase64String(File.ReadAllText(a[2] + ".sig").Trim()), HashAlgorithmName.SHA256);
                    Console.WriteLine(ok ? "signature valide" : "signature INVALIDE");
                    return ok ? 0 : 1;
                }
            }
            Console.Error.WriteLine("usage : NoxSign genkey|sign|verify ...");
            return 64;
        }
        catch (Exception e) { Console.Error.WriteLine("erreur : " + e.Message); return 3; }
    }
}
