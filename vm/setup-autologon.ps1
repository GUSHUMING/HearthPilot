# One-time guest setup: enable Windows auto-logon for the interactive account.
# The password goes to the Winlogon LSA secret "DefaultPassword" when the API is
# available, and falls back to the registry value only if LSA is refused.
# ASCII-only on purpose: Windows PowerShell 5.1 reads UTF-8 without a BOM as ANSI,
# and Chinese text then breaks the parser.
[CmdletBinding()]
param(
    [string]$ExchangePath = $PSScriptRoot,
    [switch]$Status,
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$user = $env:USERNAME
$computer = $env:COMPUTERNAME
$winlogon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
$passwordless = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\PasswordLess\Device'

# cmd 把带尾部反斜杠的路径塞进双引号时，反斜杠会转义收尾引号（命令行解析规则），
# 路径里就会多出一个引号。这里统一去掉首尾空白、引号和尾部分隔符。
$ExchangePath = $ExchangePath.Trim()
$ExchangePath = $ExchangePath.Trim('"')
if ($ExchangePath.Length -gt 3) { $ExchangePath = $ExchangePath.TrimEnd('\') }
$resultPath = if ($ExchangePath) { Join-Path $ExchangePath 'autologon-result.json' } else { $null }

$state = [ordered]@{
    ok                = $false
    at                = (Get-Date).ToString('o')
    computer          = $computer
    user              = $user
    accountType       = $null
    principalSource   = $null
    validatedAs       = $null
    passwordLessOff   = $false
    lsaStored         = $false
    credentialStorage = $null
    registryWritten   = $false
    autoAdminLogon    = $null
    defaultUserName   = $null
    defaultDomainName = $null
    error             = $null
    hint              = $null
}

function Save-Result {
    if (-not $resultPath) { return }
    try {
        [IO.File]::WriteAllText($resultPath, ($state | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
    } catch {
        Write-Host "(cannot write $resultPath : $($_.Exception.Message))" -ForegroundColor DarkYellow
    }
}

function Stop-Setup([string]$message, [string]$hint = $null) {
    $state.error = $message
    $state.hint = $hint
    Save-Result
    Write-Host $message -ForegroundColor Red
    if ($hint) { Write-Host $hint -ForegroundColor Yellow }
}

Write-Host 'Hearthstone VM: configure Windows auto-logon' -ForegroundColor Cyan
Write-Host "Account: $computer\$user" -ForegroundColor Gray

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Stop-Setup 'Administrator rights are required. Right-click setup-autologon.cmd and choose "Run as administrator".'
    return
}

$localAccount = $null
try { $localAccount = Get-LocalUser -Name $user -ErrorAction Stop } catch { }
$source = if ($localAccount) { [string]$localAccount.PrincipalSource } else { '' }
$isMicrosoft = $source -eq 'MicrosoftAccount'
$state.accountType = if ($isMicrosoft) { 'MicrosoftAccount' } elseif ($localAccount) { 'Local' } else { 'Unknown' }
$state.principalSource = $source

if ($Status) {
    $state.autoAdminLogon = (Get-ItemProperty -Path $winlogon -Name AutoAdminLogon -ErrorAction SilentlyContinue).AutoAdminLogon
    $state.defaultUserName = (Get-ItemProperty -Path $winlogon -Name DefaultUserName -ErrorAction SilentlyContinue).DefaultUserName
    $state.defaultDomainName = (Get-ItemProperty -Path $winlogon -Name DefaultDomainName -ErrorAction SilentlyContinue).DefaultDomainName
    $state.passwordLessOff = 0 -eq (Get-ItemProperty -Path $passwordless -Name DevicePasswordLessBuildVersion -ErrorAction SilentlyContinue).DevicePasswordLessBuildVersion
    $state.ok = $true
    Save-Result
    Write-Host ("AutoAdminLogon={0}  DefaultUserName={1}  DefaultDomainName={2}  PasswordLessOff={3}" -f $state.autoAdminLogon, $state.defaultUserName, $state.defaultDomainName, $state.passwordLessOff) -ForegroundColor Gray
    return
}

if ($Remove) {
    Remove-ItemProperty -Path $winlogon -Name AutoAdminLogon -ErrorAction SilentlyContinue
    Remove-ItemProperty -Path $winlogon -Name DefaultUserName -ErrorAction SilentlyContinue
    Remove-ItemProperty -Path $winlogon -Name DefaultDomainName -ErrorAction SilentlyContinue
    Remove-ItemProperty -Path $winlogon -Name DefaultPassword -ErrorAction SilentlyContinue
    $state.registryWritten = $true
    $state.ok = $true
    Save-Result
    Write-Host 'Auto-logon removed. The LSA secret may remain but nothing reads it.' -ForegroundColor Green
    return
}

if ($isMicrosoft) {
    Write-Host ''
    Write-Host 'Note: this is a Microsoft account. Auto-logon stores the account password' -ForegroundColor Yellow
    Write-Host 'on this VM (LSA secret, or registry plaintext if LSA is refused); local' -ForegroundColor Yellow
    Write-Host 'administrators can extract it. Use this only on a dedicated game VM and' -ForegroundColor Yellow
    Write-Host 'enable two-step verification on the account.' -ForegroundColor Yellow
}

Write-Host ''
$secure = Read-Host -AsSecureString "Windows password for $user (input is hidden)"
$bstr = [IntPtr]::Zero
$password = $null
try {
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $password = [Runtime.InteropServices.Marshal]::PtrToStringUni($bstr)
} finally {
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
if ([string]::IsNullOrEmpty($password)) {
    Stop-Setup 'The password is empty. Auto-logon needs a non-empty password.'
    return
}

$nativeCode = @'
using System;
using System.Runtime.InteropServices;

public static class AutologonNative
{
    [StructLayout(LayoutKind.Sequential)]
    public struct LSA_UNICODE_STRING { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }

    [StructLayout(LayoutKind.Sequential)]
    public struct LSA_OBJECT_ATTRIBUTES
    {
        public uint Length;
        public IntPtr RootDirectory;
        public IntPtr ObjectName;
        public uint Attributes;
        public IntPtr SecurityDescriptor;
        public IntPtr SecurityQualityOfService;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct LUID { public uint LowPart; public int HighPart; }

    [StructLayout(LayoutKind.Sequential)]
    public struct LUID_AND_ATTRIBUTES { public LUID Luid; public uint Attributes; }

    [StructLayout(LayoutKind.Sequential)]
    public struct TOKEN_PRIVILEGES { public uint PrivilegeCount; public LUID_AND_ATTRIBUTES Privilege; }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool LogonUser(string user, string domain, string password, int logonType, int logonProvider, out IntPtr token);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr handle);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool LookupPrivilegeValue(string system, string name, out LUID luid);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TOKEN_PRIVILEGES state, uint length, IntPtr previous, IntPtr returnLength);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("advapi32.dll")]
    private static extern uint LsaOpenPolicy(IntPtr system, ref LSA_OBJECT_ATTRIBUTES attributes, uint access, out IntPtr policy);

    [DllImport("advapi32.dll")]
    private static extern uint LsaStorePrivateData(IntPtr policy, ref LSA_UNICODE_STRING key, ref LSA_UNICODE_STRING data);

    [DllImport("advapi32.dll")]
    private static extern uint LsaClose(IntPtr policy);

    [DllImport("advapi32.dll")]
    private static extern uint LsaNtStatusToWinError(uint status);

    private static void EnableTcb()
    {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), 0x28, out token)) return;
        LUID luid;
        if (LookupPrivilegeValue(null, "SeTcbPrivilege", out luid))
        {
            TOKEN_PRIVILEGES tp = new TOKEN_PRIVILEGES();
            tp.PrivilegeCount = 1;
            tp.Privilege.Luid = luid;
            tp.Privilege.Attributes = 0x2;
            AdjustTokenPrivileges(token, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);
        }
        CloseHandle(token);
    }

    public static int StoreSecret(string name, string value)
    {
        EnableTcb();
        LSA_OBJECT_ATTRIBUTES oa = new LSA_OBJECT_ATTRIBUTES();
        oa.Length = (uint)Marshal.SizeOf(typeof(LSA_OBJECT_ATTRIBUTES));
        IntPtr policy;
        uint status = LsaOpenPolicy(IntPtr.Zero, ref oa, 0x21, out policy);
        if (status != 0) return (int)LsaNtStatusToWinError(status);
        IntPtr nameBuffer = IntPtr.Zero;
        IntPtr valueBuffer = IntPtr.Zero;
        try
        {
            nameBuffer = Marshal.StringToHGlobalUni(name);
            LSA_UNICODE_STRING key = new LSA_UNICODE_STRING();
            key.Buffer = nameBuffer;
            key.Length = (ushort)(name.Length * 2);
            key.MaximumLength = (ushort)(key.Length + 2);

            valueBuffer = Marshal.StringToHGlobalUni(value);
            LSA_UNICODE_STRING data = new LSA_UNICODE_STRING();
            data.Buffer = valueBuffer;
            data.Length = (ushort)(value.Length * 2);
            data.MaximumLength = (ushort)(data.Length + 2);

            status = LsaStorePrivateData(policy, ref key, ref data);
        }
        finally
        {
            if (nameBuffer != IntPtr.Zero) Marshal.FreeHGlobal(nameBuffer);
            if (valueBuffer != IntPtr.Zero) Marshal.FreeHGlobal(valueBuffer);
            LsaClose(policy);
        }
        return (int)LsaNtStatusToWinError(status);
    }
}
'@

