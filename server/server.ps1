# Throw Tracker local server.
# Serves the web app over HTTPS on your Wi-Fi (phones need HTTPS for camera access)
# and proxies video links so the browser can read their frames.
# No installs needed: uses Windows PowerShell + .NET. Optional: yt-dlp for YouTube/Instagram/etc. links.
param(
    [int]$Port = 8443,
    [int]$HttpPort = 8080
)
$ErrorActionPreference = 'Stop'
$appRoot = Split-Path -Parent $PSScriptRoot
$publicDir = Join-Path $appRoot 'public'

# ---- LAN addresses -------------------------------------------------------
$ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.AddressState -eq 'Preferred' } |
    Select-Object -ExpandProperty IPAddress)

# ---- Self-signed certificate (re-made when your IP changes) ----------------
$certName = 'Throw Tracker Local'
$cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.FriendlyName -eq $certName -and $_.NotAfter -gt (Get-Date).AddDays(7) } | Select-Object -First 1
if ($cert) {
    $san = ($cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' }).Format($false)
    foreach ($ip in $ips) { if ($san -notmatch [regex]::Escape($ip)) { $cert = $null; break } }
}
if (-not $cert) {
    Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.FriendlyName -eq $certName } | Remove-Item -ErrorAction SilentlyContinue
    $sanText = '2.5.29.17={text}DNS=localhost&IPAddress=127.0.0.1'
    foreach ($ip in $ips) { $sanText += "&IPAddress=$ip" }
    Write-Host 'Creating a local HTTPS certificate...'
    $cert = New-SelfSignedCertificate -Subject 'CN=Throw Tracker' -FriendlyName $certName -TextExtension @($sanText) `
        -CertStoreLocation Cert:\CurrentUser\My -KeyAlgorithm RSA -KeyLength 2048 -KeyExportPolicy Exportable `
        -Provider 'Microsoft Enhanced RSA and AES Cryptographic Provider' -HashAlgorithm SHA256 -NotAfter (Get-Date).AddYears(2)
}

# ---- Optional yt-dlp -----------------------------------------------------
# Pick up tools installed since this window was opened.
$env:Path = (@($env:Path) + @("User", "Machine" | ForEach-Object { [Environment]::GetEnvironmentVariable("Path", $_) }) | Where-Object { $_ }) -join ";"
$ytdlp = $null
$local = Join-Path $appRoot 'tools\yt-dlp.exe'
if (Test-Path $local) { $ytdlp = $local }
elseif (Get-Command yt-dlp -ErrorAction SilentlyContinue) { $ytdlp = (Get-Command yt-dlp).Source }

