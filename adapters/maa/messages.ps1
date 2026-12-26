$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# 声明系统函数的办法和 windows.ps1 相同.
$assembly = [Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly([Reflection.AssemblyName]::new('AliceMessages'), 'Run')
$type = $assembly.DefineDynamicModule('AliceMessages').DefineType('Native', 'Public, Class')
foreach ($item in @(
    @('GetWindowDpiAwarenessContext', [IntPtr], @([IntPtr])),
    @('SetThreadDpiAwarenessContext', [IntPtr], @([IntPtr])),
    @('MapVirtualKey', [uint32], @([uint32], [uint32])),
    @('ClientToScreen', [bool], @([IntPtr], [int[]])),
    @('PostMessage', [bool], @([IntPtr], [uint32], [IntPtr], [IntPtr]))
)) {
    $method = $type.DefinePInvokeMethod($item[0], 'user32.dll', 'Public, Static, PinvokeImpl', 'Standard', $item[1],
        [Type[]]$item[2], 'Winapi', 'Unicode')
    $method.SetImplementationFlags('PreserveSig')
}
$native = $type.CreateType()

$window = [IntPtr]::new([long][Console]::In.ReadLine())
# 按目标窗口自己的缩放发, 否则系统会改写鼠标消息里的坐标.
$null = $native::SetThreadDpiAwarenessContext($native::GetWindowDpiAwarenessContext($window))
# 第一行是全部按键的扫描码, 之后每行消息回答一行, 1 表示放进了窗口的队列.
[Console]::Out.WriteLine((0..255 | ForEach-Object { $native::MapVirtualKey($_, 0) }) -join ' ')
while ($null -ne ($line = [Console]::In.ReadLine())) {
    $part = [long[]]$line.Split(' ')
    # 滚轮的位置以屏幕为准, 其他消息以窗口为准.
    if ($part[0] -eq 0x20A) {
        $place = [int[]]@($part[2], $part[3])
        $null = $native::ClientToScreen($window, $place)
        $part[2] = [long]($place[1] -band 0xFFFF) * 0x10000 + ($place[0] -band 0xFFFF)
    }
    [Console]::Out.WriteLine([int]$native::PostMessage($window, $part[0], [IntPtr]::new($part[1]), [IntPtr]::new($part[2])))
}
