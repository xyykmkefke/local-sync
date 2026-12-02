# M0 探针 3：GitHub Gist 作为同步后端的行为实测
$ErrorActionPreference = 'Continue'
# 探针产物落在仓库根的 .probe-m0/（已 gitignore），不再写死本机绝对路径
$dir = (Join-Path $PSScriptRoot "..\..\.probe-m0")
New-Item -ItemType Directory -Force -Path $dir > $null
Set-Location $dir
$rows = @()
function Say($k, $v) { $script:rows += [pscustomobject]@{ k = $k; v = "$v" }; Write-Host (("{0,-42} {1}" -f $k, $v)) }

function Invoke-Gh {
  param([string[]]$GhArgs, [string]$Body)
  $a = @('api') + $GhArgs
  if ($Body) { $a += @('--input', $Body) }
  $raw = & gh @a 2>&1 | Out-String
  return @{ raw = $raw; code = $LASTEXITCODE }
}

$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Say '探测时间' $stamp

# ---------- 1. 建一个 secret gist（100 条记录） ----------
$items = (0..99 | ForEach-Object { [ordered]@{ id = "item-$_"; title = "记录 $_"; amount = $_ } })
$content = [ordered]@{ schemaVersion = 1; updatedAt = 1700000000000; items = $items } | ConvertTo-Json -Depth 6 -Compress
$payload = [ordered]@{
  description = "local-sync M0 探针：Gist 同步行为实测（可删）"
  public      = $false
  files       = [ordered]@{ "sync.json" = [ordered]@{ content = $content } }
} | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-create.json'), $payload, [System.Text.UTF8Encoding]::new($false))

$r = Invoke-Gh -GhArgs @('-X', 'POST', '/gists', '-H', 'Accept: application/vnd.github+json') -Body (Join-Path $dir 'gist-create.json')
if ($r.code -ne 0) { Say '创建 gist 失败' $r.raw; return }
$created = $r.raw | ConvertFrom-Json
$gid = $created.id
Say 'gist id' $gid
Say 'gist 可见性' $(if ($created.public) { 'public' } else { 'secret（未公开，需 URL 才能访问）' })
Say '创建后 version sha' $created.history[0].version
Say '创建后 history 条数' $created.history.Count

# ---------- 2. 读回 + ETag / 限流头 ----------
$getRaw = (& gh api "/gists/$gid" -i 2>&1 | Out-String)
$etagLine = ($getRaw -split "`n" | Where-Object { $_ -match '^etag:' } | Select-Object -First 1)
$etag = ($etagLine -replace '^etag:\s*', '').Trim()
Say 'GET 响应 ETag' $etag
$rateLimit = ($getRaw -split "`n" | Where-Object { $_ -match '^(x-ratelimit-limit|x-ratelimit-remaining|x-ratelimit-used|x-ratelimit-resource):' })
Say '限流头' (($rateLimit -join ' | ') -replace "`r", '')
Say '限流口径核对' '未认证 60 req/h；带 token 走 core 5000 req/h，gist 与 repo 共用 core 池'

$readBack = (& gh api "/gists/$gid" | ConvertFrom-Json)
Say '读回文件大小（字节）' $created.files.'sync.json'.size
Say '读回是否 truncated' $created.files.'sync.json'.truncated
Say '读回内容长度' $readBack.files.'sync.json'.content.Length

# ---------- 3. GET 延迟（3 次） ----------
$lat = @()
for ($i = 0; $i -lt 3; $i++) {
  $t0 = Get-Date
  & gh api "/gists/$gid" > $null 2>&1
  $lat += [math]::Round(((Get-Date) - $t0).TotalMilliseconds)
}
Say 'GET 往返延迟 ms（3 次）' ($lat -join ' / ')

# ---------- 4. ETag 读侧可用性：If-None-Match 期望 304 ----------
$cond = (& gh api "/gists/$gid" -H "If-None-Match: $etag" -i 2>&1 | Out-String)
$statusLine = ($cond -split "`n" | Where-Object { $_ -match '^HTTP/' } | Select-Object -First 1)
Say 'If-None-Match 读取状态行' ($statusLine -replace "`r", '')

# ---------- 5. PATCH 写入（模拟一次同步上传） ----------
$content2 = [ordered]@{
  schemaVersion = 1
  updatedAt     = 1700000001000
  items         = @($items + [ordered]@{ id = 'item-100'; title = '记录 100'; amount = 100 })
} | ConvertTo-Json -Depth 6 -Compress
$p1 = [ordered]@{ files = [ordered]@{ "sync.json" = [ordered]@{ content = $content2 } } } | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-patch1.json'), $p1, [System.Text.UTF8Encoding]::new($false))
$t0 = Get-Date
$pr = Invoke-Gh -GhArgs @('-X', 'PATCH', "/gists/$gid", '-H', 'Accept: application/vnd.github+json') -Body (Join-Path $dir 'gist-patch1.json')
Say 'PATCH 往返延迟 ms' ([math]::Round(((Get-Date) - $t0).TotalMilliseconds))
Say 'PATCH 返回码' $pr.code
if ($pr.code -eq 0) {
  $patched = $pr.raw | ConvertFrom-Json
  Say 'PATCH 后 version sha' $patched.history[0].version
  Say 'PATCH 后 history 条数' $patched.history.Count
}