# ---- Firewall (only possible when run as admin) -----------------------------
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($isAdmin -and -not (Get-NetFirewallRule -DisplayName 'Throw Tracker' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'Throw Tracker' -Direction Inbound -Protocol TCP -LocalPort $Port, $HttpPort -Action Allow -Profile Private, Domain | Out-Null
    Write-Host 'Added Windows Firewall rule "Throw Tracker".'
}

$cs = @'
using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

public static class ThrowTrackerServer
{
    class Req
    {
        public string Method;
        public string Path;
        public Dictionary<string, string> Query = new Dictionary<string, string>();
        public Dictionary<string, string> Headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    }

    static string Root;
    static X509Certificate2 Cert;
    static string YtDlp;
    static string InfoJson;
    static ConcurrentDictionary<string, string> Sources = new ConcurrentDictionary<string, string>();
    static int NextId = 0;

    static readonly Dictionary<string, string> Mime = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        {".html","text/html; charset=utf-8"}, {".js","text/javascript; charset=utf-8"}, {".css","text/css; charset=utf-8"},
        {".json","application/json"}, {".svg","image/svg+xml"}, {".png","image/png"}, {".ico","image/x-icon"},
        {".mp4","video/mp4"}, {".webm","video/webm"}, {".webmanifest","application/manifest+json"}, {".woff2","font/woff2"}, {".txt","text/plain; charset=utf-8"}
    };

    public static void Start(string root, X509Certificate2 cert, int httpsPort, int httpPort, string ytdlp, string infoJson)
    {
        Root = Path.GetFullPath(root).TrimEnd('\\') + "\\";
        Cert = cert; YtDlp = string.IsNullOrEmpty(ytdlp) ? null : ytdlp; InfoJson = infoJson;
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        try { ServicePointManager.SecurityProtocol |= (SecurityProtocolType)12288; } catch { }
        ServicePointManager.DefaultConnectionLimit = 64;
        Listen(httpsPort, true);
        if (httpPort > 0) Listen(httpPort, false);
    }

    static void Listen(int port, bool tls)
    {
        var listener = new TcpListener(IPAddress.Any, port);
        listener.Start();
        Task.Run(async () => {
            while (true)
            {
                TcpClient c = await listener.AcceptTcpClientAsync();
                var ignored = Handle(c, tls);
            }
        });
    }

    static async Task Handle(TcpClient client, bool tls)
    {
        try
        {
            using (client)
            {
                client.NoDelay = true;
                Stream s = client.GetStream();
                if (tls)
                {
                    var ssl = new SslStream(s, false);
                    var auth = ssl.AuthenticateAsServerAsync(Cert, false, SslProtocols.Tls12, false);
                    if (await Task.WhenAny(auth, Task.Delay(15000)) != auth) return;
                    await auth;
                    s = ssl;
                }
                using (s)
                {
                    while (true)
                    {
                        Req req = await ReadRequest(s);
                        if (req == null) break;
                        bool keep = await Route(req, s);
                        string conn;
                        if (!keep || (req.Headers.TryGetValue("Connection", out conn) && conn.ToLowerInvariant() == "close")) break;
                    }
                }
            }
        }
        catch (Exception) { }
    }

    static async Task<Req> ReadRequest(Stream s)
    {
        var buf = new byte[8192];
        int len = 0;
        while (true)
        {
            if (len >= buf.Length) return null;
            Task<int> read = s.ReadAsync(buf, len, buf.Length - len);
            if (await Task.WhenAny(read, Task.Delay(20000)) != read) return null;
            int n = await read;
            if (n <= 0) return null;
            len += n;
            string text = Encoding.ASCII.GetString(buf, 0, len);
            int end = text.IndexOf("\r\n\r\n");
            if (end < 0) continue;
            string[] lines = text.Substring(0, end).Split(new[] { "\r\n" }, StringSplitOptions.None);
            string[] first = lines[0].Split(' ');
            if (first.Length < 2) return null;
            var req = new Req();
            req.Method = first[0];
            string target = first[1];
            int q = target.IndexOf('?');
            req.Path = Uri.UnescapeDataString(q >= 0 ? target.Substring(0, q) : target);
            if (q >= 0)
            {
                foreach (string part in target.Substring(q + 1).Split('&'))
                {
                    if (part.Length == 0) continue;
                    int eq = part.IndexOf('=');
                    string k = Uri.UnescapeDataString((eq >= 0 ? part.Substring(0, eq) : part).Replace('+', ' '));
                    string v = eq >= 0 ? Uri.UnescapeDataString(part.Substring(eq + 1).Replace('+', ' ')) : "";
                    req.Query[k] = v;
                }
            }
            for (int i = 1; i < lines.Length; i++)
            {
                int c = lines[i].IndexOf(':');
                if (c > 0) req.Headers[lines[i].Substring(0, c).Trim()] = lines[i].Substring(c + 1).Trim();
            }
            return req;
        }
    }

    static async Task WriteHead(Stream s, int code, string reason, Dictionary<string, string> headers)
    {
        var sb = new StringBuilder();
        sb.Append("HTTP/1.1 ").Append(code).Append(' ').Append(reason).Append("\r\n");
        foreach (var kv in headers) sb.Append(kv.Key).Append(": ").Append(kv.Value).Append("\r\n");
        sb.Append("\r\n");
        byte[] b = Encoding.ASCII.GetBytes(sb.ToString());
        await s.WriteAsync(b, 0, b.Length);
    }

    static async Task<bool> Send(Stream s, int code, string reason, string type, byte[] body)
    {
        var h = new Dictionary<string, string>();
        h["Content-Type"] = type;
        h["Content-Length"] = body.Length.ToString();
        h["Cache-Control"] = "no-cache";
        await WriteHead(s, code, reason, h);
        await s.WriteAsync(body, 0, body.Length);
        await s.FlushAsync();
        return true;
    }

    static Task<bool> SendJson(Stream s, int code, string json)
    {
        return Send(s, code, code == 200 ? "OK" : "Error", "application/json", Encoding.UTF8.GetBytes(json));
    }

    static string J(string v)
    {
        if (v == null) return "null";
        return "\"" + v.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ") + "\"";
    }

    static async Task<bool> Route(Req req, Stream s)
    {
        if (req.Path == "/api/info") return await SendJson(s, 200, InfoJson);
        if (req.Path == "/api/resolve")
        {
            string url;
            if (!req.Query.TryGetValue("url", out url) || url.Trim().Length == 0) return await SendJson(s, 400, "{\"ok\":false,\"error\":\"No link given.\"}");
            string err = null;
            string max;
            int height = req.Query.TryGetValue("max", out max) && max == "720" ? 720 : 1080;
            string direct = await Task.Run(() => Resolve(url.Trim(), height, out err));
            if (direct == null) return await SendJson(s, 200, "{\"ok\":false,\"error\":" + J(err) + "}");
            string id = Interlocked.Increment(ref NextId).ToString();
            Sources[id] = direct;
            return await SendJson(s, 200, "{\"ok\":true,\"src\":\"/api/video?id=" + id + "\"}");
        }
        if (req.Path == "/api/video")
        {
            string id, target;
            if (!req.Query.TryGetValue("id", out id) || !Sources.TryGetValue(id, out target)) return await SendJson(s, 404, "{\"ok\":false}");
            return await Proxy(req, s, target);
        }
        return await ServeFile(req, s);
    }

    static async Task<bool> ServeFile(Req req, Stream s)
    {
        string rel = req.Path == "/" ? "index.html" : req.Path.TrimStart('/').Replace('/', '\\');
        string full = null;
        try { full = Path.GetFullPath(Path.Combine(Root, rel)); } catch { }
        if (full == null || !full.StartsWith(Root, StringComparison.OrdinalIgnoreCase)) return await Send(s, 403, "Forbidden", "text/plain", Encoding.ASCII.GetBytes("Forbidden"));
        if (!File.Exists(full)) return await Send(s, 404, "Not Found", "text/plain", Encoding.ASCII.GetBytes("Not found"));
        string type;
        if (!Mime.TryGetValue(Path.GetExtension(full), out type)) type = "application/octet-stream";
        return await Send(s, 200, "OK", type, File.ReadAllBytes(full));
    }

    static string Resolve(string url, int height, out string err)
    {
        err = null;
        Uri u;
        if (!Uri.TryCreate(url, UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https")) { err = "Paste a full http(s) link."; return null; }
        string host = u.Host.ToLowerInvariant();

        // Share links that can be turned into direct file links.
        if (host.EndsWith("dropbox.com"))
        {
            url = Regex.Replace(url, @"([?&])dl=0", "$1raw=1");
            if (!url.Contains("raw=1")) url += (url.Contains("?") ? "&" : "?") + "raw=1";
        }
        Match gd = Regex.Match(url, @"drive\.google\.com/file/d/([^/?#]+)");
        if (gd.Success) url = "https://drive.google.com/uc?export=download&id=" + gd.Groups[1].Value;

        bool site = Regex.IsMatch(host, @"(^|\.)(youtube\.com|youtu\.be|vimeo\.com|instagram\.com|tiktok\.com|twitter\.com|x\.com|facebook\.com|fb\.watch|reddit\.com|streamable\.com|twitch\.tv|dailymotion\.com)$");
        string type = null;
        if (!site)
        {
            type = Probe(url);
            if (type != null && (type.StartsWith("video/") || type.StartsWith("application/octet-stream") || type.Contains("mp4"))) return url;
        }
        if (YtDlp != null)
        {
            string viaYt = RunYtDlp(url, height, out err);
            if (viaYt != null) return viaYt;
            return null;
        }
        if (site) err = "Links from " + host + " need yt-dlp. Install it (winget install yt-dlp), restart the server, and try again. Or download the video and use Upload.";
        else if (type == null) err = "Couldn't reach that link from the computer running the server.";
        else err = "That link returned \"" + type + "\", not a video file. Use a direct .mp4/.webm/.mov link, install yt-dlp for video sites, or Upload the file.";
        return null;
    }

    static string Probe(string url)
    {
        try
        {
            var wr = (HttpWebRequest)WebRequest.Create(url);
            wr.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ThrowTracker";
            wr.AddRange(0L, 0L);
            wr.Timeout = 15000;
            using (var resp = (HttpWebResponse)wr.GetResponse()) return resp.ContentType ?? "";
        }
        catch (WebException we)
        {
            var r = we.Response as HttpWebResponse;
            if (r != null) { string t = r.ContentType; r.Close(); return t ?? ""; }
            return null;
        }
        catch { return null; }
    }

    static string RunYtDlp(string url, int height, out string err)
    {
        err = null;
        try
        {
            var psi = new ProcessStartInfo(YtDlp);
            // no-certifi: trust the certificates Windows trusts, so antivirus web scanning does not break it.
            psi.Arguments = "--compat-options no-certifi -g --no-playlist --no-warnings -f \"bv*[ext=mp4][vcodec^=avc1][height<=" + height + "]/b[ext=mp4]/bv*[ext=mp4]/b\" \"" + url.Replace("\"", "") + "\"";
            psi.UseShellExecute = false;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.CreateNoWindow = true;
            using (var p = Process.Start(psi))
            {
                Task<string> outTask = p.StandardOutput.ReadToEndAsync();
                Task<string> errTask = p.StandardError.ReadToEndAsync();
                if (!p.WaitForExit(90000)) { try { p.Kill(); } catch { } err = "yt-dlp took too long."; return null; }
                foreach (string line in outTask.Result.Split('\n'))
                {
                    string l = line.Trim();
                    if (l.StartsWith("http")) return l;
                }
                err = "yt-dlp couldn't get that video: " + errTask.Result.Trim();
                return null;
            }
        }
        catch (Exception e) { err = "Couldn't run yt-dlp: " + e.Message; return null; }
    }

    static async Task<bool> Proxy(Req req, Stream s, string target)
    {
        var wr = (HttpWebRequest)WebRequest.Create(target);
        wr.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ThrowTracker";
        wr.Timeout = 30000;
        wr.ReadWriteTimeout = 60000;
        string range;
        if (req.Headers.TryGetValue("Range", out range))
        {
            Match m = Regex.Match(range, @"bytes=(\d*)-(\d*)");
            if (m.Success)
            {
                string a = m.Groups[1].Value, b = m.Groups[2].Value;
                if (a.Length > 0 && b.Length > 0) wr.AddRange(long.Parse(a), long.Parse(b));
                else if (a.Length > 0) wr.AddRange(long.Parse(a));
                else if (b.Length > 0) wr.AddRange(-long.Parse(b));
            }
        }
        HttpWebResponse resp = null;
        string failure = null;
        try { resp = (HttpWebResponse)await wr.GetResponseAsync(); }
        catch (WebException we)
        {
            resp = we.Response as HttpWebResponse;
            failure = we.Message;
        }
        if (resp == null) return await SendJson(s, 502, "{\"ok\":false,\"error\":" + J(failure) + "}");
        using (resp)
        {
            int code = (int)resp.StatusCode;
            var h = new Dictionary<string, string>();
            string type = resp.ContentType;
            if (string.IsNullOrEmpty(type) || type.StartsWith("application/octet-stream") || type.StartsWith("text/plain"))
                type = target.ToLowerInvariant().Contains(".webm") ? "video/webm" : "video/mp4";
            h["Content-Type"] = type;
            bool keep = resp.ContentLength >= 0;
            if (keep) h["Content-Length"] = resp.ContentLength.ToString();
            else h["Connection"] = "close";
            string cr = resp.Headers["Content-Range"];
            if (cr != null) h["Content-Range"] = cr;
            h["Accept-Ranges"] = "bytes";
            h["Cache-Control"] = "no-cache";
            await WriteHead(s, code, code == 206 ? "Partial Content" : resp.StatusDescription, h);
            using (Stream rs = resp.GetResponseStream()) await rs.CopyToAsync(s, 65536);
            await s.FlushAsync();
            return keep;
        }
    }
}
'@

Add-Type -TypeDefinition $cs -Language CSharp

$ipJson = ($ips | ForEach-Object { '"' + $_ + '"' }) -join ','
$info = '{"ytdlp":' + ($(if ($ytdlp) { 'true' } else { 'false' })) + ',"ips":[' + $ipJson + '],"httpsPort":' + $Port + ',"httpPort":' + $HttpPort + '}'

try {
    [ThrowTrackerServer]::Start($publicDir, $cert, $Port, $HttpPort, $ytdlp, $info)
} catch {
    Write-Host "Couldn't start: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "Is another copy already running, or is port $Port / $HttpPort in use? Try: start.bat -Port 9443 -HttpPort 9080"
    exit 1
}

Write-Host ''
Write-Host '  THROW TRACKER is running' -ForegroundColor Green
Write-Host ''
Write-Host "  On this computer:  http://localhost:$HttpPort"
foreach ($ip in $ips) { Write-Host "  On your phone:     https://${ip}:$Port" -ForegroundColor Cyan }
Write-Host ''
Write-Host '  Phone and computer must be on the same Wi-Fi.'
Write-Host '  Your phone will warn about the certificate (it is self-made). Tap'
Write-Host '  "Advanced" -> "Proceed" (Android) or "Show Details" -> "visit this website" (iPhone).'
if (-not $ytdlp) { Write-Host '  YouTube/Instagram links: install yt-dlp (winget install yt-dlp) and restart.' -ForegroundColor DarkYellow }
if (-not $isAdmin) { Write-Host '  If your phone cannot connect, allow this app through Windows Firewall when asked,' -ForegroundColor DarkYellow; Write-Host '  or run start.bat once as administrator to add a firewall rule.' -ForegroundColor DarkYellow }
Write-Host ''
Write-Host '  Press Ctrl+C to stop.'
while ($true) { Start-Sleep -Seconds 1 }
