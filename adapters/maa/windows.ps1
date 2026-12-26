$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

# 直接声明系统函数. 用 Add-Type 编译 C# 会让每次列窗口多等约一秒.
$assembly = [Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly([Reflection.AssemblyName]::new('AliceWindows'), 'Run')
$type = $assembly.DefineDynamicModule('AliceWindows').DefineType('Native', 'Public, Class')
foreach ($item in @(
    @('user32.dll', 'SetThreadDpiAwarenessContext', [IntPtr], @([IntPtr])),
    @('user32.dll', 'GetTopWindow', [IntPtr], @([IntPtr])),
    @('user32.dll', 'GetWindow', [IntPtr], @([IntPtr], [uint32])),
    @('user32.dll', 'IsWindowVisible', [bool], @([IntPtr])),
    @('user32.dll', 'IsIconic', [bool], @([IntPtr])),
    @('user32.dll', 'GetWindowText', [int], @([IntPtr], [Text.StringBuilder], [int])),
    @('user32.dll', 'GetWindowThreadProcessId', [uint32], @([IntPtr], [uint32[]])),
    @('user32.dll', 'GetClientRect', [bool], @([IntPtr], [int[]])),
    @('dwmapi.dll', 'DwmGetWindowAttribute', [int], @([IntPtr], [int], [int[]], [int]))
)) {
    $method = $type.DefinePInvokeMethod($item[1], $item[0], 'Public, Static, PinvokeImpl', 'Standard', $item[2],
        [Type[]]$item[3], 'Winapi', 'Unicode')
    $method.SetImplementationFlags('PreserveSig')
}
$native = $type.CreateType()

$null = $native::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
$items = [Collections.Generic.List[object]]::new()
$window = $native::GetTopWindow([IntPtr]::Zero)
# 遍历途中窗口次序可能变化, 限制次数以免绕圈.
for ($count = 0; $window -ne [IntPtr]::Zero -and $count -lt 4000; $count++) {
    $title = [Text.StringBuilder]::new(1024)
    if ($native::IsWindowVisible($window) -and !$native::IsIconic($window) -and $native::GetWindowText($window, $title, 1024)) {
        $owner = [uint32[]]::new(1)
        $rect = [int[]]::new(4)
        $cloaked = [int[]]::new(1)
        $null = $native::GetWindowThreadProcessId($window, $owner)
        $null = $native::GetClientRect($window, $rect)
        # 14 是 DWMWA_CLOAKED. 挂起的商店应用仍算可见, 但系统并不显示它们.
        $null = $native::DwmGetWindowAttribute($window, 14, $cloaked, 4)
        if (!$cloaked[0] -and $rect[2] -gt 0 -and $rect[3] -gt 0) {
            $items.Add([ordered]@{
                handle = "$($window.ToInt64())"; pid = $owner[0]; title = $title.ToString(); width = $rect[2]; height = $rect[3]
            })
        }
    }
    $window = $native::GetWindow($window, 2)
}
[Console]::WriteLine((ConvertTo-Json -InputObject $items.ToArray() -Compress))
