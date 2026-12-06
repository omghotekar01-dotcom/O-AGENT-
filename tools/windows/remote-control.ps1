[CmdletBinding()]
param([switch]$Trusted)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"

# This process MUST remain visible in the interactive Windows login session.
# It is never auto-started by O-AGENT.cmd, does not create a network listener,
# and stops accepting input when its terminal closes or the short lease expires.
$config = Read-OAgentConfig
if ($Trusted -and -not (($config.PSObject.Properties.Name -contains 'RemoteControlTrusted') -and $config.RemoteControlTrusted -eq $true)) {
    throw 'One-tap remote control was not enabled by the local Windows user.'
}
$workerId = [string]$config.WorkerId
$secret = Unlock-OAgentSecret $config.WorkerTokenEncrypted
# Follow the actual port saved by O-AGENT.cmd, even when this companion
# is launched in a NEW Explorer/PowerShell process without OAGENT_PORT.
$port = 8787
$running = Get-OAgentPidState
if ($running -and ($running.PSObject.Properties.Name -contains 'Port') -and $running.Port) {
    $port = [int]$running.Port
}
if ($env:OAGENT_PORT) { $port = [int]$env:OAGENT_PORT }
if ($port -lt 1024 -or $port -gt 65535) { throw 'Invalid O-AGENT backend port.' }
$origin = "http://127.0.0.1:$port"
$headers = @{ Authorization = "Bearer $secret" }
$secret = $null

function Get-OAgentInputError([System.Management.Automation.ErrorRecord]$failure) {
    # Prefer the backend's sanitized JSON error over PS 5.1's generic
    # "remote server returned an error" status. Never print token/headers.
    $details = $null
    if ($failure.ErrorDetails) { $details = $failure.ErrorDetails.Message }
    $webException = $failure.Exception
    if (($webException -isnot [System.Net.WebException]) -and
        ($webException.InnerException -is [System.Net.WebException])) {
        $webException = $webException.InnerException
    }
    if (-not $details -and ($webException -is [System.Net.WebException]) -and
        $webException.Response) {
        try {
            $stream = $webException.Response.GetResponseStream()
            if ($stream) {
                $reader = New-Object System.IO.StreamReader($stream)
                try { $details = $reader.ReadToEnd() }
                finally { $reader.Dispose() }
            }
        } catch { }
    }
    if ($details) {
        try {
            $json = $details | ConvertFrom-Json
            if ($json -and ($json.PSObject.Properties.Name -contains 'error') -and $json.error) {
                return ([string]$json.error).Substring(0, [Math]::Min(400, ([string]$json.error).Length))
            }
        } catch { }
    }
    if ($webException -is [System.Net.WebException] -and -not $webException.Response) {
        return "Local backend not reachable at $origin. Start O-AGENT.cmd first."
    }
    return 'Local backend request failed; check the backend and sharing status.'
}

function Assert-OAgentBackendReady {
    try { $health = Invoke-RestMethod -Uri "$origin/health" -Method Get -TimeoutSec 3 }
    catch {
        throw "O-AGENT backend is OFFLINE at $origin. Double-click O-AGENT.cmd and confirm ONLINE, then retry REMOTE-CONTROL.cmd. This is a local Windows connection; Tailscale is not required here."
    }
    if ($health.status -ne 'ok' -or $health.service -ne 'oagent-control-plane') {
        throw "Port $port is not running the expected O-AGENT backend. Stop the conflicting service and restart O-AGENT.cmd."
    }
}


