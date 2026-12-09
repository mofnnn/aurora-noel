<#
.SYNOPSIS
  把当前构建 + 服务端 + 部署文件打成包，推到服务器并安装。

.EXAMPLE
  .\deploy.ps1 -Server 1.2.3.4 -Domain noel.example.com

.EXAMPLE
  # 已有 SSH 别名（~/.ssh/config 里写了 Host noel），用别名更省事
  .\deploy.ps1 -Server noel -Domain noel.example.com -Key $env:USERPROFILE\.ssh\id_ed25519

.NOTES
  前提：本机有 OpenSSH（Windows 10+ 自带）、服务器是 Ubuntu/Debian 且已装 node>=20 + caddy。
  首次跑会问 sudo 密码；装了免密 sudo 就能全自动。
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [Parameter(Mandatory = $true)][string]$Domain,
  [string]$User = 'root',
  [int]$Port = 22,
  [string]$Key = '',
  [string]$Site = 'E:\DSH\aurora-deploy\netlify-drop-upstream',
  [string]$ApiDir = 'E:\DSH\aurora-deploy\server',
  [string]$DeployDir = 'E:\DSH\aurora-deploy\deploy',
  [switch]$SkipSite
)

$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$stage = "E:\DSH\.tmp\bundle-$stamp"
$tar = "E:\DSH\.tmp\aurora-$stamp.tar.gz"

Write-Host "==> 组装 $stage" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path "$stage\server", "$stage\deploy" | Out-Null
Copy-Item "$ApiDir\server.mjs", "$ApiDir\package.json", "$ApiDir\.env.example" "$stage\server\"
Copy-Item "$DeployDir\*" "$stage\deploy\" -Recurse
if (-not $SkipSite) {
  if (-not (Test-Path "$Site\index.html")) { throw "找不到 $Site\index.html" }
  New-Item -ItemType Directory -Force -Path "$stage\site" | Out-Null
  Copy-Item "$Site\*" "$stage\site\" -Recurse
}

Write-Host "==> 打 tar.gz" -ForegroundColor Cyan
Push-Location $stage
tar -czf $tar .
Pop-Location

$size = [math]::Round((Get-Item $tar).Length / 1MB, 1)
Write-Host "    $tar ($size MB)"

$sshArgs = @('-p', $Port, '-o', 'StrictHostKeyChecking=accept-new')
if ($Key) { $sshArgs += @('-i', $Key) }
$target = "$User@$Server"

Write-Host "==> 上传" -ForegroundColor Cyan
& scp @sshArgs $tar "${target}:/tmp/aurora.tar.gz"
if ($LASTEXITCODE -ne 0) { throw "scp 失败" }

Write-Host "==> 服务器上安装" -ForegroundColor Cyan
$remote = @"
set -e
rm -rf /tmp/aurora-stage && mkdir -p /tmp/aurora-stage
tar -xzf /tmp/aurora.tar.gz -C /tmp/aurora-stage
chmod +x /tmp/aurora-stage/deploy/install.sh
sudo /tmp/aurora-stage/deploy/install.sh $Domain
"@
& ssh @sshArgs -t $target $remote
if ($LASTEXITCODE -ne 0) { throw "远程安装失败" }

Write-Host ""
Write-Host "==> 部署完成：https://$Domain" -ForegroundColor Green
Write-Host "    健康检查： curl -s https://$Domain/api/health"
Write-Host "    看日志：   ssh $target 'journalctl -u aurora-api -f'"
Write-Host "    回滚：     重跑一次 deploy.ps1（静态站覆盖，分享数据不动）"
