# Node CLI 示例

一个能直接跑的清单同步器：文件后端、零网络、零 token。

```bash
node examples/node-cli/index.mjs add "买牛奶"
node examples/node-cli/index.mjs add "写周报"
node examples/node-cli/index.mjs list
node examples/node-cli/index.mjs done <id>
node examples/node-cli/index.mjs sync
```

数据默认落在 `~/.local-sync-example`，换位置用环境变量：

```bash
LOCAL_SYNC_DIR=/tmp/my-sync node examples/node-cli/index.mjs list
```

每次运行都是新进程：先 `syncOnce()` 拉远端，改本地，再 `syncOnce()` 推回去。想换云端只改一行后端（文件 → Gist / Git 仓库），`createSync` 与适配器不动。

注意两点：

- **一次同步写一整份快照**，不是逐条 PUT。条目多了，每次推送的体积会跟着涨（示例不涉及分片，超过 `chunkChars` 会自动切）。
- **不要在两个进程里用同一个 peerId**：会撞 CRDT 的 op id。示例每个进程随机生成，所以不存在这个问题。