Write-Host ''
Write-Host 'O-AGENT — opt-in Windows remote pointer and keyboard' -ForegroundColor Cyan
Write-Host 'WARNING: This lets your paired OWNER phone click and type into your'
Write-Host 'currently focused Windows applications for up to 20 minutes.'
Write-Host 'Only enable on your own trusted computer, while sharing your screen.'
Write-Host 'Never type passwords, payment details or private tokens using remote input.'
Write-Host 'Elevated apps, Windows sign-in and secure desktop cannot be controlled.'
Write-Host 'Leave this window visibly open. Close it or press Ctrl+C to stop.'
Write-Host ''
if ($Trusted) {
    Write-Host 'One-tap control was explicitly enabled on this Windows account.' -ForegroundColor Green
    Write-Host 'Your owner phone must still press Control, while the chosen screen is shared.'
    Write-Host 'Close THIS VISIBLE window to revoke the local helper immediately.'
} else {
    $confirmation = Read-Host 'Type ENABLE to opt in (anything else cancels)'
    if ($confirmation -cne 'ENABLE') { Write-Host 'No remote control enabled.'; exit 0 }
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OAgentUserInput {
  [StructLayout(LayoutKind.Sequential)]
  private struct Point { public int X; public int Y; }
  [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
  public static uint ClipboardVersion() { return GetClipboardSequenceNumber(); }
  [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] private static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] private struct Input {
    public uint type; public InputUnion data;
  }
  [StructLayout(LayoutKind.Sequential)] private struct MouseInput {
    public int dx; public int dy; public uint mouseData;
    public uint flags; public uint time; public IntPtr extra;
  }
  [StructLayout(LayoutKind.Explicit)] private struct InputUnion {
    [FieldOffset(0)] public KeyInput keyboard;
    [FieldOffset(0)] public MouseInput mouse;
  }
  [StructLayout(LayoutKind.Sequential)] private struct KeyInput {
    public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra;
  }
  [DllImport("user32.dll", SetLastError=true)]
  private static extern uint SendInput(uint count, Input[] inputs, int size);
  public static int InputStructSize() { return Marshal.SizeOf(typeof(Input)); }
  public static void Move(int dx, int dy) {
    Point p; if (GetCursorPos(out p)) SetCursorPos(p.X + dx, p.Y + dy);
  }
  public static void Tap(int normX, int normY, string kind) {
    if (normX < 0 || normX > 10000 || normY < 0 || normY > 10000)
      throw new ArgumentOutOfRangeException("Normalized cursor coordinates");
    // A captured window/tab or secondary monitor may be positioned
    // anywhere. Never guess and click an unrelated part of the desktop.
    if (GetSystemMetrics(80) != 1)
      throw new InvalidOperationException("Tap-to-click supports a single display only. Use trackpad.");
    int width=GetSystemMetrics(0), height=GetSystemMetrics(1);
    if (width <= 0 || height <= 0)
      throw new InvalidOperationException("Could not read display dimensions.");
    int px=(int)Math.Round((width-1)*(normX/10000.0));
    int py=(int)Math.Round((height-1)*(normY/10000.0));
    if (!SetCursorPos(px,py))
      throw new InvalidOperationException("Windows rejected pointer positioning.");
    Click(kind);
  }
  public static void Click(string kind) {
    uint down = kind == "right" ? 8u : 2u;
    uint up = kind == "right" ? 16u : 4u;
    mouse_event(down, 0, 0, 0, UIntPtr.Zero);
    mouse_event(up, 0, 0, 0, UIntPtr.Zero);
    if (kind == "double") {
      System.Threading.Thread.Sleep(65);
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
    }
  }
  public static void Scroll(int steps) {
    mouse_event(0x0800u, 0, 0, unchecked((uint)(steps * 120)), UIntPtr.Zero);
  }
  public static void Key(string name) {
    byte key = 0;
    switch (name) {
      case "enter": key = 0x0D; break;
      case "escape": key = 0x1B; break;
      case "backspace": key = 0x08; break;
      case "tab": key = 0x09; break;
      case "left": key = 0x25; break;
      case "up": key = 0x26; break;
      case "right": key = 0x27; break;
      case "down": key = 0x28; break;
      default: return;
    }
    keybd_event(key, 0, 0, UIntPtr.Zero);
    keybd_event(key, 0, 2, UIntPtr.Zero);
  }
  public static void Shortcut(string name) {
    byte key=0;
    switch(name) {
      case "copy": key=0x43; break;
      case "paste": key=0x56; break;
      case "cut": key=0x58; break;
      case "undo": key=0x5A; break;
      case "redo": key=0x59; break;
      case "select_all": key=0x41; break;
      case "save": key=0x53; break;
      case "find": key=0x46; break;
      default: return;
    }
    keybd_event(0x11,0,0,UIntPtr.Zero);
    try {
      keybd_event(key,0,0,UIntPtr.Zero);
      keybd_event(key,0,2,UIntPtr.Zero);
    } finally {keybd_event(0x11,0,2,UIntPtr.Zero);}
  }
  public static void TypeText(string value) {
    foreach (char ch in value) {
      Input[] events = new Input[2];
      events[0].type = 1;
      events[0].data.keyboard.scan = (ushort)ch;
      events[0].data.keyboard.flags = 0x0004u;
      events[1].type = 1;
      events[1].data.keyboard.scan = (ushort)ch;
      events[1].data.keyboard.flags = 0x0004u | 0x0002u;
      if (SendInput(2, events, Marshal.SizeOf(typeof(Input))) != 2)
        throw new InvalidOperationException("Windows rejected keyboard input. Check the active desktop.");
    }
  }
}
'@ -ErrorAction Stop

function Send-OAgentInputRequest([string]$action, [hashtable]$data) {
    $data['workerId'] = $workerId
    try {
        return Invoke-RestMethod -Method Post -Uri "$origin/api/workers/remote-input/$action" -Headers $headers -ContentType 'application/json' -Body ($data | ConvertTo-Json -Compress -Depth 5) -TimeoutSec 6
    } catch {
        throw (Get-OAgentInputError $_)
    }
}

$armed = $false
$lastAck = $null
try {
    Assert-OAgentBackendReady
    # Trusted enrollment is explicit and stored only in the local Windows
    # config. No reusable pairing code is sent to the phone.
    $pair = Send-OAgentInputRequest 'prepare' @{ trusted = [bool]$Trusted }
    $armed = $true
    Write-Host ''
    if ($Trusted) {
        Write-Host 'Laptop READY. Press Control on your owner phone when needed.' -ForegroundColor Green
        Write-Host 'Each mobile control window lasts up to 20 minutes and can be stopped instantly.'
        Write-Host 'The selected screen must still be actively shared before any input is permitted.'
    } else {
        Write-Host "Pairing code: $($pair.pairingCode)" -ForegroundColor Yellow
        Write-Host 'On your phone: Remote > See my laptop > Full screen > Pair Windows control.'
        Write-Host 'Code expires after 2 minutes; once paired, remote control lasts 20 minutes.'
    }
    Write-Host 'Close this window or stop O-AGENT to revoke the local helper.'
    Write-Host ''
    while ($true) {
        try {
            $next = Send-OAgentInputRequest 'next' @{ lastAck = $lastAck }
            $lastAck = $null
        } catch {
            Write-Host "Remote input stopped: $($_.Exception.Message)" -ForegroundColor Yellow
            break
        }
        $a = $next.action
        if ($null -ne $a) {
            try {
                switch ([string]$a.type) {
                    'move' { [OAgentUserInput]::Move([int]$a.dx, [int]$a.dy) }
                    'click' { [OAgentUserInput]::Click([string]$a.button) }
                    'tap' { [OAgentUserInput]::Tap([int]$a.x, [int]$a.y, [string]$a.button) }
                    'scroll' { [OAgentUserInput]::Scroll([int]$a.steps) }
                    'key' { [OAgentUserInput]::Key([string]$a.key) }
                    'text' { [OAgentUserInput]::TypeText([string]$a.text) }
                    'paste_image' {
                        # User-selected, ephemeral image. The backend already
                        # validates the JPEG/PNG header and a strict size cap.
                        # Do not print or write these bytes to disk.
                        Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
                        Add-Type -AssemblyName System.Drawing -ErrorAction Stop
                        if ($a.binary -eq $true) {
                            if ([long]$a.size -lt 64 -or [long]$a.size -gt 25000000) { throw 'Invalid image transfer size.' }
                            $body = @{ workerId = $workerId; actionId = [int]$a.id } | ConvertTo-Json -Compress
                            $download = Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$origin/api/workers/remote-input/image" -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 10
                            $imageBytes = $download.RawContentStream.ToArray()
                            $download.RawContentStream.Dispose()
                            $download = $null
                            if ($imageBytes.Length -ne [long]$a.size) { throw 'Incomplete image transfer.' }
                        } else {
                            $imageBytes = [Convert]::FromBase64String([string]$a.base64)
                        }
                        if ($imageBytes.Length -lt 64 -or $imageBytes.Length -gt 25000000) { throw 'Invalid image transfer size.' }
                        $stream = New-Object System.IO.MemoryStream -ArgumentList (,$imageBytes)
                        $image = $null
                        $clipboardVersion = $null
                        try {
                            $image = [System.Drawing.Image]::FromStream($stream, $false, $true)
                            if ($image.Width -gt 8192 -or $image.Height -gt 8192 -or ([long]$image.Width * $image.Height) -gt 25000000) { throw 'Decoded image exceeds safe dimensions.' }
                            # Clipboard can be temporarily locked by another Windows app.
                            for ($attempt = 0; $attempt -lt 3; $attempt++) {
                                try { [System.Windows.Forms.Clipboard]::SetImage($image); break }
                                catch {
                                    if ($attempt -eq 2) { throw }
                                    Start-Sleep -Milliseconds 120
                                }
                            }
                            $clipboardVersion = [OAgentUserInput]::ClipboardVersion()
                            [OAgentUserInput]::Shortcut('paste')
                            # Let the target application process its paste.
                            Start-Sleep -Milliseconds 2500
                        } finally {
                            # Only clear if the clipboard still contains our
                            # content. Do not wipe something copied meanwhile.
                            if ($null -ne $clipboardVersion) {
                                try {
                                    if ([OAgentUserInput]::ClipboardVersion() -eq $clipboardVersion) {
                                        [System.Windows.Forms.Clipboard]::Clear()
                                    }
                                } catch { }
                            }
                            if ($image) { $image.Dispose() }
                            $stream.Dispose()
                            [Array]::Clear($imageBytes, 0, $imageBytes.Length)
                            $imageBytes = $null
                        }
                    }
                    'shortcut' { [OAgentUserInput]::Shortcut([string]$a.name) }
                }
                # Report only action ID/type success, never key content.
                $lastAck = @{ id = [int]$a.id; ok = $true }
            } catch {
                $lastAck = @{ id = [int]$a.id; ok = $false }
                Write-Host 'Windows did not accept an input action; check focus and permissions.' -ForegroundColor Yellow
            }
        }
        Start-Sleep -Milliseconds 70
    }
} catch {
    Write-Host "Could not enable remote input: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "Required: O-AGENT backend ONLINE at $origin; selected screen sharing active; same enrolled worker token." -ForegroundColor Yellow
    Write-Host 'Screen preview must say Receiving images before you start this helper.' -ForegroundColor Yellow
    exit 1
} finally {
    if ($armed) {
        try { $null = Send-OAgentInputRequest 'stop' @{} } catch {}
    }
}
