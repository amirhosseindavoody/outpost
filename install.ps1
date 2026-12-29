# Install the latest outpost release on Windows.
#
#   irm https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/install.ps1 | iex
#
# It downloads the portable Windows client from GitHub Releases, checks it against
# its .sha256 file, unpacks outpost.exe into %LOCALAPPDATA%\Programs\outpost and adds
# that folder to your user PATH.
#
# Settings, as environment variables:
#   OUTPOST_VERSION      a release tag such as v0.6.0 (default: the latest release)
#   OUTPOST_INSTALL_DIR  where to put outpost.exe (default: %LOCALAPPDATA%\Programs\outpost)
#   OUTPOST_NO_PATH      set to 1 to leave your PATH as it is

& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    # Windows PowerShell 5.1 may not offer TLS 1.2 by default.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $repo = 'amirhosseindavoody/outpost'

    function Fail([string] $message) {
        throw "outpost install: $message"
    }

    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        Fail 'this script installs the Windows client. On Linux, use install.sh.'
    }
    if (-not [Environment]::Is64BitOperatingSystem) {
        Fail 'there is only a 64-bit (x86_64) Windows release.'
    }

    $tag = $env:OUTPOST_VERSION
    if (-not $tag) {
        # GitHub redirects /releases/latest to /releases/tag/<tag>. Reading where
        # it lands avoids the REST API, which allows only 60 calls an hour per
        # address without a token.
        $latest = "https://github.com/$repo/releases/latest"
        try {
            $request = [Net.HttpWebRequest]::Create($latest)
            $request.Method = 'HEAD'
            $request.UserAgent = 'outpost-install'
            $response = $request.GetResponse()
            $landed = $response.ResponseUri.AbsoluteUri
            $response.Close()
        } catch {
            Fail "could not reach GitHub to find the latest release: $($_.Exception.Message)"
        }
        $prefix = "https://github.com/$repo/releases/tag/"
        if (-not $landed.StartsWith($prefix)) {
            Fail "GitHub did not point $latest at a release (got '$landed')."
        }
        $tag = $landed.Substring($prefix.Length)
    }
    if ($tag -notmatch '^v[0-9][A-Za-z0-9._+-]*$') {
        Fail "could not find a release tag (got '$tag')."
    }
    $version = $tag.Substring(1)

    $dir = $env:OUTPOST_INSTALL_DIR
    if (-not $dir) {
        $dir = Join-Path $env:LOCALAPPDATA 'Programs\outpost'
    }

    $name = "outpost-$version-x86_64-pc-windows-msvc"
    $base = "https://github.com/$repo/releases/download/$tag"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("outpost-install-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
        $zip = Join-Path $tmp "$name.zip"
        $sum = Join-Path $tmp "$name.zip.sha256"
        Write-Host "Downloading outpost $version for Windows..."
        try {
            Invoke-WebRequest -UseBasicParsing -Uri "$base/$name.zip" -OutFile $zip
            Invoke-WebRequest -UseBasicParsing -Uri "$base/$name.zip.sha256" -OutFile $sum
        } catch {
            Fail "could not download $name.zip from $base`: $($_.Exception.Message)"
        }

        $expected = ((Get-Content -Raw -Path $sum).Trim() -split '\s+')[0].ToLowerInvariant()
        $actual = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLowerInvariant()
        if (-not $expected -or $expected -ne $actual) {
            Fail "the SHA256 of $name.zip does not match its .sha256 file. Nothing was installed."
        }

        $unpacked = Join-Path $tmp 'unpacked'
        Expand-Archive -Path $zip -DestinationPath $unpacked
        $exe = Join-Path $unpacked 'outpost.exe'
        if (-not (Test-Path $exe)) {
            Fail 'the zip has no outpost.exe.'
        }

        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        try {
            Copy-Item -Force -Path $exe -Destination (Join-Path $dir 'outpost.exe')
            Copy-Item -Force -Path (Join-Path $unpacked 'VERSION') -Destination (Join-Path $dir 'VERSION') -ErrorAction SilentlyContinue
            # The Linux daemon the client installs on SSH hosts (zips from 0.6.1 on).
            Copy-Item -Force -Path (Join-Path $unpacked 'outpostd') -Destination (Join-Path $dir 'outpostd') -ErrorAction SilentlyContinue
            Copy-Item -Force -Path (Join-Path $unpacked 'outpostd.exe') -Destination (Join-Path $dir 'outpostd.exe') -ErrorAction SilentlyContinue
        } catch {
            Fail "could not write to $dir. If outpost is running, close it and try again. ($($_.Exception.Message))"
        }
    } finally {
        Remove-Item -Recurse -Force -Path $tmp -ErrorAction SilentlyContinue
    }

    Write-Host "Installed outpost $version into $dir."
    if ($env:OUTPOST_NO_PATH -ne '1') {
        $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
        $parts = @()
        if ($userPath) { $parts = @($userPath -split ';' | Where-Object { $_ }) }
        if ($parts -notcontains $dir) {
            [Environment]::SetEnvironmentVariable('Path', (($parts + $dir) -join ';'), 'User')
            Write-Host "Added $dir to your user PATH. Open a new terminal to run outpost."
        }
        if (($env:Path -split ';') -notcontains $dir) {
            $env:Path = "$env:Path;$dir"
        }
    }
}