# ---------- 6. 条件写：带过期 If-Match 的 PATCH ----------
$stale = '"deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"'
$cond2 = (& gh api -X PATCH "/gists/$gid" --input (Join-Path $dir 'gist-patch1.json') -H "If-Match: $stale" -i 2>&1 | Out-String)
$st2 = ($cond2 -split "`n" | Where-Object { $_ -match '^HTTP/' } | Select-Object -First 1)
Say '过期 If-Match 的 PATCH 状态行' ($st2 -replace "`r", '')

# ---------- 7. 双写者竞态：两人基于同一版本，先后 PATCH ----------
$w1 = [ordered]@{ files = [ordered]@{ "sync.json" = [ordered]@{ content = '{"schemaVersion":1,"writer":"w1","items":[{"id":"w1-only"}]}' } } } | ConvertTo-Json -Depth 10
$w2 = [ordered]@{ files = [ordered]@{ "sync.json" = [ordered]@{ content = '{"schemaVersion":1,"writer":"w2","items":[{"id":"w2-only"}]}' } } } | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-w1.json'), $w1, [System.Text.UTF8Encoding]::new($false))
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-w2.json'), $w2, [System.Text.UTF8Encoding]::new($false))
Invoke-Gh -GhArgs @('-X', 'PATCH', "/gists/$gid") -Body (Join-Path $dir 'gist-w1.json') > $null
Start-Sleep -Milliseconds 400
$rw2 = Invoke-Gh -GhArgs @('-X', 'PATCH', "/gists/$gid") -Body (Join-Path $dir 'gist-w2.json')
Say 'w2 后写返回码' $rw2.code
$final = (& gh api "/gists/$gid" | ConvertFrom-Json)
Say '竞态后远端内容' $final.files.'sync.json'.content
Say 'w1 的写入是否丢失' $(if ($final.files.'sync.json'.content -match 'w1-only') { '不丢' } else { '丢失：后者整文件覆盖，无合并、无冲突提示' })

# ---------- 8. 历史版本可读取（审计/回滚能力） ----------
$hist = $final.history
Say '当前 history 条数' $hist.Count
$oldSha = $hist[-1].version
$oldRead = (& gh api "/gists/$gid/$oldSha" 2>&1 | Out-String)
Say '按旧 sha 读取历史版本' $(if ($LASTEXITCODE -eq 0 -and $oldRead -match 'schemaVersion') { '成功（可审计/可回滚）' } else { '失败：' + ($oldRead.Substring(0, [Math]::Min(120, $oldRead.Length)) -replace "`r", '') })

# ---------- 9. 大文件：写入 1.5MB 与读取截断 ----------
$big = ('x' * 1500000)
$bigJson = [ordered]@{ files = [ordered]@{ "sync.json" = [ordered]@{ content = '{"pad":"' + $big + '"}' } } } | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-big.json'), $bigJson, [System.Text.UTF8Encoding]::new($false))
Say '大文件请求体大小 KB' ([math]::Round((Get-Item (Join-Path $dir 'gist-big.json')).Length / 1024))
$rb = Invoke-Gh -GhArgs @('-X', 'PATCH', "/gists/$gid") -Body (Join-Path $dir 'gist-big.json')
Say '1.5MB 写入返回码' $rb.code
if ($rb.code -ne 0) { Say '1.5MB 写入错误' ($rb.raw.Substring(0, [Math]::Min(200, $rb.raw.Length)) -replace "`r", '') }
$after = (& gh api "/gists/$gid" | ConvertFrom-Json)
Say '大文件后 truncated 标记' $after.files.'sync.json'.truncated
Say '大文件读回内容长度' $after.files.'sync.json'.content.Length
Say '大文件读回 size 字段' $after.files.'sync.json'.size
$rawUrl = $after.files.'sync.json'.raw_url
$rawResp = & curl.exe -s -o NUL -w "%{size_download}" $rawUrl 2>&1
Say 'raw_url 直接下载字节数' $rawResp

# ---------- 10. 恢复为小内容，避免留垃圾大文件 ----------
$restore = [ordered]@{ files = [ordered]@{ "sync.json" = [ordered]@{ content = $content2 } } } | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $dir 'gist-restore.json'), $restore, [System.Text.UTF8Encoding]::new($false))
Invoke-Gh -GhArgs @('-X', 'PATCH', "/gists/$gid") -Body (Join-Path $dir 'gist-restore.json') > $null
Say '探针用 gist 地址' "https://gist.github.com/$gid（secret，可随时删）"

$rows | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $dir 'gist-result.json') -Encoding UTF8