if (-not ('AutologonNative' -as [type])) { Add-Type -TypeDefinition $nativeCode -Language CSharp }

function Test-Password([string]$domain, [string]$name) {
    $token = [IntPtr]::Zero
    $ok = [AutologonNative]::LogonUser($name, $domain, $password, 2, 0, [ref]$token)
    $errorCode = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    if ($token -ne [IntPtr]::Zero) { [void][AutologonNative]::CloseHandle($token) }
    return [pscustomobject]@{ Ok = $ok; Error = $errorCode }
}

$candidates = @()
$candidates += ,@($computer, $user)
if ($isMicrosoft) {
    $email = $null
    $identityKey = 'HKCU:\Software\Microsoft\IdentityCRL\UserExtendedProperties'
    if (Test-Path -LiteralPath $identityKey) {
        $email = Get-ChildItem -LiteralPath $identityKey -ErrorAction SilentlyContinue |
            Where-Object { $_.PSChildName -match '@' } | Select-Object -First 1 -ExpandProperty PSChildName
    }
    if (-not $email) {
        $upn = (& whoami.exe /upn 2>$null) -join ''
        if ($upn -match '@') { $email = $upn.Trim() }
    }
    if ($email) { $candidates += ,@('MicrosoftAccount', $email) }
}

$validated = $null
$lastError = 0
foreach ($candidate in $candidates) {
    $domain = $candidate[0]
    $name = $candidate[1]
    Write-Host "Checking password as $domain\$name ..." -ForegroundColor DarkGray
    $check = Test-Password $domain $name
    if ($check.Ok) { $validated = $candidate; break }
    $lastError = $check.Error
}

