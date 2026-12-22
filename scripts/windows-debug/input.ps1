# Clicks and keys for driving a GUI app in a Windows debug session, since
# nothing like nsh test --attach reaches the portable client:
#
#   . "$env:DBG_TOOLS/input.ps1"
#   Focus-Window outpost          # bring a process's main window forward
#   Send-Click 548 49             # left click at screen coordinates
#   Send-Keys '^+p'               # SendKeys syntax: ^ Ctrl, + Shift, % Alt, {ESC}
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class DebugInput {
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
}
"@

function Focus-Window([string] $Process = 'outpost') {
    $p = Get-Process $Process -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    [DebugInput]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
    [DebugInput]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
    Start-Sleep -Milliseconds 300
}

function Send-Click([int] $X, [int] $Y, [switch] $Right) {
    [DebugInput]::SetCursorPos($X, $Y) | Out-Null
    Start-Sleep -Milliseconds 80
    $down, $up = if ($Right) { 0x0008, 0x0010 } else { 0x0002, 0x0004 }
    [DebugInput]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [DebugInput]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 250
}

function Send-Drag([int] $X1, [int] $Y1, [int] $X2, [int] $Y2, [int] $Steps = 12) {
    [DebugInput]::SetCursorPos($X1, $Y1) | Out-Null
    [DebugInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    for ($i = 1; $i -le $Steps; $i++) {
        [DebugInput]::SetCursorPos($X1 + ($X2 - $X1) * $i / $Steps, $Y1 + ($Y2 - $Y1) * $i / $Steps) | Out-Null
        Start-Sleep -Milliseconds 30
    }
    Start-Sleep -Milliseconds 200
}

function Send-Release {
    [DebugInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 250
}

function Send-Keys([string] $Keys) {
    [System.Windows.Forms.SendKeys]::SendWait($Keys)
    Start-Sleep -Milliseconds 250
}
