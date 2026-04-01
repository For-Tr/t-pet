# t-pet 🐾

一只住在终端里的 8-bit 宠物，旁观你敲的每一条命令，偶尔发表评论。

```
 ▐✦►▌  「Stack trace acquired. Good luck.」
➜  myproject git:(main) ✗
```

---

## 安装

### 方式一：直接下载二进制（推荐，无需任何运行时）

```zsh
# macOS (x64)
sudo cp pet-lib/dist/t-pet /usr/local/bin/t-pet

# 一次性写入 ~/.zshrc
t-pet --install
source ~/.zshrc
```

### 方式二：从源码编译

需要 [Bun](https://bun.sh) >= 1.0。

```zsh
cd pet-lib
bun run build           # → dist/t-pet        (macOS x64)
bun run build:linux     # → dist/t-pet-linux   (Linux x64)
bun run build:linux-arm # → dist/t-pet-linux-arm (Linux arm64)

sudo cp dist/t-pet /usr/local/bin/t-pet
t-pet --install
source ~/.zshrc
```

---

## 使用

```zsh
# 激活宠物（每次新 session 可以重新激活，或写入 .zshrc 自动激活）
t-pet

# 正常使用 shell，宠物在每个 prompt 上方显示一行
git push origin main
npm test
cargo build --release

# 退出
t-pet -q

# 从 ~/.zshrc 移除集成
t-pet --uninstall
```

效果示例：

```
 ▐·ω·▌  「We did it!」
➜  myproject git:(main)
```

---

## 宠物行为

宠物识别命令关键词和退出码并作出反应：

| 触发条件 | 宠物反应 |
|---|---|
| 含 `error / fail / crash` | 安慰 / 嘲讽 |
| 含 `success / done / pass` | 庆祝 |
| 退出码 ≠ 0 | 惋惜 |
| 含 `git / npm / bun / test` | 编程评论 |
| 闲置 / 其他 | 随机碎碎念 |
| 每 600ms | 眨眼动画 |

---

## 宠物外观

外观由 `$USER` 通过 FNV-1a 哈希 + Mulberry32 PRNG 确定性生成，同一用户永远是同一只：

- **18 个物种**：duck · cat · dragon · robot · ghost · rabbit · blob · mushroom 等
- **5 种稀有度**：common → legendary
- **6 种眼睛**：`·` `✦` `×` `◉` `@` `°`
- **8 种帽子**：crown / tophat / wizard / halo 等（uncommon 以上才有）
- **闪亮变体**：1% 概率
- **8-bit 像素风**：使用 `▐ ▌ ▟ ▙ ▀ ▄ █` 等 block characters

---

## 工作原理

```
用户按 Enter
  → preexec：命令文本写入 FIFO
  → 命令正常执行（daemon 不干扰输出）
  → precmd：cat state file → 宠物行打印在 prompt 上方
  → precmd：退出码写入 FIFO
  → prompt 显示

daemon（后台，t-pet --daemon 子命令）：
  → 从 FIFO 读事件 → pickReaction() 选台词
  → 把 ANSI 字符串写入 state file
  → 每 600ms tick（动画帧 + 气泡过期）
```

daemon 只写 state file，**从不直接操作 TTY**，与 shell readline 完全不冲突。

---

## 文件结构

```
pet-lib/
├── src/
│   └── t-pet.ts   # 全部逻辑：PRNG · 精灵 · 反应引擎 · daemon · shell 集成
├── dist/
│   ├── t-pet      # 编译产物 macOS x64（自包含，无需运行时）
│   └── t-pet-linux
└── package.json
```

---

## 要求

- **zsh**（钩子使用 `add-zsh-hook`）
- macOS / Linux
- 编译二进制无需任何额外运行时；从源码构建需要 Bun >= 1.0
