$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$options = ConvertFrom-Json -InputObject ([Console]::In.ReadLine())
$references = 'System.Drawing', 'System.Windows.Forms'
if ($PSVersionTable.PSEdition -eq 'Core') {
    # .NET 各版本把同一批类型拆在不同程序集里, 只引用当前版本实际带有的.
    $references = 'System.Collections', 'System.ComponentModel.Primitives', 'System.Console', 'System.Diagnostics.Process',
        'System.Drawing.Common', 'System.Drawing.Primitives', 'System.Private.Windows.Core', 'System.Private.Windows.GdiPlus',
        'System.Runtime.InteropServices', 'System.Text.Encoding.Extensions', 'System.Threading.Thread', 'System.Windows.Forms',
        'System.Windows.Forms.Primitives', 'Microsoft.Win32.Primitives' |
        Where-Object { Test-Path -LiteralPath (Join-Path $PSHOME "$_.dll") }
}
Add-Type -TypeDefinition ([IO.File]::ReadAllText($options.source)) -ReferencedAssemblies $references
[AliceTestWindow]::Run($options.log, $options.title, $options.x, $options.y, $options.animated, $options.speed, $options.dpiAware)