if (-not $validated) {
    $reason = switch ($lastError) {
        1326 { 'wrong password' }
        1907 { 'password must be changed before signing in' }
        1330 { 'password has expired' }
        1327 { 'account restriction (blank password or policy)' }
        default { "Win32 error $lastError" }
    }
    Stop-Setup "Password check failed: $reason." 'If the password is correct but this is a Microsoft account, turn off passwordless sign-in (Settings > Accounts > Sign-in options), then rerun.'
    return
}

$domain = $validated[0]
$name = $validated[1]

$rc = [AutologonNative]::StoreSecret('DefaultPassword', $password)
if ($rc -eq 0) {
    $state.lsaStored = $true
    $state.credentialStorage = 'lsa'
} else {
    $state.credentialStorage = 'registry-plaintext'
    Write-Host "LSA refused the secret (Win32 $rc); falling back to registry DefaultPassword." -ForegroundColor Yellow
    Write-Host 'The plaintext password is readable by local administrators on this VM.' -ForegroundColor Yellow
}

New-Item -Path $passwordless -Force | Out-Null
New-ItemProperty -Path $passwordless -Name DevicePasswordLessBuildVersion -Value 0 -PropertyType DWord -Force | Out-Null
$state.passwordLessOff = $true

New-ItemProperty -Path $winlogon -Name AutoAdminLogon -Value '1' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $winlogon -Name DefaultUserName -Value $name -PropertyType String -Force | Out-Null
New-ItemProperty -Path $winlogon -Name DefaultDomainName -Value $domain -PropertyType String -Force | Out-Null
if ($state.lsaStored) {
    Remove-ItemProperty -Path $winlogon -Name DefaultPassword -ErrorAction SilentlyContinue
} else {
    New-ItemProperty -Path $winlogon -Name DefaultPassword -Value $password -PropertyType String -Force | Out-Null
}
Remove-ItemProperty -Path $winlogon -Name AutoLogonCount -ErrorAction SilentlyContinue
$state.registryWritten = $true
$state.autoAdminLogon = '1'
$state.defaultUserName = $name
$state.defaultDomainName = $domain
$state.validatedAs = "$domain\$name"
$state.ok = $true
Save-Result

Write-Host ''
Write-Host "Auto-logon configured for $domain\$name (credential: $($state.credentialStorage))" -ForegroundColor Green
Write-Host 'Next: shut Windows down normally, then power on; do not touch the keyboard.' -ForegroundColor Green
Write-Host 'Undo: run setup-autologon.ps1 -Remove as administrator.' -ForegroundColor Gray
