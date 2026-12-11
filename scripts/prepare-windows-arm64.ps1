$ErrorActionPreference = 'Stop'
# GGML can produce a portable ARM build with Clang. Its cl.exe mode probes the build CPU.
$clang = (Get-Command clang-cl.exe -ErrorAction Stop).Source.Replace('\', '/')
$settings = @{
    CMAKE_GENERATOR = 'Ninja'
    CMAKE_C_COMPILER = $clang
    CMAKE_CXX_COMPILER = $clang
    CMAKE_C_COMPILER_TARGET = 'aarch64-pc-windows-msvc'
    CMAKE_CXX_COMPILER_TARGET = 'aarch64-pc-windows-msvc'
}
foreach ($setting in $settings.GetEnumerator()) {
    [Environment]::SetEnvironmentVariable($setting.Key, $setting.Value, 'Process')
    if ($env:GITHUB_ENV) { "$($setting.Key)=$($setting.Value)" | Out-File -Encoding utf8 -Append $env:GITHUB_ENV }
}
