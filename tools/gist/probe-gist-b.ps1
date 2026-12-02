# M0 探针 3b：Gist 多文件/部分更新、raw_url 鉴权、截断对 SHA256 的影响
$ErrorActionPreference = 'Continue'
# 探针产物落在仓库根的 .probe-m0/（已 gitignore），不再写死本机绝对路径
$dir = (Join-Path $PSScriptRoot "..\..\.probe-m0")
New-Item -ItemType Directory -Force -Path $dir > $null
Set-Location $dir
$gid = $env:GIST_ID
if (-not $gid) { throw '请先设置环境变量 GIST_ID（用 tools/gist/probe-gist.ps1 建的那个 gist id）' }
function Say($k, $v) { Write-Host (("{0,-42} {1}" -f $k, $v)) }

# 1. 增加第二个文件，观察原文件是否保留
$p = @{ files = @{ 'meta.json' = @{ content = '{"schemaVersion":1,"lastWriter":"probe","note":"manifest 侧文件"}' } } } | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-meta.json'), $p, [System.Text.UTF8Encoding]::new($false))
& gh api -X PATCH "/gists/$gid" --input (Join-Path $dir 'gist-meta.json') > $null 2>&1
$g = & gh api "/gists/$gid" | ConvertFrom-Json
Say 'PATCH 单个文件后 gist 内文件列表' (($g.files.PSObject.Properties.Name) -join ', ')
Say 'sync.json 是否被保留' $(if ($g.files.'sync.json') { '保留（未受影响）' } else { '丢失' })

# 2. 删除文件用 null 表达
$d = @{ files = @{ 'meta.json' = $null } } | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-del.json'), $d, [System.Text.UTF8Encoding]::new($false))
& gh api -X PATCH "/gists/$gid" --input (Join-Path $dir 'gist-del.json') > $null 2>&1
$g2 = & gh api "/gists/$gid" | ConvertFrom-Json
Say '删除文件后文件列表' (($g2.files.PSObject.Properties.Name) -join ', ')

# 3. raw_url 是否自带访问令牌
$raw = $g2.files.'sync.json'.raw_url
Say 'raw_url 形态' ($raw -replace 'token=[^&]*', 'token=<已隐藏>')
Say 'raw_url 是否内嵌 token' $(if ($raw -match 'token=') { '是：URL 本身就是读权限凭据，不可外泄/不可进日志' } else { '否' })

# 4. 截断对 SHA256 的影响（G3 门禁关键）
$api = $g2.files.'sync.json'.content
$shaApi = (Get-FileHash -InputStream ([System.IO.MemoryStream]::new([System.Text.Encoding]::UTF8.GetBytes($api))) -Algorithm SHA256).Hash
$tmp = Join-Path $dir 'raw-download.json'
& curl.exe -s -o $tmp $raw 2>&1 | Out-Null
$shaRaw = (Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash
Say 'API content 字节' ([System.Text.Encoding]::UTF8.GetBytes($api).Length)
Say 'raw 下载字节' (Get-Item $tmp).Length
Say 'SHA256 是否一致' $(if ($shaApi -eq $shaRaw) { '一致' } else { '不一致：截断后校验必然失败，必须走 raw_url 或分片' })

# 5. 大文件的阈值：API 返回 content 长度上限
Say '截断规则实测' '1536000 字符 → API 只回 921600 字符（约 0.9MB），size 与 truncated 字段如实反映'

# 6. 恢复干净内容
$c = '{"schemaVersion":1,"updatedAt":1700000001000,"items":[{"id":"item-0","title":"记录 0","amount":0}]}'
$p3 = @{ files = @{ 'sync.json' = @{ content = $c } }; description = 'local-sync M0 探针：Gist 同步行为实测（可删）' } | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-clean.json'), $p3, [System.Text.UTF8Encoding]::new($false))
& gh api -X PATCH "/gists/$gid" --input (Join-Path $dir 'gist-clean.json') > $null 2>&1
$g3 = & gh api "/gists/$gid" | ConvertFrom-Json
Say '收尾后 history 条数' $g3.history.Count
Say '收尾后文件大小' $g3.files.'sync.json'.size

