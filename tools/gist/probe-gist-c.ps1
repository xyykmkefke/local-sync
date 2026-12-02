# M0 探针 3c：截断阈值与 SHA256 后果（G3 门禁关键证据）
$ErrorActionPreference = 'Continue'
# 探针产物落在仓库根的 .probe-m0/（已 gitignore），不再写死本机绝对路径
$dir = (Join-Path $PSScriptRoot "..\..\.probe-m0")
New-Item -ItemType Directory -Force -Path $dir > $null
Set-Location $dir
$gid = $env:GIST_ID
if (-not $gid) { throw '请先设置环境变量 GIST_ID（用 tools/gist/probe-gist.ps1 建的那个 gist id）' }
function Say($k, $v) { Write-Host (("{0,-42} {1}" -f $k, $v)) }

foreach ($bytes in @(1048576, 1100000, 1600000)) {
  $pad = 'x' * $bytes
  $c = '{"schemaVersion":1,"pad":"' + $pad + '"}'
  $p = @{ files = @{ 'sync.json' = @{ content = $c } } } | ConvertTo-Json -Depth 10
  [System.IO.File]::WriteAllText((Join-Path $dir 'gist-size.json'), $p, [System.Text.UTF8Encoding]::new($false))
  $r = & gh api -X PATCH "/gists/$gid" --input (Join-Path $dir 'gist-size.json') 2>&1 | Out-String
  $g = & gh api "/gists/$gid" | ConvertFrom-Json
  $api = $g.files.'sync.json'.content
  $apiBytes = [System.Text.Encoding]::UTF8.GetBytes($api).Length
  $rawPath = Join-Path $dir "raw-$bytes.json"
  & curl.exe -s -o $rawPath $g.files.'sync.json'.raw_url 2>&1 | Out-Null
  $rawBytes = (Get-Item $rawPath).Length
  $shaApi = (Get-FileHash -InputStream ([System.IO.MemoryStream]::new([System.Text.Encoding]::UTF8.GetBytes($api))) -Algorithm SHA256).Hash.Substring(0, 12)
  $shaRaw = (Get-FileHash -LiteralPath $rawPath -Algorithm SHA256).Hash.Substring(0, 12)
  Say "写入 $bytes 字节：PATCH 成功" $(if ($LASTEXITCODE -eq 0 -or $r -match 'files') { '是' } else { '否' })
  Say "  size / truncated / API 回传字节" ("{0} / {1} / {2}" -f $g.files.'sync.json'.size, $g.files.'sync.json'.truncated, $apiBytes)
  Say "  raw_url 下载字节" $rawBytes
  Say "  SHA256 API vs raw" ("{0} vs {1} → {2}" -f $shaApi, $shaRaw, $(if ($shaApi -eq $shaRaw) { '一致' } else { '不一致（截断）' }))
}

# 恢复干净
$c2 = '{"schemaVersion":1,"updatedAt":1700000001000,"items":[{"id":"item-0","title":"记录 0","amount":0}]}'
$p2 = @{ files = @{ 'sync.json' = @{ content = $c2 } } } | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-clean2.json'), $p2, [System.Text.UTF8Encoding]::new($false))
& gh api -X PATCH "/gists/$gid" --input (Join-Path $dir 'gist-clean2.json') > $null 2>&1
$g4 = & gh api "/gists/$gid" | ConvertFrom-Json
Say '恢复后 size / truncated' ("{0} / {1}" -f $g4.files.'sync.json'.size, $g4.files.'sync.json'.truncated)
Say '最终 history 条数（每次 PATCH 一条）' $g4.history.Count

